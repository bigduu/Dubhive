import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { bindHost } from './journal.mjs'

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function text(value, label, limit = 160, optional = false) {
  if (optional && value === undefined) return ''
  if (typeof value !== 'string' || value.includes('\0') || !value.isWellFormed()) {
    fail(400, `${label}必须是有效的文本`)
  }
  const trimmed = value.trim()
  if (!optional && !trimmed) fail(400, `${label}不能为空`)
  if ([...trimmed].length > limit) fail(400, `${label}不能超过 ${limit} 个字符`)
  return trimmed
}

function versionOf(input) {
  if (!Number.isSafeInteger(input?.version) || input.version < 1) fail(400, '工单版本无效')
  return input.version
}

function resultOf(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) fail(400, '缺少交付结果')
  if (result.terminated !== true) fail(409, '主机尚未确认执行已终止，不能提交验收')
  if (!Array.isArray(result.checks) || result.checks.length > 100) fail(400, '检查记录必须是最多 100 项的列表')
  return {
    revision: text(result.revision, '交付版本'),
    summary: text(result.summary, '交付正文', 262144),
    checks: Array.from(result.checks, check => text(check, '检查记录', 1000)),
    terminated: true,
  }
}

function assignmentFrom(row) {
  if (!row) fail(404, '未找到派工记录')
  const { request, binding, ...assignment } = row
  if (binding) assignment.binding = JSON.parse(binding)
  return { ...assignment, result: JSON.parse(row.result), review: JSON.parse(row.review) }
}

export function openStore(path, host = { id: 'demo' }) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS goals (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY, goalId TEXT NOT NULL REFERENCES goals,
      title TEXT NOT NULL, description TEXT NOT NULL, acceptance TEXT NOT NULL,
      status TEXT NOT NULL, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS assignments (
      id TEXT PRIMARY KEY, ticketId TEXT NOT NULL REFERENCES tickets, hostId TEXT NOT NULL,
      generation INTEGER NOT NULL, status TEXT NOT NULL, executionId TEXT UNIQUE,
      result TEXT, createdAt TEXT NOT NULL, review TEXT, request TEXT NOT NULL, UNIQUE(ticketId, generation)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS active_assignment ON assignments(ticketId)
      WHERE status IN ('queued', 'running', 'review');
    CREATE INDEX IF NOT EXISTS pending_assignments ON assignments(createdAt)
      WHERE status IN ('queued', 'running');
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, goalId TEXT NOT NULL REFERENCES goals, ticketId TEXT REFERENCES tickets,
      assignmentId TEXT REFERENCES assignments, version INTEGER, type TEXT NOT NULL, createdAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY, request TEXT NOT NULL, response TEXT NOT NULL
    ) STRICT;
  `)
  const journal = bindHost(db, host)
  const pendingRows = db.prepare(`SELECT * FROM assignments
    WHERE status IN ('queued', 'running') ORDER BY createdAt, rowid`)

  function pending() {
    return pendingRows.all().map(row => ({ ...assignmentFrom(row), request: JSON.parse(row.request) }))
  }

  function transaction(begin, fn) {
    db.exec(begin)
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // Serialize writers before checking the receipt or expected ticket version.
  // A lost response must replay the original snapshot, even after later changes.
  function once(id, payload, apply) {
    const request = JSON.stringify(payload)
    const prior = db.prepare('SELECT request, response FROM receipts WHERE id = ?').get(id)
    if (prior) {
      if (prior.request !== request) fail(409, '同一操作标识已用于不同的请求')
      return JSON.parse(prior.response)
    }
    const response = apply(new Date().toISOString())
    db.prepare('INSERT INTO receipts VALUES (?, ?, ?)').run(id, request, JSON.stringify(response))
    return response
  }

  function command(action, input, payload, apply) {
    const id = text(input?.operationId, '操作标识')
    return transaction('BEGIN IMMEDIATE', () => once('user:' + id, [action, payload], apply))
  }

  function ticketFor(id, expectedVersion, required) {
    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id)
    if (!ticket) fail(404, '未找到工单')
    if (ticket.version !== expectedVersion) fail(409, '工单已更新，请刷新后重试')
    if (ticket.status !== required) fail(409, '当前工单状态不允许此操作')
    return { ...ticket }
  }

  function event(type, now, goalId, ticket, assignmentId = null) {
    db.prepare('INSERT INTO events (goalId, ticketId, assignmentId, version, type, createdAt) VALUES (?, ?, ?, ?, ?, ?)')
      .run(goalId, ticket?.id ?? null, assignmentId, ticket?.version ?? null, type, now)
  }

  function advance(ticket, status, type, assignmentId, now) {
    ticket.status = status
    ticket.version++
    ticket.updatedAt = now
    db.prepare('UPDATE tickets SET status = ?, version = ?, updatedAt = ? WHERE id = ?')
      .run(status, ticket.version, now, ticket.id)
    event(type, now, ticket.goalId, ticket, assignmentId)
    return ticket
  }

  function createGoal(input) {
    const title = text(input?.title, '目标标题')
    return command('createGoal', input, { title }, now => {
      const id = randomUUID()
      db.prepare('INSERT INTO goals VALUES (?, ?, ?)').run(id, title, now)
      event('goal.created', now, id)
      return { id, title, createdAt: now }
    })
  }

  function createTicket(input) {
    const goalId = text(input?.goalId, '目标标识')
    const title = text(input.title, '工单标题')
    const description = text(input.description, '工单描述', 4000, true)
    const acceptance = text(input.acceptance, '验收标准', 2000)
    return command('createTicket', input, { goalId, title, description, acceptance }, now => {
      if (!db.prepare('SELECT 1 FROM goals WHERE id = ?').get(goalId)) fail(404, '未找到目标')
      const id = randomUUID()
      db.prepare("INSERT INTO tickets VALUES (?, ?, ?, ?, ?, 'backlog', 1, ?, ?)")
        .run(id, goalId, title, description, acceptance, now, now)
      const ticket = ticketFor(id, 1, 'backlog')
      event('ticket.created', now, goalId, ticket)
      return ticket
    })
  }

  function dispatch(input) {
    const ticketId = text(input?.ticketId, '工单标识')
    const version = versionOf(input)
    const hostId = text(input.hostId, '主机标识')
    return command('dispatch', input, { ticketId, version, hostId }, now => {
      if (hostId !== host.id) fail(400, '所选主机与看板配置不符')
      const ticket = ticketFor(ticketId, version, 'backlog')
      if (hostId === 'bamboo' && pendingRows.get()) fail(409, '工作区已有派工，请等待当前执行完成')
      const id = randomUUID()
      const previous = db.prepare(`SELECT generation, review, result FROM assignments
        WHERE ticketId = ? ORDER BY generation DESC LIMIT 1`).get(ticketId)
      const generation = (previous?.generation ?? 0) + 1
      const request = {
        principal: 'local', assignmentId: id, generation,
        goal: db.prepare('SELECT title FROM goals WHERE id = ?').get(ticket.goalId).title,
        title: ticket.title, description: ticket.description, acceptance: ticket.acceptance,
        inputRevision: String(version), feedback: previous ? JSON.parse(previous.review).note : '',
      }
      if (hostId === 'bamboo' && previous) request.previousDelivery = JSON.parse(previous.result).summary
      db.prepare(`INSERT INTO assignments (id, ticketId, hostId, generation, status, createdAt, request)
        VALUES (?, ?, ?, ?, 'queued', ?, ?)`).run(id, ticketId, hostId, generation, now, JSON.stringify(request))
      if (hostId === 'bamboo') journal.init(id)
      advance(ticket, 'queued', 'assignment.queued', id, now)
      return assignmentFrom(db.prepare('SELECT * FROM assignments WHERE id = ?').get(id))
    })
  }

  function hostUpdate(action, input) {
    const id = text(input?.assignmentId, '派工标识')
    const executionId = text(input.executionId, '执行标识')
    const starting = action === 'start'
    const result = starting ? null : resultOf(input.result)
    return transaction('BEGIN IMMEDIATE', () => {
      const assignment = assignmentFrom(db.prepare('SELECT * FROM assignments WHERE id = ?').get(id))
      if (assignment.status === 'rework') fail(409, '该次派工已退回，不能再更新')
      if (assignment.hostId === 'bamboo' && journal.read(id).binding?.runId !== executionId) {
        fail(409, '执行编号与 Bamboo 回执不一致')
      }
      return once(action + ':' + id, { executionId, result }, now => {
        const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(assignment.ticketId)
        const required = starting ? 'queued' : 'running'
        if (assignment.status !== required || ticket.status !== required) fail(409, '派工状态已变化，请刷新后重试')
        if (starting && db.prepare('SELECT 1 FROM assignments WHERE executionId = ?').get(executionId)) {
          fail(409, '执行标识已绑定其他派工')
        }
        if (!starting && assignment.executionId !== executionId) fail(409, '执行标识与派工记录不符')
        const status = starting ? 'running' : 'review'
        db.prepare('UPDATE assignments SET status = ?, executionId = ?, result = ? WHERE id = ?')
          .run(status, executionId, result && JSON.stringify(result), id)
        advance(ticket, status, starting ? 'assignment.running' : 'assignment.submitted', id, now)
        return { ...assignment, status, executionId, result }
      })
    })
  }

  function review(input) {
    const ticketId = text(input?.ticketId, '工单标识')
    const version = versionOf(input)
    const decision = input.decision
    if (decision !== 'accept' && decision !== 'rework') fail(400, '请选择验收通过或退回返工')
    const note = text(input.note, '验收意见', 2000, decision === 'accept')
    return command('review', input, { ticketId, version, decision, note }, now => {
      const ticket = ticketFor(ticketId, version, 'review')
      const assignment = assignmentFrom(db.prepare("SELECT * FROM assignments WHERE ticketId = ? AND status = 'review'").get(ticketId))
      const accepted = decision === 'accept'
      db.prepare('UPDATE assignments SET status = ?, review = ? WHERE id = ?')
        .run(accepted ? 'accepted' : 'rework', JSON.stringify({ decision, note }), assignment.id)
      return advance(ticket, accepted ? 'accepted' : 'backlog', accepted ? 'ticket.accepted' : 'ticket.rework', assignment.id, now)
    })
  }

  function board() {
    return transaction('BEGIN', () => ({
      goals: db.prepare('SELECT * FROM goals ORDER BY rowid').all().map(row => ({ ...row })),
      tickets: db.prepare('SELECT * FROM tickets ORDER BY rowid').all().map(row => ({ ...row })),
      assignments: db.prepare(`SELECT a.*, c.binding FROM assignments a
        LEFT JOIN dispatch_checkpoints c ON c.assignmentId = a.id ORDER BY a.rowid`).all().map(assignmentFrom),
      events: db.prepare('SELECT * FROM events ORDER BY id').all().map(row => ({ ...row })),
    }))
  }

  return {
    close: () => db.close(), board, pending, createGoal, createTicket, dispatch, review,
    host, journal,
    start: input => hostUpdate('start', input),
    submit: input => hostUpdate('submit', input),
  }
}
