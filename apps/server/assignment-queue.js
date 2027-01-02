import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { canInvoke } from './bot-access.js'
import { now } from './data.js'
import { hasRoute } from './workflow-run.js'
import { harnessChanged } from './harnesses.js'

export const pending = ['scheduled', 'queued']
export const active = ['running', 'unknown']
export const requiresNative = a => a.nativeSessions || a.thread?.previousId

// An incompatible active claim still owns the device. Only queued work can
// be skipped for a client that cannot serve its harness or native thread.
export function selectAssignment(items, defaultHarnessId, { advertised, sessions, native }) {
  const eligible = a => (advertised || !a.harnessId || a.harnessId === defaultHarnessId) &&
    (sessions || !a.sessions) && (native || !requiresNative(a))
  const owner = items.find(a => active.includes(a.status))
  if (owner) return { busy: true, assignment: eligible(owner) ? owner : null }
  return { busy: false, assignment: items.find(a => a.status === 'queued' && eligible(a)) ?? null }
}

// All updates use the request's existing SQLite transaction, including
// expiry, permission changes and a later start rechecking the queue head.
export function createAssignmentQueue(db, store, access, { blocked, update }) {
  const openWork = db.query(`SELECT body FROM entities WHERE project=?1 AND kind='assignment'
    AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')
    AND (?2 IS NULL OR json_extract(body,'$.deviceId')=?2) ORDER BY rowid`)

  const authorized = (p, a, device) => !device.revoked && access.allowed(a.actor, p, 'dispatch')

  function botAllowed(p, a) {
    const bot = store.get(p, 'bot', a.botId)
    return canInvoke(bot,a.actor) && (p !== WORKSPACE_SCOPE ||
      (a.botRevision === bot.revision && a.deviceId === bot.deviceId))
  }

  // Time-based state is materialized at read and claim boundaries. No timer
  // may launch an agent or bypass the current actor and device authorizations.
  function reconcile(p, deviceId = null) {
    const items = []
    for (const { body } of openWork.all(p, deviceId)) {
      const a = JSON.parse(body)
      const device = store.get(p, 'device', a.deviceId)
      const allowed = authorized(p, a, device)
      if (pending.includes(a.status)) {
        const reason = blocked(p, a, device)
        if (reason || !allowed || Date.parse(a.expiresAt) <= Date.now()) {
          a.notice = reason || (!allowed ? '派工人或设备授权已变化，请重新确认。' : '已过最晚开始时间，请重新安排。')
          update(p, a, 'failed', 'backlog')
          continue
        }
        if (a.status === 'scheduled' && Date.parse(a.runAt) <= Date.now()) update(p, a, 'queued')
      } else if (!a.authorityLost && (!allowed || !botAllowed(p, a))) {
        a.authorityLost = true
        if (p===WORKSPACE_SCOPE) a.stopRequest ??= {by:'工作空间',at:now(),reason:'智能体或设备权限已变化。'}
        a.notice = '派工人或设备授权已变化，原任务可能仍在执行，请核对原执行端。'
        update(p, a, 'unknown')
      } else if (a.workflow && !a.handoffStopped && hasRoute(a.workflow)) {
        const reason = blocked(p, a, device)
        if (reason) {
          a.handoffStopped = true
          a.stopReason = reason
          a.notice = reason + ' 本步结束后转人工核对。'
          update(p, a, a.status)
        }
      }
      items.push(a)
    }
    return items
  }

  function checkReviews(projectId) {
    // A suspended handoff is still bound to the original dispatch grant.
    // Revoking it even briefly must prevent a later approval from resuming it.
    for (const { project, body } of db.query(`SELECT project, body FROM entities
      WHERE kind='assignment' AND json_extract(body,'$.pendingReview')=1
      AND (?1 IS NULL OR project=?1)`).all(projectId ?? null)) {
      const a = JSON.parse(body)
      if (a.authorityLost || a.handoffStopped) continue
      const device = store.get(project, 'device', a.deviceId)
      const revoked = !authorized(project, a, device)
      const reason = revoked ? '原派工人或设备授权已变化。' : blocked(project, a, device)
      if (!reason) continue
      if (revoked) a.authorityLost = true
      a.handoffStopped = true
      a.notice = reason + ' 请退回待办并重新派工。'
      update(project, a, 'review')
    }
  }

  function reconcileAll() {
    for (const { project } of db.query(`SELECT DISTINCT project FROM entities WHERE kind='assignment'
      AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')`).all()) {
      reconcile(project)
    }
  }

  // A claim can outlive a Bot edit. Check again before the client binds its
  // session, without preventing an already bound execution from reporting.
  function launchBlocked(p, a, device) {
    if (device.repositoryUnavailable || a.checkoutId!==device.checkoutId) return true
    if (a.sessionId) return false
    return a.thread?.previousId || a.autonomy || a.squadPlanId ? !!blocked(p, a, device) : harnessChanged(device, a)
  }

  return { reconcile, reconcileAll, checkReviews, authorized, launchBlocked }
}
