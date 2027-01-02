import { check, current, id, now, requireRole } from './data.js'
import { priorities } from './projects.js'
import { needsTriage } from './ticket-assignment.js'
import { createRoutingPolicy } from './routing-policy.js'
import { createRoutingClient } from './routing-client.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { requireInvocation } from './bot-access.js'

const live = new Set(['queued', 'running', 'suggested'])
const system = { id: null, name: 'DubHive' }
const publicTarget = ({ kind, id, name }) => ({ kind, id, name })
const duration = 30 * 60 * 1000
const expected = error => {
  if (![400, 403, 404, 409].includes(error.status)) throw error
  return error.message
}

const priorityNames = { low: '低', medium: '中', high: '高', urgent: '紧急' }

// Only additive changes are allowed. Existing labels stay on the server and a
// priority the author already chose takes precedence over a model prediction.
function classify(ticket, result) {
  if (!result.labels && !result.priority) return {}
  const previous = ticket.labels ?? []
  const addedLabels = (result.labels ?? []).filter(label => !previous.includes(label))
  const labels = [...previous, ...addedLabels]
  check(labels.length <= 12, '合并后超过 12 个标签，请人工整理后重新分析。', 409)
  const preset = ticket.priority ?? 'none'
  const priority = preset === 'none' ? result.priority ?? preset : preset
  return { classification: { labels, priority }, addedLabels, priorityChanged: priority !== preset }
}

// A reviewer may keep a subset of the proposed additions and adjust an
// unset priority. Changing existing fields is a separate manual ticket edit.
function reviewed(run, ticket, adjustment) {
  if (adjustment === undefined) return run
  check(run.classification && adjustment && typeof adjustment === 'object' && !Array.isArray(adjustment) &&
    Object.keys(adjustment).every(key => ['labels', 'priority'].includes(key)), '无效的分类调整。')
  const { labels = run.addedLabels, priority = run.classification.priority } = adjustment
  check(Array.isArray(labels) && labels.length <= run.addedLabels.length &&
    new Set(labels).size === labels.length && labels.every(s => run.addedLabels.includes(s)),
    '只能勾选建议中的新增标签。')
  check(priorities.includes(priority) && (run.priorityChanged || priority === run.classification.priority),
    '不能覆盖已设优先级或修改未授权的优先级。')
  return { ...run, ...classify(ticket, { labels, priority }) }
}

function changes(run) {
  if (!run.classification) return ''
  return [
    run.addedLabels.length && '添加标签「' + run.addedLabels.join('、') + '」',
    run.priorityChanged && '优先级设为' + priorityNames[run.classification.priority],
  ].filter(Boolean).join('，')
}

// A routing decision never owns a ticket or advances its delivery generation.
// Keep earlier runs as receipt fences, with only the latest visible per ticket.
export function createRouting(db, store, access, workflows, planning, dispatch, controls) {
  const policy = createRoutingPolicy(store, access, workflows)
  const latest = db.query(`SELECT body FROM entities WHERE kind='routing' AND project=?
    AND json_extract(body,'$.ticketId')=? ORDER BY rowid DESC LIMIT 1`)
  const pending = db.query(`SELECT body FROM entities WHERE kind='routing' AND project=?
    AND json_extract(body,'$.status') IN ('queued','running','suggested')`)
  const history = db.query(`SELECT body FROM entities WHERE rowid IN
    (SELECT MAX(e.rowid) FROM entities e JOIN workspace_tickets t
      ON t.id=json_extract(e.body,'$.ticketId') AND t.scope=e.project
      WHERE e.kind='routing' AND e.project=? GROUP BY t.id)`)
  const recent = (p, ticket) => JSON.parse(latest.get(p, ticket.id)?.body ?? 'null')
  const write = (p, run) => store.put(p, 'routing', run)
  const audit = (p, ticket, who, body) => planning.activity(p, ticket, who, 'routing', body)
  const botActor = run => ({ id: run.botId, name: run.botName })

  function finish(p, run, status, reason, by = system) {
    const ticket = store.get(p, 'ticket', run.ticketId)
    const next = { ...run, status, reason, updatedAt: now() }
    if (status === 'manual' || status === 'failed') {
      delete next.target
      if (!next.classified) {
        delete next.classification
        delete next.addedLabels
        delete next.priorityChanged
      }
    }
    const updated = write(p, next)
    if (run.target?.kind==='project') {
      audit(p,ticket,by,'Triage · 已更新项目归属建议。')
      return updated
    }
    const destination = run.target ? '「' + run.target.name + '」' : ''
    const action = { manual: '转为人工分配', failed: '分配未完成', suggested: '建议分配给', applied: '已分配给' }
    const decision = status === 'suggested' && !destination ? '建议分类，等待人工分配'
      : action[status] + (['applied','suggested'].includes(status) ? destination : '')
    const detail = changes(next)
    audit(p, ticket, by, 'Triage · ' + decision + (detail ? '，' + detail : '') + '。' + reason)
    return updated
  }

  function validate(p, settings) {
    check(settings.mode !== 'off', '项目已关闭 Triage Agent。', 409)
    check(!settings.problem, settings.problem, 409)
    return policy.validate(p, settings)
  }

  // Every device boundary and every approval checks the live authorization.
  function inspect(p, run, batch = { settings: policy.settings(p) }) {
    const { settings } = batch
    current(settings.revision, run.settingsRevision)
    const ticket = store.get(p, 'ticket', run.ticketId)
    check(needsTriage(ticket) && ticket.version === run.ticketVersion, '工单内容或负责人已变化。', 409)
    check(access.allowed(run.actor, p, 'dispatch'), '发起人已失去派工权限。', 403)
    // A portfolio read may contain many tickets sharing the exact same
    // workflow bindings. This cache belongs to one project in one transaction.
    const { bot, device, harness } = batch.binding ??= validate(p, settings)
    requireInvocation(bot, run.actor)
    current(device.id, run.deviceId)
    current(harness.name, run.harness)
    current(harness.id, run.harnessId)
    if (run.status !== 'suggested') check(Date.parse(run.expiresAt) > Date.now(), '分析已超时，请手动重试。', 409)
    return { ticket, settings:{...settings,initiator:run.actor} }
  }

  function refresh(p, run, batch) {
    if (run.status === 'applied' && needsTriage(store.get(p, 'ticket', run.ticketId))) {
      return finish(p, run, 'manual', '工单已回到待分配，请确认后重新安排。')
    }
    if (!live.has(run.status)) return run
    try { inspect(p, run, batch) }
    catch (error) { return finish(p, run, 'manual', expected(error)) }
    return run
  }

  function recheck(project) {
    const projects = project && project!==WORKSPACE_SCOPE ? [project] : db.query(
      "SELECT DISTINCT project FROM entities WHERE kind IN ('routing-settings','routing')").all().map(s => s.project)
    for (const p of projects) {
      const cfg = policy.settings(p)
      const batch = { settings: cfg }
      if (cfg.mode !== 'off' && !cfg.problem) {
        try { batch.binding = validate(p, cfg) }
        catch (error) {
          // A brief loss of membership or a replaced binding requires a new
          // administrator decision even if the previous grants later return.
          batch.settings = cfg.inherited ? {...cfg,problem:expected(error)} :
            store.put(p, 'routing-settings', { ...cfg, problem: expected(error), revision: cfg.revision + 1 })
        }
      }
      for (const row of pending.all(p)) refresh(p, JSON.parse(row.body), batch)
    }
  }

  function configure(scope, input) {
    requireRole(scope.permissions, 'manage')
    const { projectId: p, user } = scope
    return store.once(p, user.id, 'tickets/triage-settings', input, () => {
      const settings = policy.configure(p, user, input)
      for (const row of pending.all(p)) finish(p, JSON.parse(row.body), 'manual',
        '分配设置已更新，原分析失效。', user)
      if (p === WORKSPACE_SCOPE) recheck(p)
      return { revision: settings.revision, mode: settings.mode }
    })
  }

  function enqueue(p, ticket, user, automatic = false, revision) {
    const settings = policy.settings(p)
    if (revision !== undefined && !ticket.assigneeId) current(settings.revision, revision)
    if (automatic && (settings.mode === 'off' || !needsTriage(ticket))) return
    check(needsTriage(ticket), '仅支持分析待分配工单。', 409)
    const at = now()
    const run = { id: 'route-' + id(), generation: 1, ticketId: ticket.id, ticketVersion: ticket.version,
      botName: settings.botName, botId: settings.botId, botRevision: settings.botRevision,
      actor: user.id, settingsRevision: settings.revision, createdAt: at, updatedAt: at,
      expiresAt: new Date(Date.parse(at) + duration).toISOString(), status: 'queued', reason: '等待 Triage Agent 接单。' }
    try {
      const { bot, device, harness } = validate(p, settings)
      requireInvocation(bot, user.id)
      Object.assign(run, { deviceId: device.id, harness: harness.name, harnessId: harness.id })
    } catch (error) {
      if (!automatic) throw error
      return finish(p, run, 'failed', expected(error))
    }
    audit(p, ticket, user, '交给 Triage Agent「' + run.botName + '」分析')
    return write(p, run)
  }

  function override(p, ticket, user, message = '人工处理了工单，已停止自动分配。') {
    const run = recent(p, ticket)
    if (run && live.has(run.status)) return finish(p, run, 'manual', message, user)
  }

  function readiness(p, ticket, target) {
    if (target.kind === 'project' || target.kind === 'member') return ''
    if (controls.intake(p).paused) return '项目已暂停接单。'
    try { planning.ready(p, ticket) }
    catch (error) { return expected(error) }
    return ''
  }

  // Public controls receive no model text other than its bounded rationale.
  function view(p, run, actor) {
    const { id, status, botName, reason, target, updatedAt } = run
    if (target?.kind==='project' && !policy.permitted(p,target,actor))
      return {id,status,botName,updatedAt,reason:'请有权限的成员确认项目归属。',canApply:false}
    const blocked = status === 'suggested' && target && (policy.permitted(p, target, actor)
      ? readiness(p, store.get(p, 'ticket', run.ticketId), target) : '你没有调用该分配目标中智能体的权限。')
    return { id, status, botName, reason: blocked ? reason + ' ' + blocked : reason, updatedAt,
      ...(target && { target: publicTarget(target) }),
      ...(run.classification && {
        classification: run.classification, addedLabels: run.addedLabels,
        priorityChanged: run.priorityChanged, classified: !!run.classified,
        canClassify: status === 'suggested' && !!changes(run),
      }),
      canApply: status === 'suggested' && !!target && !blocked }
  }

  // Use the exact same versioned member changes, dependency checks and
  // immutable workflow dispatch as a manual action. No model-supplied IDs,
  // commands, context attachments or other fields reach the executor.
  const apply = db.transaction((p, run, user, onlyClassification = false) => {
    const { ticket, settings } = inspect(p, run)
    const who = user ?? botActor(run)
    if (onlyClassification) {
      check(changes(run), '当前没有可以采用的分类。', 409)
      planning.save(p, who, run.classification, ticket)
      return finish(p, { ...run, classified: true }, 'manual',
        user ? '已采用分类，负责人由人工决定。' : run.reason, who)
    }
    check(run.target, '请手动选择分配对象。', 409)
    const target = settings.targets.find(t => t.kind === run.target.kind && t.id === run.target.id)
    check(target && target.kind!=='project', '该建议需要人工确认移动范围。', 409)
    check(policy.permitted(p, target, user?.id ?? run.actor), '你没有调用该分配目标中智能体的权限。', 403)
    const blocked = readiness(p, ticket, target)
    check(!blocked, blocked, 409)
    if (target.kind === 'member') planning.save(p, who, { ...run.classification, assigneeId: target.id }, ticket)
    else {
      const input = target.kind === 'workflow' ? { workflowId: target.id, workflowRevision: target.revision }
        : { botId: target.id, botRevision: target.revision }
      // Persist the classification together with the assignment, in one
      // version. A failed binding or dispatch leaves the original intact.
      dispatch.start(p, { ...ticket, ...run.classification }, input, user?.id ?? run.actor)
    }
    return finish(p, { ...run, classified: !!changes(run) }, 'applied', run.reason, who)
  })

  function complete(p, run, summary) {
    try {
      const { settings, ticket } = inspect(p, run)
      const result = policy.parse(summary, settings)
      const { target } = result
      // A free-text rationale may echo a private candidate project. Never
      // publish such text to the whole workspace, even for a different choice.
      const reason = settings.targets.some(t=>t.kind==='project') ? '已按工作空间分流规则分析。' : result.reason
      if (target?.kind==='project') {
        check(policy.permitted(p,target,run.actor),'建议项目不可用，请人工分配。',409)
        return finish(p,{...run,...classify(ticket,result),target:publicTarget(target)},'suggested',
          '请确认归属项目，移动后仅目标项目成员可见。',botActor(run))
      }
      const proposal = { ...run, ...classify(ticket, result), ...(target && { target: publicTarget(target) }), reason }
      if (!target) {
        if (!changes(proposal)) return finish(p, run, 'manual', reason, botActor(run))
        return settings.mode === 'auto' ? apply(p, proposal, null, true)
          : finish(p, proposal, 'suggested', reason, botActor(run))
      }
      if (settings.mode === 'auto' && policy.permitted(p, target, run.actor) && !readiness(p, ticket, target)) {
        return apply(p, proposal)
      }
      return finish(p, proposal, 'suggested', reason, botActor(run))
    } catch (error) {
      return finish(p, run, 'failed', expected(error))
    }
  }

  function decide(p, ticket, user, { runId, decision, settingsRevision, runStatus, adjustment }) {
    check(needsTriage(ticket), '工单已离开待分配。', 409)
    const run = recent(p, ticket)
    current(run?.id ?? null, runId)
    if (decision === 'retry') {
      // A takeover or mode switch need not change the ticket version. A stale
      // confirmation for a suggestion must never launch automatic dispatch.
      current(run?.status ?? null, runStatus)
      current(policy.settings(p).revision, settingsRevision)
      check(!['running', 'queued'].includes(run?.status), '已有分析在进行，请先接管。', 409)
      override(p, ticket, user, '重新请求分析。')
      return view(p, enqueue(p, ticket, user))
    }
    check(run && live.has(run.status), '当前没有可操作的分析。', 409)
    if (decision === 'takeover') return view(p, finish(p, run, 'manual', '已由人工接管。', user))
    check(['apply', 'classify'].includes(decision) && run.status === 'suggested', '请选择当前可采用的建议。', 409)
    return view(p, apply(p, reviewed(run, ticket, adjustment), user, decision === 'classify'))
  }

  function projection(p, canDispatch, actor) {
    if (!canDispatch || !p) return { routing: {}, mode: 'off' }
    const routing = {}
    const batch = { settings: policy.settings(p) }
    for (const { body } of history.all(p)) {
      const run = refresh(p, JSON.parse(body), batch)
      routing[run.ticketId] = view(p, run, actor)
    }
    return { routing, mode: batch.settings.mode }
  }

  function snapshot({ projectId: p, permissions, user }) {
    if (!p || !permissions.includes('dispatch')) return {}
    const { actor, id, ...cfg } = policy.settings(p)
    if (cfg.mode !== 'off' && !cfg.problem) {
      try { requireInvocation(validate(p, { ...cfg, id, actor }).bot, user.id) }
      catch (error) { cfg.problem = expected(error) }
    }
    const { mode, revision, botName, problem } = cfg
    const categorizes = !!(cfg.autoPriority || cfg.labelOptions?.length)
    if (!permissions.includes('manage')) return { triageSettings: { mode, revision, botName, problem, categorizes } }
    cfg.targets = cfg.targets.filter(t=>t.kind!=='project' || policy.permitted(p,t,user.id))
    return { triageSettings: { ...cfg, categorizes }, triageOptions: policy.options(p, user.id) }
  }

  function confirmProject(p,ticket,user,{runId,adjustment}) {
    const run = recent(p,ticket)
    check(run && run.id===runId && run.status==='suggested' && run.target?.kind==='project',
      '项目建议已更新，请刷新后重试。',409)
    inspect(p,run)
    check(policy.permitted(p,run.target,user.id) && policy.permitted(p,run.target,run.actor),
      '建议项目授权已变化。',403)
    return reviewed(run,ticket,adjustment).classification
  }

  const client = createRoutingClient(db, store, { inspect, refresh, finish, complete,
    prompt: policy.prompt, intake: controls.intake })
  return { configure, confirmProject, enqueue, override, recheck, decide, snapshot, projection, ...client }
}
