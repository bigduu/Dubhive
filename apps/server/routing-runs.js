import { routingJobId } from './job-kind.js'
import { check, current, id, now } from './data.js'
import { changes } from './routing-proposal.js'
import { needsTriage } from './ticket-assignment.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { requireInvocation } from './bot-access.js'

export const live = new Set(['queued', 'running', 'suggested'])
const system = { id: null, name: 'DubHive' }
const duration = 30 * 60 * 1000
export const expected = error => {
  if (![400, 403, 404, 409].includes(error.status)) throw error
  return error.message
}

// A routing decision never owns a ticket or advances its delivery generation.
// Keep earlier runs as receipt fences, with only the latest visible per ticket.
export function routingRuns(store, runs, { access, policy, activity }) {
  const recent = (p, ticket) => runs.latest(p, ticket.id)
  const write = (p, run) => store.put(p, 'routing', run)
  const audit = (p, ticket, who, body) => activity(p, ticket, who, 'routing', body)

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

  // Every device boundary and every approval checks the live authorization.
  function inspect(p, run, batch = { settings: policy.settings(p) }) {
    const { settings } = batch
    current(settings.revision, run.settingsRevision)
    const ticket = store.get(p, 'ticket', run.ticketId)
    check(needsTriage(ticket) && ticket.version === run.ticketVersion, '工单内容或负责人已变化。', 409)
    check(access.allowed(run.actor, p, 'dispatch'), '发起人已失去派工权限。', 403)
    // A portfolio read may contain many tickets sharing the exact same
    // workflow bindings. This cache belongs to one project in one transaction.
    const { bot, device, harness } = batch.binding ??= policy.validate(p, settings)
    requireInvocation(bot, run.actor)
    // In a workspace proposal the administrator and the requesting member
    // may have separate paths into the suggested project.
    if (run.target?.kind === 'project')
      check(policy.permitted(p, run.target, run.actor), '建议项目授权已变化。', 403)
    current(device.id, run.deviceId)
    current(harness.name, run.harness)
    current(harness.id, run.harnessId)
    current(harness.bindingVersion, run.bindingVersion)
    if (run.status !== 'suggested') check(Date.parse(run.expiresAt) > Date.now(), '分析已超时，请手动重试。', 409)
    return { ticket, settings, binding:batch.binding }
  }

  // Keep the validated binding only for this read, never across client calls.
  function refresh(p, run, batch) {
    if (run.status === 'applied' && needsTriage(store.get(p, 'ticket', run.ticketId))) {
      return { run:finish(p, run, 'manual', '工单已回到待分配，请确认后重新安排。') }
    }
    if (!live.has(run.status)) return { run }
    try { return { run, ...inspect(p, run, batch) } }
    catch (error) { return { run:finish(p, run, 'manual', expected(error)) } }
  }

  function recheck(project) {
    const projects = project && project!==WORKSPACE_SCOPE ? [project] : runs.scopes()
    for (const p of projects) {
      const cfg = policy.settings(p)
      const batch = { settings: cfg }
      if (cfg.mode !== 'off' && !cfg.problem) {
        try { batch.binding = policy.validate(p, cfg) }
        catch (error) {
          // A brief loss of membership or a replaced binding requires a new
          // administrator decision even if the previous grants later return.
          batch.settings = cfg.inherited ? {...cfg,problem:expected(error)} :
            store.put(p, 'routing-settings', { ...cfg, problem: expected(error), revision: cfg.revision + 1 })
        }
      }
      for (const run of runs.pending(p)) refresh(p, run, batch)
    }
  }

  function configure(scope, input) {
    access.authorize(scope, 'manage')
    const { projectId: p, user } = scope
    return store.once(p, user.id, 'tickets/triage-settings', input, () => {
      const settings = policy.configure(p, user, input)
      for (const run of runs.pending(p)) finish(p, run, 'manual',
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
    const run = { id: routingJobId(id()), generation: 1, ticketId: ticket.id, ticketVersion: ticket.version,
      botName: settings.botName, botId: settings.botId, botRevision: settings.botRevision,
      actor: user.id, settingsRevision: settings.revision, createdAt: at, updatedAt: at,
      expiresAt: new Date(Date.parse(at) + duration).toISOString(), status: 'queued', reason: '等待 Triage Agent 接单。' }
    try {
      check(access.allowed(user.id, p, 'dispatch'), '发起人已失去派工权限。', 403)
      const { bot, device, harness } = policy.validate(p, settings)
      requireInvocation(bot, user.id)
      Object.assign(run, { deviceId: device.id, harness: harness.name, harnessId: harness.id, bindingVersion:harness.bindingVersion })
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

  return { recent, inspect, finish, refresh, recheck, configure, enqueue, override }
}
