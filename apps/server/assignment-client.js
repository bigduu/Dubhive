import { check, current, field, now } from './data.js'
import { evidence } from './git.js'
import { progressSnapshot } from './progress.js'
import { isRouting } from './job-kind.js'
import { retainSession } from './workflow-run.js'
import { bindSession, threadFor } from './threads.js'
import { active, requiresNative, selectAssignment } from './assignment-queue.js'

// Revocation only sends the identifiers needed to stop or drain this claim.
export function assignmentOffer(p, a, { sessions, native }, revoked) {
  const job = { id: a.id, projectId: p, generation: a.generation, started: !!a.claimId,
    ...(a.stopRequest && { stopRequested: true }), revoked }
  if (revoked) return { ...job, prompt:'', skills:[], mcp:[] }
  return { ...job, prompt:a.prompt, skills:a.skills, mcp:a.mcp,
    ...(sessions && (!a.claimId || a.sessions) && {
      thread: a.thread ?? threadFor(a), retainSession: retainSession(a.workflow),
      ...(native && (!a.claimId || a.nativeSessions) && { nativeSessions: true }),
      ...(a.instruction && { instruction: a.instruction }),
    }),
    ...(a.harnessId && { harnessId: a.harnessId }),
    ...(a.git && { git: a.git }) }
}

export function createAssignmentClient(store, queue, { routing, controls, update, complete }) {
  function poll(p, device, advertised, sessions, native) {
    const capabilities = { advertised, sessions, native }
    const items = queue.reconcile(p, device.id)
    const { busy, assignment:a } = selectAssignment(items, device.defaultHarnessId, capabilities)
    if (!busy) {
      const analysis = routing.offer(p, device, advertised, sessions, !a)
      if (analysis) return analysis
    }
    if (!a || (!busy && controls.intake(p).paused)) return { job: null }
    const revoked = !!a.stopRequest || !!a.authorityLost || !queue.authorized(p, a, device) || queue.launchBlocked(p, a, device)
    return { job: assignmentOffer(p, a, capabilities, revoked) }
  }

  function lookup(p, device, ref) {
    const a = store.get(p, 'assignment', ref.id)
    check(a.deviceId === device.id, '没有此派工。', 404)
    current(a.generation, ref.generation)
    return a
  }

  function client(operation, { project: p, device }, b) {
    const sessions = b.sessions === true
    const native = sessions && b.nativeSessions === true
    if (operation === 'poll') {
      // A human may have closed an orphan while the Client was offline.
      // Tell that process to stop as well, even after this queue has moved on.
      if (isRouting(b.executing?.id)) {
        const stop = routing.heartbeat(p, device, b.executing)
        if (stop) return stop
      } else if (b.executing) {
        const currentRun = lookup(p, device, b.executing)
        if (currentRun.status === 'resolved') return { job: {
          id: currentRun.id, projectId: p, generation: currentRun.generation,
          started: true, revoked: true, stopRequested: true, prompt: '', skills: [], mcp: [],
        } }
      }
      return poll(p, device, !!b.harnesses, sessions, native)
    }
    check(['start', 'progress', 'report'].includes(operation), '操作不存在。', 404)
    if (isRouting(b.id)) return routing.client(operation, p, device, b,
      () => poll(p, device, b.harnessId != null, sessions, native).job)
    const a = lookup(p, device, b)
    const claimId = field(b.claimId, '启动编号', 160)
    if (a.claimId) current(a.claimId, claimId)

    // A revoked grant cannot launch work or stream progress. The original
    // claim may still have a durable receipt after a disconnect or revocation.
    if (operation === 'report') return report(p, device, a, b, claimId, native)
    check(!a.authorityLost && queue.authorized(p, a, device), '委派已失效。', 403)
    if (operation === 'progress') return progress(p, a, b)
    return start(p, device, a, b, claimId, sessions, native)
  }

  function progress(p, a, b) {
    check(a.status === 'running' && a.claimId === b.claimId && a.sessionId && a.sessionId === b.sessionId,
      '当前会话无法上报活动。', 409)
    const ticket = store.get(p, 'ticket', a.ticketId)
    check(ticket.assignmentId === a.id && ticket.status === 'running', '工单已切换至其他派工。', 409)
    const next = progressSnapshot(a.progress, b)
    if (next !== a.progress) store.put(p, 'assignment', { ...a, progress: next })
    return { ok: true }
  }

  function start(p, device, a, b, claimId, sessions, native) {
    check(!a.stopRequest, '本轮已请求停止。', 409)
    check(native || !requiresNative(a), '请使用支持原生续接的客户端。', 409)
    check(!queue.launchBlocked(p, a, device), '执行端已变化，请重新确认。', 409)
    if (a.status === 'running' && a.claimId === claimId) {
      current(!!a.sessions, sessions)
      current(!!a.nativeSessions, native)
      return { ok: true }
    }
    check(a.status === 'queued' && Date.parse(a.expiresAt) > Date.now() && !a.claimId &&
      (poll(p, device, true, sessions, native).job?.id === a.id ||
        (a.harnessId === device.defaultHarnessId && !b.harnessId && poll(p, device, false, sessions, native).job?.id === a.id)),
    '该工作未轮到或已取消。', 409)
    if (b.harnessId !== undefined) current(b.harnessId, a.harnessId)
    if (sessions) {
      a.sessions = true
      if (native) a.nativeSessions = true
      a.thread ??= threadFor(a)
    }
    Object.assign(a, { claimId, startedAt: now() })
    update(p, a, 'running')
    return { ok: true }
  }

  function report(p, device, a, b, claimId, native) {
    if (a.status === 'resolved') return controls.lateReceipt(p, a, b)
    if (b.status === 'stopped' || (a.stopRequest && b.status === 'not_started' && !a.sessionId)) {
      return controls.stopped(p, a, b)
    }
    if (b.status === 'not_started') {
      if (a.status === 'failed' && a.claimId === claimId) return { ok: true }
      // A revoked poll redacts the protocol along with the thread. The
      // original, already verified claim can still confirm it never launched.
      check(a.claimId || native || !requiresNative(a), '原生会话需要新版客户端确认。', 409)
      check((['queued', 'running'].includes(a.status) || (a.status === 'unknown' && a.authorityLost)) && !a.sessionId,
        '已绑定原执行，无法释放。', 409)
      a.claimId = claimId
      a.notice = field(b.notice, '未启动原因', 2000)
      update(p, a, 'failed', 'backlog')
      return { ok: true }
    }
    check(a.claimId && a.claimId === claimId, '没有启动凭据。', 409)
    if (b.status === 'unknown') {
      check(active.includes(a.status), '原执行已结束。', 409)
      const notice = field(b.notice, '待核对原因', 2000)
      if (a.status !== 'unknown' || a.notice !== notice) {
        a.notice = notice
        update(p, a, 'unknown')
      }
      return { ok: true }
    }
    const sessionId = field(b.sessionId, '会话编号', 160)
    current(b.sessionId, sessionId)
    if (b.status === 'running') {
      check(a.status === 'running' && !a.stopRequest && queue.authorized(p, a, device),
        '当前派工已停止接收启动请求。', 409)
      check(!queue.launchBlocked(p, a, device), '执行端已变化，请重新确认。', 409)
      bindSession(store, p, a, b)
      return { ok: true }
    }
    check(b.status === 'completed', '状态不正确。')
    current(a.sessionId, sessionId)
    if (b.sessionMode !== undefined) current(a.sessionMode, b.sessionMode)
    if (b.resumable !== undefined) current(a.resumable, b.resumable)
    const summary = field(b.summary, '交付正文', 262144)
    const git = evidence(device, a, b.git)
    if (a.summary) {
      current(a.summary, summary)
      return { ok: true }
    }
    check(active.includes(a.status), '本轮已结束。', 409)
    if (git) a.git = git
    if (b.usage !== undefined) {
      const { totalTokens, cost } = b.usage ?? {}
      check(Number.isSafeInteger(totalTokens) && totalTokens >= 0,'用量格式错误。')
      a.usage = {totalTokens}
      if (cost !== undefined) {
        check(Number.isFinite(cost?.amount) && cost.amount >= 0 && typeof cost.currency === 'string' && /^[A-Z]{3}$/.test(cost.currency),'费用格式错误。')
        a.usage.cost = {amount:cost.amount,currency:cost.currency}
      }
    }
    a.summary = summary
    a.completedAt = now()
    if (!a.handoffStopped) delete a.notice
    if (a.stopRequest) a.notice = '原设备已交付。停止请求未中断本轮，请人工核对。'
    complete(p, a, device)
    return { ok: true }
  }

  return client
}
