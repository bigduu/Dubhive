import { check, current, field, now } from './data.js'

const audit = (user, input) => ({
  byId: user.id, by: user.name, at: now(), reason: field(input.reason, '操作原因', 2000),
})

// Controls run in the same immediate transaction as a claim or final receipt.
// An overdue heartbeat is evidence of absence, never evidence of termination.
export function createControls(db, store, update) {
  function intake(p) {
    return store.all(p, 'intake')[0] ?? { paused: false, revision: 0 }
  }

  function changeIntake(p, user, input) {
    const previous = intake(p)
    current(previous.revision, input.revision)
    check(typeof input.paused === 'boolean', '请指定接单状态。')
    check(previous.paused !== input.paused, '接单设置未变化。', 409)
    return store.put(p, 'intake', { id: 'project', paused: input.paused, revision: previous.revision + 1,
      ...audit(user, input) })
  }

  function requestStop(p, a, user, input) {
    current(a.id, input.assignmentId)
    check(a.status === 'running' && !a.stopRequest, '本次执行已结束或已请求停止。', 409)
    a.stopRequest = audit(user, input)
    a.handoffStopped = true
    a.notice = '已请求停止，等待原设备确认。停止不会撤销已发生的操作。'
    return update(p, a, 'running')
  }

  function resolve(p, a, user, input) {
    current(a.id, input.assignmentId)
    check(input.confirmed === true, '请先核实原执行已终止，并检查工作区及交付。')
    const seen = db.query('SELECT seen FROM devices WHERE project=? AND device=?').get(p, a.deviceId)?.seen
    check(a.status === 'unknown' || (a.status === 'running' &&
      (a.stopRequest || !seen || seen <= Date.now() - 20000)), '执行仍在线，请先请求停止。', 409)
    a.resolution = { ...audit(user, input), previousStatus: a.status, ...(a.notice && { previousNotice: a.notice }) }
    a.handoffStopped = true
    a.notice = '管理员已核对并结束本轮，可按需重新派工。'
    return update(p, a, 'resolved', 'backlog')
  }

  function stopped(p, a, b) {
    check(a.stopRequest && a.claimId, '当前没有待确认的停止请求。', 409)
    if (a.sessionId) current(a.sessionId, b.sessionId)
    if (a.status !== 'stopped') {
      check(a.status === 'running' || a.status === 'unknown', '原执行已结束。', 409)
      a.stoppedAt = now()
      a.notice = '原设备已确认停止，请核对已产生的变更后再派工。'
      update(p, a, 'stopped', 'backlog')
    }
    return { ok: true }
  }

  // Drain a late durable receipt only after the project, device, generation
  // and claim have matched. Never write through to the ticket or a newer run.
  function lateReceipt(p, a, b) {
    check(['unknown', 'stopped', 'not_started', 'completed'].includes(b.status), '本轮已人工结束。', 409)
    if (a.sessionId && (b.sessionId !== undefined || b.status !== 'unknown')) current(a.sessionId, b.sessionId)
    if (b.status === 'completed') check(a.sessionId, '原执行未绑定会话。', 409)
    if (!a.lateReceipt) store.put(p, 'assignment', { ...a, lateReceipt: { status: b.status, at: now() } })
    return { ok: true, ignored: true }
  }

  return { intake, changeIntake, requestStop, resolve, stopped, lateReceipt }
}
