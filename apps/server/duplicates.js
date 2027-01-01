import { check, current, field, now } from './data.js'
import { manualColumn } from './columns.js'

// Never put a reference to another audience in ticket JSON, activity,
// notifications or idempotency receipts. Resolve it for each current reader.
export function duplicateTickets(db, store, access, rules, planning, routing) {
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_duplicates (
    source TEXT PRIMARY KEY REFERENCES workspace_tickets(id),
    target TEXT NOT NULL REFERENCES workspace_tickets(id),
    CHECK(source<>target)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS duplicate_target ON ticket_duplicates(target)`)
  const find = db.query('SELECT scope FROM workspace_tickets WHERE id=?')
  const incoming = db.query('SELECT 1 FROM ticket_duplicates WHERE target=? LIMIT 1')
  const blocked = db.query(`SELECT 1 FROM ticket_blockers WHERE target=?1
    UNION ALL SELECT 1 FROM workspace_tickets t, json_each(t.body,'$.dependencyIds') d
      WHERE t.scope=?2 AND d.value=?1
    UNION ALL SELECT 1 FROM workspace_tickets WHERE scope=?2 AND json_extract(body,'$.parentId')=?1 LIMIT 1`)

  return function change({ projectId:p, user, boardColumns }, ticket, input) {
    const { id } = ticket
    const restore = input.targetId === null
    const next = { ...ticket, version:ticket.version + 1, updatedAt:now() }
    if (restore) {
      check(ticket.status === 'duplicate', '工单没有重复标记。', 409)
      db.query('DELETE FROM ticket_duplicates WHERE source=?').run(id)
      next.status = 'backlog'
      next.columnId = manualColumn(boardColumns)
    } else {
      check(ticket.status === 'backlog', '只有待办工单可以标记为重复。', 409)
      const targetId = field(input.targetId, '原工单', 80)
      check(id !== targetId, '请选择其他工单。')
      const scope = find.get(targetId)?.scope
      check(scope && access.allowed(user.id,scope,'dispatch'), '未找到可关联的原工单。', 404)
      const target = store.get(scope,'ticket',targetId)
      current(target.version, input.targetVersion)
      check(target.status !== 'duplicate' && !incoming.get(id), '重复关系只允许一层，请选择原工单。', 409)
      check(!ticket.parentId && !blocked.get(id,p), '请先解除父子关系和依赖此工单的前置关系。', 409)
      check(!rules.list(p).some(r=>r.ticketId===id && ['waiting','attention'].includes(r.status)),
        '请先处理工单上的等待条件。',409)
      db.query('INSERT INTO ticket_duplicates(source,target) VALUES(?,?)').run(id,targetId)
      routing.override(p, ticket, user)
      next.status = 'duplicate'
      delete next.columnId
    }
    planning.activity(p, next, user, 'edited', restore ? '取消重复标记，恢复到待办' : '标记为重复，停止处理')
    return store.put(p, 'ticket', next)
  }
}
