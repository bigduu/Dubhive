import { evidence } from './git.js'
import { harnessChanged } from './harnesses.js'
import { check, current, field, id, now, requireRole } from './data.js'
import { createDispatch } from './dispatch.js'
import { bindSession, retainSession, threadFor } from './threads.js'
import { createColumns, manualColumn } from './columns.js'
import { progressSnapshot } from './progress.js'

const pending = ['scheduled', 'queued']
const active = ['running', 'unknown']
const requiresNative = a => a.nativeSessions || a.thread?.previousId
const hasRoute = flow => flow.index + 1 < flow.steps.length || flow.steps[flow.index].onFailure != null
const publicAssignment = ({ prompt, claimId, actor, sessions, nativeSessions, sessionId, ...visible }) =>
  !sessions && sessionId ? { ...visible, sessionId } : visible

export function createWork(db, store, access, workflows) {
  const dispatch = createDispatch(db, store, access, workflows)
  const columns = createColumns(store)
  const openWork = db.query(`SELECT body FROM entities WHERE project=?1 AND kind='assignment'
    AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')
    AND (?2 IS NULL OR json_extract(body,'$.deviceId')=?2) ORDER BY rowid`)

  function update(p, a, status, ticketStatus = status, columnId) {
    const t = store.get(p, 'ticket', a.ticketId)
    check(t.assignmentId === a.id, '工单已切换至其他派工。', 409)
    if (ticketStatus === 'backlog' && columnId === undefined) {
      columnId = manualColumn(columns.snapshot(p).boardColumns)
    }
    const time = now()
    a.status = status
    if (a.progress && !active.includes(status)) delete a.progress.preview
    a.updatedAt = time
    store.put(p, 'assignment', a)
    return store.put(p, 'ticket', { ...t, version: t.version + 1, updatedAt: time,
      ...(ticketStatus === 'backlog' ? { columnId } : {}), status: ticketStatus, runAt: ticketStatus === 'scheduled' ? a.runAt : null })
  }

  // Time-based state is materialized at read and claim boundaries. No timer
  // may launch an agent or bypass the current actor and device authorizations.
  function reconcile(p, deviceId = null) {
    const items = []
    for (const { body } of openWork.all(p, deviceId)) {
      const a = JSON.parse(body)
      const device = store.get(p, 'device', a.deviceId)
      const allowed = !device.revoked && access.allowed(a.actor, p, 'dispatch')
      if (pending.includes(a.status)) {
        const reason = dispatch.blocked(p, a, device)
        if (reason || !allowed || Date.parse(a.expiresAt) <= Date.now()) {
          a.notice = reason || (!allowed ? '派工人或设备授权已变化，请重新确认。' : '已过最晚开始时间，请重新安排。')
          update(p, a, 'failed', 'backlog')
          continue
        }
        if (a.status === 'scheduled' && Date.parse(a.runAt) <= Date.now()) update(p, a, 'queued')
      } else if (!allowed && !a.authorityLost) {
        a.authorityLost = true
        a.notice = '派工人或设备授权已变化，原任务可能仍在执行，请核对原执行端。'
        update(p, a, 'unknown')
      } else if (a.workflow && !a.handoffStopped && hasRoute(a.workflow)) {
        const reason = dispatch.blocked(p, a, device)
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

  function recheck(projectId) {
    if (projectId) return reconcile(projectId)
    for (const { project } of db.query(`SELECT DISTINCT project FROM entities WHERE kind='assignment'
      AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')`).all()) {
      reconcile(project)
    }
  }

  function snapshot(p, canDispatch) {
    if (p) reconcile(p)
    const tickets = store.all(p, 'ticket')
    const assignments = store.all(p, 'assignment')
    if (canDispatch) {
      const byId = new Map(assignments.map(a => [a.id, a]))
      const steps = new Map()
      for (const a of assignments) {
        if (a.summary && a.workflow) steps.set(a.workflow.runId + ':' + a.workflow.index, a)
      }
      for (const ticket of tickets) {
        const selected = dispatch.continuation(p, ticket, byId.get(ticket.assignmentId),
          (run, index) => steps.get(run + ':' + index))
        if (selected) selected.source.canContinue = true
      }
    }
    return { goals: store.all(p, 'goal'), tickets, assignments: assignments.map(publicAssignment) }
  }

  // Match the partial busy index so a live refresh skips the project's history.
  const running = db.query(`SELECT id, json_extract(body,'$.ticketId') ticketId,
    json_extract(body,'$.status') status, json_extract(body,'$.startedAt') startedAt,
    json_extract(body,'$.progress') progress FROM entities INDEXED BY busy
    WHERE project=? AND kind='assignment' AND json_extract(body,'$.status') IN ('running','unknown')
    AND json_extract(body,'$.status')='running'`)

  function progress(p) {
    return running.all(p).map(row => ({ ...row, progress: JSON.parse(row.progress) }))
  }

  const indexed = db.query(`SELECT t.project projectId,t.id, json_extract(t.body,'$.title') title,
    json_extract(t.body,'$.number') number, json_extract(t.body,'$.status') status,
    json_extract(t.body,'$.updatedAt') updatedAt, json_extract(t.body,'$.runAt') runAt,
    json_extract(a.body,'$.botName') botName,
    json_extract(a.body,'$.generation') generation, json_extract(a.body,'$.completedAt') completedAt
    FROM entities t LEFT JOIN entities a ON t.project=a.project AND a.kind='assignment'
    AND a.id=json_extract(t.body,'$.assignmentId')
    WHERE t.project=? AND t.kind='ticket'`)

  function portfolio({ user, projects }) {
    const stats = {}, reviews = [], workIndex = [], projectActions = {}
    for (const { id } of projects) {
      projectActions[id] = {
        dispatch: access.allowed(user.id, id, 'dispatch'),
        manage: access.allowed(user.id, id, 'manage'),
      }
      const canReview = access.allowed(user.id, id, 'review')
      const rows = indexed.all(id)
      const counts = { total: rows.length, accepted: 0, review: 0, running: 0 }
      for (const { generation, completedAt, ...item } of rows) {
        workIndex.push(item)
        if (item.status === 'accepted') counts.accepted++
        if (item.status === 'running') counts.running++
        if (item.status === 'review') {
          counts.review++
          if (canReview && completedAt) reviews.push({ projectId: id, id: item.id, title: item.title,
            number: item.number, botName: item.botName, generation, completedAt })
        }
      }
      stats[id] = counts
    }
    workIndex.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    reviews.sort((a, b) => a.completedAt.localeCompare(b.completedAt))
    return { stats, reviews, workIndex, projectActions }
  }

  function createTicket(p, b, columnId) {
    const goal = b.goalId ? store.get(p, 'goal', b.goalId) : null
    const createdAt = now()
    return store.put(p, 'ticket', {
      id: id(), number: db.query("SELECT COUNT(*) AS n FROM entities WHERE project=? AND kind='ticket'").get(p).n + 1,
      goalId: goal?.id ?? null, columnId, title: field(b.title, '工单标题', 160),
      description: field(b.description, '任务描述', 4000, true), acceptance: field(b.acceptance, '验收标准', 2000),
      version: 1, status: 'backlog', createdAt, updatedAt: createdAt,
    })
  }

  function command(board, path, input) {
    const { projectId: p, permissions, user } = board
    const match = /^tickets\/([^/]+)\/(dispatch|continue|review|cancel|stop)$/.exec(path)
    check(match || path === 'goals' || path === 'tickets', '操作不存在。', 404)
    requireRole(permissions, match?.[2] === 'review' ? 'review' : 'dispatch')
    if (path === 'goals') return store.put(p, 'goal', { id: id(), title: field(input.title, '目标', 160) })
    return store.once(p, user.id, path, input, () => {
      if (path === 'tickets') return createTicket(p, input, manualColumn(board.boardColumns, input.columnId))
      const t = store.get(p, 'ticket', match[1])
      current(t.version, input.version)
      if (match[2] === 'dispatch') return publicAssignment(dispatch.start(p, t, input, user.id, board))
      if (match[2] === 'continue') check(t.assignmentId, '此工单还没有可继续的派工。', 409)
      const a = store.get(p, 'assignment', t.assignmentId)
      if (match[2] === 'continue') return publicAssignment(dispatch.followUp(p, t, a, input, user.id))
      if (match[2] === 'stop') {
        check(a.workflow && active.includes(a.status) && !a.handoffStopped &&
          hasRoute(a.workflow), '当前没有可停止的后续交接。', 409)
        a.handoffStopped = true
        a.notice = '已停止后续交接。当前步骤仍可能在执行，交付后请人工核对。'
        return update(p, a, a.status)
      }
      if (match[2] === 'cancel') {
        check(pending.includes(a.status), '已开始或已结束，不能取消预约。', 409)
        return update(p, a, 'cancelled', 'backlog', manualColumn(board.boardColumns, input.columnId))
      }
      check(a.status === 'review' && t.status === 'review' && a.summary, '没有可供验收的交付。', 409)
      const accept = input.decision === 'accept'
      check(!accept || !a.git || (a.outcome === 'pass' && a.workflow.index + 1 === a.workflow.steps.length),
        'Git 工作流尚未通过，请退回后重新派工。', 409)
      check(accept || input.decision === 'rework', '验收决定无效。')
      Object.assign(a, { decision: input.decision, reviewer: user.name, reviewerId: user.id, reviewedAt: now(),
        note: field(input.note, '验收意见', 2000, accept && !a.handoffStopped) })
      return accept ? update(p, a, 'accepted') : update(p, a, 'rework', 'backlog', manualColumn(board.boardColumns, input.columnId))
    })
  }

  // A claim can outlive a Bot edit. Check again before the client binds its
  // session, without preventing an already bound execution from reporting.
  function launchBlocked(p, a, device) {
    if (a.sessionId) return false
    return a.thread?.previousId ? !!dispatch.blocked(p, a, device) : harnessChanged(device, a)
  }

  function poll(p, device, advertised, sessions, native) {
    const items = reconcile(p, device.id)
    // Keep an active claim exclusive, including across a client downgrade.
    // Legacy clients can take the oldest queued default job only.
    const eligible = a => (advertised || !a.harnessId || a.harnessId === device.defaultHarnessId) &&
      (sessions || !a.sessions) && (native || !requiresNative(a))
    const a = items.find(x => active.includes(x.status)) ?? items.find(x => x.status === 'queued' && eligible(x))
    if (!a || !eligible(a)) return { job: null }
    const revoked = !!a.authorityLost || !access.allowed(a.actor, p, 'dispatch') || launchBlocked(p, a, device)
    return { job: { id: a.id, projectId: p, generation: a.generation, started: !!a.claimId,
      ...(!revoked && sessions && (!a.claimId || a.sessions) && {
        thread: a.thread ?? threadFor(a), retainSession: retainSession(a.workflow),
        ...(native && (!a.claimId || a.nativeSessions) && { nativeSessions: true }),
        ...(a.instruction && { instruction: a.instruction }),
      }),
      ...(!revoked && a.harnessId && { harnessId: a.harnessId }),
      ...(!revoked && a.git && { git: a.git }), revoked, prompt: revoked ? '' : a.prompt, skills: revoked ? [] : a.skills, mcp: revoked ? [] : a.mcp } }
  }

  function client(operation, { project: p, device }, b) {
    const sessions = b.sessions === true
    const native = sessions && b.nativeSessions === true
    if (operation === 'poll') return poll(p, device, !!b.harnesses, sessions, native)
    check(['start', 'progress', 'report'].includes(operation), '操作不存在。', 404)
    const a = store.get(p, 'assignment', b.id)
    check(a.deviceId === device.id, '没有此派工。', 404)
    current(a.generation, b.generation)
    const claimId = field(b.claimId, '启动编号', 160)
    if (a.claimId) current(a.claimId, claimId)

    if (operation !== 'report') {
      check(!device.revoked && !a.authorityLost && access.allowed(a.actor, p, 'dispatch'), '委派已失效。', 403)
    }
    if (operation === 'progress') {
      check(a.status === 'running' && a.claimId === b.claimId && a.sessionId && a.sessionId === b.sessionId,
        '当前会话无法上报活动。', 409)
      const ticket = store.get(p, 'ticket', a.ticketId)
      check(ticket.assignmentId === a.id && ticket.status === 'running', '工单已切换至其他派工。', 409)
      const next = progressSnapshot(a.progress, b)
      if (next !== a.progress) store.put(p, 'assignment', { ...a, progress: next })
      return { ok: true }
    }

    if (operation === 'start') {
      check(native || !requiresNative(a), '请使用支持原生续接的客户端。', 409)
      check(!launchBlocked(p, a, device), '执行端已变化，请重新确认。', 409)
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

    if (b.status === 'not_started') {
      if (a.status === 'failed' && a.claimId === claimId) return { ok: true }
      // A revoked poll redacts the protocol along with the thread. The
      // original, already verified claim can still confirm it never launched.
      check(a.claimId || native || !requiresNative(a), '原生会话需要新版客户端确认。', 409)
      check((['queued', 'running'].includes(a.status) || a.authorityLost) && !a.sessionId,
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
      check(a.status === 'running' && !device.revoked && access.allowed(a.actor, p, 'dispatch'),
        '当前派工已停止接收启动请求。', 409)
      check(!launchBlocked(p, a, device), '执行端已变化，请重新确认。', 409)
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
    a.summary = summary
    a.completedAt = now()
    if (!a.handoffStopped) delete a.notice
    if (!dispatch.advance(p, a, device)) update(p, a, 'review')
    return { ok: true }
  }

  return { snapshot, command, client, recheck, portfolio, progress }
}
