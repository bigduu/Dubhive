import { ticketStore } from './ticket-store.js'
import { randomUUID, randomBytes, createHash } from 'node:crypto'

export const id = randomUUID
export const now = () => new Date().toISOString()
export const secret = () => randomBytes(32).toString('base64url')
export const digest = input => createHash('sha256').update(input).digest('hex')

export function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status })
}

export function field(value, label, limit = 120, optional = false) {
  if (optional && value == null) return ''
  check(typeof value === 'string' && !value.includes('\0') && value.isWellFormed(), label + '格式无效')
  const text = value.trim()
  check((optional || text) && [...text].length <= limit, label + '需填写且最多 ' + limit + ' 个字符')
  return text
}

export function list(input, label, max = 64) {
  check(Array.isArray(input) && input.length <= max, label + '列表无效或过长')
  return input
}

export function distinct(input, label, key = v => v) {
  check(new Set(input.map(key)).size === input.length, label + '不能重复')
  return input
}

export function current(actual, expected) {
  check(actual === expected, '内容已变化，请刷新后核对当前版本。', 409)
}

export function requireRole(permissions, role) {
  check(permissions.includes(role), '缺少此项目的操作权限。', 403)
}

// Ticket identity is global. Reads and command receipts are confined to an access scope.
// A device can derive a project only from a server-issued credential.
export function records(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS entities (
      project TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(project,kind,id), CHECK(json_extract(body,'$.id')=id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS queue ON entities(project,json_extract(body,'$.deviceId'),json_extract(body,'$.status'))
      WHERE kind='assignment';
    CREATE UNIQUE INDEX IF NOT EXISTS busy ON entities(project,json_extract(body,'$.deviceId'))
      WHERE kind='assignment' AND json_extract(body,'$.status') IN ('running','unknown');
    CREATE UNIQUE INDEX IF NOT EXISTS in_flight ON entities(project,json_extract(body,'$.ticketId'))
      WHERE kind='assignment' AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown','review');
    CREATE INDEX IF NOT EXISTS routing_ticket ON entities(project,json_extract(body,'$.ticketId')) WHERE kind='routing';
    CREATE INDEX IF NOT EXISTS ticket_creator ON entities(project,CAST(json_extract(body,'$.ticketId') AS TEXT))
      WHERE kind='activity' AND json_extract(body,'$.kind')='created';
    CREATE UNIQUE INDEX IF NOT EXISTS routing_live ON entities(project,json_extract(body,'$.ticketId'))
      WHERE kind='routing' AND json_extract(body,'$.status') IN ('queued','running','suggested');
    CREATE UNIQUE INDEX IF NOT EXISTS routing_busy ON entities(project,json_extract(body,'$.deviceId'))
      WHERE kind='routing' AND json_extract(body,'$.status')='running';
    CREATE INDEX IF NOT EXISTS routing_queue ON entities(project,json_extract(body,'$.deviceId'),json_extract(body,'$.status'))
      WHERE kind='routing' AND json_extract(body,'$.status') IN ('queued','running');
    CREATE TABLE IF NOT EXISTS receipts (
      project TEXT NOT NULL, actor TEXT NOT NULL, operation TEXT NOT NULL,
      fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(project,actor,operation)
    ) STRICT;
  `)
  const tickets = ticketStore(db)
  const read = db.query('SELECT body FROM entities WHERE project=? AND kind=? AND id=?')
  const all = db.query('SELECT body FROM entities WHERE project=? AND kind=? ORDER BY rowid')
  const write = db.query(`INSERT INTO entities VALUES (?,?,?,?) ON CONFLICT(project,kind,id)
    DO UPDATE SET body=excluded.body`)
  const receipt = db.query('SELECT * FROM receipts WHERE project=? AND actor=? AND operation=?')
  const observers = new Set()
  return {
    // Synchronous projections participate in the same transaction and idempotency boundary.
    observe(fn) { observers.add(fn) },
    get(p, kind, key) {
      if (kind === 'ticket') {
        const ticket = typeof key === 'string' && tickets.get(p,key)
        check(ticket, '当前范围内找不到该工单。', 404)
        return ticket
      }
      const found = typeof key === 'string' && read.get(p, kind, key)
      check(found, '当前项目中找不到该记录。', 404)
      return JSON.parse(found.body)
    },
    all(p, kind) {
      if (kind === 'ticket') return tickets.all(p)
      return all.all(p, kind).map(row => JSON.parse(row.body))
    },
    put(p, kind, row) {
      if (kind === 'ticket') row = tickets.put(p,row)
      else write.run(p, kind, row.id, JSON.stringify(row))
      for (const observe of observers) observe(p, kind, row)
      return row
    },
    once(p, actor, action, body, command) {
      const op = field(body.operationId, '操作编号', 160)
      const fingerprint = digest(JSON.stringify([action, body]))
      const prior = receipt.get(p, actor, op)
      if (prior) {
        check(fingerprint === prior.fingerprint, '该操作编号已用于其他内容。', 409)
        return JSON.parse(prior.result)
      }
      const result = command()
      db.query('INSERT INTO receipts VALUES(?,?,?,?,?)').run(p, actor, op, fingerprint, JSON.stringify(result))
      return result
    },
  }
}
