import { check, current, digest, field, now } from './data.js'
import { threadFor, bindSession } from './threads.js'

export const isRouting = key => typeof key === 'string' && key.startsWith('route-')
const active = run => run.status === 'queued' || run.status === 'running'
const accepted = { ok: true }

// Use the Client's ordinary ACP claim and durable receipt protocol. This
// single-use text turn has no Git checkout, tool attachments or continuation.
export function createRoutingClient(db, store, { inspect, refresh, finish, complete, prompt, intake }) {
  const queue = db.query(`SELECT body FROM entities WHERE project=? AND kind='routing'
    AND json_extract(body,'$.deviceId')=? AND json_extract(body,'$.status') IN ('queued','running')
    ORDER BY json_extract(body,'$.status') DESC, rowid`)

  function read(p, device, key) {
    const run = store.get(p, 'routing', key.id)
    check(run.deviceId === device.id, '没有此分析。', 404)
    current(run.generation, key.generation)
    return refresh(p, run)
  }

  function heartbeat(p, device, key) {
    const run = read(p, device, key)
    if (active(run)) return null
    return { job: { id: run.id, generation: run.generation, projectId: p, started: true,
      revoked: true, stopRequested: true, prompt: '', skills: [], mcp: [] } }
  }

  // Respect active work and give ready deliveries priority over new analyses.
  // A running analysis must still win over a delivery queued since its start.
  function offer(p, device, advertised, sessions, allowQueued) {
    for (const { body } of queue.all(p, device.id)) {
      const item = JSON.parse(body)
      if (item.status === 'queued' && (!allowQueued || intake(p).paused)) break
      const run = refresh(p, item)
      if (!active(run)) continue
      if ((!advertised && run.harnessId && run.harnessId !== device.defaultHarnessId) ||
        (run.sessions && !sessions)) {
        if (run.status === 'running') return { job: null }
        continue
      }
      const { ticket, settings } = inspect(p, run)
      return { job: { id: run.id, generation: run.generation, projectId: p, started: !!run.claimId, revoked: false,
        ...(run.harnessId && { harnessId: run.harnessId }),
        ...(sessions && (!run.claimId || run.sessions) && { thread: threadFor(run), retainSession: false }),
        skills: [], mcp: [], prompt: prompt(p, ticket, settings) } }
    }
    return null
  }

  function client(operation, p, device, b, first) {
    const run = read(p, device, b)
    const claimId = field(b.claimId, '启动编号', 160)
    current(claimId, b.claimId)
    if (run.claimId) current(run.claimId, claimId)
    if (operation === 'start') {
      check(active(run) && !device.revoked, '分析已停止。', 409)
      if (b.harnessId != null) current(run.harnessId, b.harnessId)
      else check(!run.harnessId || run.harnessId === device.defaultHarnessId, '请使用对应的执行端。', 409)
      if (run.status === 'running') {
        current(run.sessions, b.sessions === true)
        return accepted
      }
      current(first()?.id, run.id)
      store.put(p, 'routing', { ...run, claimId, status: 'running', updatedAt: now(),
        reason: '正在分析工单内容。', sessions: b.sessions === true, thread: threadFor(run) })
      return accepted
    }
    if (operation === 'progress') {
      check(run.status === 'running' && run.sessionId && run.sessionId === b.sessionId, '分析会话不匹配。', 409)
      return accepted
    }
    check(operation === 'report', '操作不存在。', 404)
    if (b.status === 'running') {
      check(run.status === 'running' && !device.revoked, '分析已停止。', 409)
      current(b.sessionId, field(b.sessionId, '会话编号', 160))
      bindSession(store, p, run, b, 'routing')
      return accepted
    }
    check(['not_started', 'stopped', 'unknown', 'completed'].includes(b.status), '分析回执无效。')
    check(run.claimId || b.status === 'not_started', '分析尚未启动。', 409)
    if (run.sessionId) current(run.sessionId, b.sessionId)
    if (b.status === 'completed') {
      check(run.sessionId, '分析尚未绑定会话。', 409)
      if (b.sessionMode !== undefined) current(run.sessionMode, b.sessionMode)
      if (b.resumable !== undefined) current(run.resumable, b.resumable)
    }
    // A takeover may have committed while ACP was returning its last chunk.
    // Acknowledge late receipts so Client can proceed, without applying them.
    if (!active(run)) {
      if (run.receipt) current(run.receipt, digest(JSON.stringify([b.status, b.summary])))
      return accepted
    }
    const result = { ...run, claimId, receipt: digest(JSON.stringify([b.status, b.summary])) }
    if (b.status === 'completed') complete(p, result, b.summary)
    else finish(p, result, 'failed', '执行端未能完成分析，请检查设备后重试或手动指派。')
    return accepted
  }

  return { client, offer, heartbeat }
}
