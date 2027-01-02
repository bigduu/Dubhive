import { projectAgent } from './project-agent.js'
import { routingStore } from './storage/routing.js'
import { check, current } from './data.js'
import { needsTriage } from './ticket-assignment.js'
import { createRoutingPolicy } from './routing-policy.js'
import { createRoutingClient } from './routing-client.js'
import { requireInvocation } from './bot-access.js'
import { routingRuns, live, expected } from './routing-runs.js'
import { classify, reviewed, changes } from './routing-proposal.js'

const publicTarget = ({ kind, id, name }) => ({ kind, id, name })
const botActor = run => ({ id: run.botId, name: run.botName })

export function createRouting(db, store, { access, workflows, activity, ready, save, start, intake }) {
  const policy = createRoutingPolicy(store, access, workflows,
    (p, key, revision) => projectAgent(db, store, p, key, revision))
  const runs = routingStore(db)
  const { recent, inspect, finish, refresh, recheck, configure, enqueue, override } =
    routingRuns(store, runs, { access, policy, activity })

  function readiness(p, ticket, target) {
    if (target.kind === 'project' || target.kind === 'member') return ''
    if (intake(p).paused) return '项目已暂停接单。'
    try { ready(p, ticket) }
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
    if (user && run.target?.kind === 'project')
      check(policy.permitted(p, run.target, user.id), '建议项目授权已变化。', 403)
    if (onlyClassification) {
      check(changes(run), '当前没有可以采用的分类。', 409)
      save(p, who, run.classification, ticket)
      return finish(p, { ...run, classified: true }, 'manual',
        user ? '已采用分类，负责人由人工决定。' : run.reason, who)
    }
    check(run.target, '请手动选择分配对象。', 409)
    const target = settings.targets.find(t => t.kind === run.target.kind && t.id === run.target.id)
    check(target && target.kind!=='project', '该建议需要人工确认移动范围。', 409)
    check(policy.permitted(p, target, user?.id ?? run.actor), '你没有调用该分配目标中智能体的权限。', 403)
    const blocked = readiness(p, ticket, target)
    check(!blocked, blocked, 409)
    if (target.kind === 'member') save(p, who, { ...run.classification, assigneeId: target.id }, ticket)
    else {
      const input = target.kind === 'workflow' ? { workflowId: target.id, workflowRevision: target.revision }
        : { botId: target.id, botRevision: target.revision }
      // Persist the classification together with the assignment, in one
      // version. A failed binding or dispatch leaves the original intact.
      start(p, { ...ticket, ...run.classification }, input, user?.id ?? run.actor)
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
    check(access.allowed(user.id, p, 'dispatch'), '需要派工权限。', 403)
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
    for (const item of runs.history(p)) {
      const { run } = refresh(p, item, batch)
      routing[run.ticketId] = view(p, run, actor)
    }
    return { routing, mode: batch.settings.mode }
  }

  function snapshot({ projectId: p, permissions, user }) {
    if (!p || !permissions.includes('dispatch')) return {}
    const { actor, id, ...cfg } = policy.settings(p)
    if (cfg.mode !== 'off' && !cfg.problem) {
      try { requireInvocation(policy.validate(p, { ...cfg, id, actor }).bot, user.id) }
      catch (error) { cfg.problem = expected(error) }
    }
    const { mode, revision, botName, problem, inherited } = cfg
    const categorizes = !!(cfg.autoPriority || cfg.labelOptions?.length)
    if (!permissions.includes('manage')) return { triageSettings: { mode, revision, botName, problem, categorizes, inherited } }
    cfg.targets = cfg.targets.filter(t=>t.kind!=='project' || policy.permitted(p,t,user.id))
    return { triageSettings: { ...cfg, categorizes }, triageOptions: policy.options(p, user.id) }
  }

  function confirmProject(p,ticket,user,{runId,adjustment}) {
    const run = recent(p,ticket)
    check(run && run.id===runId && run.status==='suggested' && run.target?.kind==='project',
      '项目建议已更新，请刷新后重试。',409)
    inspect(p,run)
    check(policy.permitted(p,run.target,user.id),
      '建议项目授权已变化。',403)
    return reviewed(run,ticket,adjustment).classification
  }

  const client = createRoutingClient(runs.queued, store, { refresh, finish, complete, prompt:policy.prompt, intake })
  return { configure, confirmProject, enqueue, override, recheck, decide, snapshot, projection, client }
}
