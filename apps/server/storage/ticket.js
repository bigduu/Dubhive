import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../../packages/resource-wire.js'
import { check } from '../data.js'

function projectFor(scope) {
  check(typeof scope === 'string' && scope && scope !== WORKSPACE_ID, '工单范围无效。')
  return scope === WORKSPACE_SCOPE ? null : scope
}

// One database is one workspace. The sequence and UUID belong to the ticket.
// A nullable project only selects its access policy and execution context.
export function ticketStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_tickets (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    projectId TEXT CHECK(projectId IS NULL OR (length(projectId)>0 AND projectId!='${WORKSPACE_SCOPE}')),
    scope TEXT GENERATED ALWAYS AS (coalesce(projectId,'${WORKSPACE_SCOPE}')) VIRTUAL,
    body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS tickets_by_scope ON workspace_tickets(scope,number)`)
  const one = db.query('SELECT * FROM workspace_tickets WHERE id=? AND scope=?')
  const list = db.query('SELECT * FROM workspace_tickets WHERE scope=? ORDER BY number')
  const location = db.query(`SELECT id,number,projectId,scope,json_extract(body,'$.version') version
    FROM workspace_tickets WHERE id=?`)
  const insert = db.query(`INSERT INTO workspace_tickets(id,projectId,body)
    SELECT ?1,?2,?3 WHERE NOT EXISTS (SELECT 1 FROM workspace_tickets WHERE id=?1) RETURNING number`)
  const update = db.query('UPDATE workspace_tickets SET body=? WHERE id=? AND scope=? RETURNING number')
  const relocate = db.query(`UPDATE workspace_tickets SET projectId=?,body=?
    WHERE id=? AND scope=? AND json_extract(body,'$.version')=? RETURNING number`)
  const unpack = ({body,id,number,projectId}) => ({...JSON.parse(body),id,number,projectId})
  return {
    // Resolve the audience before checking the caller's grant. No ticket text here.
    locate: id => location.get(id),
    get(scope,key) {
      const row = one.get(key,scope)
      return row && unpack(row)
    },
    all: scope => list.all(scope).map(unpack),
    put(scope,{id,number,projectId,...fields}) {
      const context = projectFor(scope)
      check(projectId === undefined || projectId === context, '请使用移动工单操作更改项目。', 409)
      const body = JSON.stringify(fields)
      const saved = update.get(body,id,scope) ?? insert.get(id,context,body)
      check(saved, '工单范围已变化，请刷新。', 409)
      return {...fields,id,number:saved.number,projectId:context}
    },
    // Move only an existing row. The new audience and sanitized body change together.
    move(from,to,{id,number,projectId,...fields}) {
      check(from !== to && projectId === projectFor(to), '工单移动范围不一致。', 409)
      check(Number.isSafeInteger(fields.version) && fields.version > 1, '工单版本无效。', 409)
      const saved = relocate.get(projectId,JSON.stringify(fields),id,from,fields.version - 1)
      check(saved, '工单范围或版本已变化，请刷新。', 409)
      return {...fields,id,number:saved.number,projectId}
    },
  }
}

export function activeAssists(db, scope) {
  return db.query(`SELECT json_extract(body,'$.assist.ticketId') ticketId,
    json_extract(body,'$.assist.commentId') commentId, json_extract(body,'$.status') status
    FROM entities WHERE project=? AND kind='chat-turn' AND json_extract(body,'$.assist') IS NOT NULL
    AND json_extract(body,'$.status') IN ('queued','running')`).all(scope)
}

export function nextGeneration(db, scope, ticketId) {
  return db.query(`SELECT COUNT(*)+1 AS generation FROM entities
    WHERE project=? AND kind='assignment' AND json_extract(body,'$.ticketId')=?`).get(scope, ticketId).generation
}

// Grant revocation may affect more than one project. Only return keys for cleanup.
export function departedAssignees(db) {
  return db.query(`SELECT scope, id FROM workspace_tickets e
    WHERE json_extract(body,'$.assigneeId') IS NOT NULL AND json_extract(body,'$.status')!='accepted'
      AND NOT EXISTS (SELECT 1 FROM access_ticket_dispatchers r WHERE r.projectId=e.scope
        AND r.userId=json_extract(e.body,'$.assigneeId'))`).all()
}

export function moveReferences(db, scope) {
  const cross = db.query(`SELECT t.id FROM workspace_tickets t WHERE t.scope=?
    AND EXISTS(SELECT 1 FROM ticket_blockers WHERE source=t.id OR target=t.id)`)
  const linked = db.query(`SELECT kind, json_extract(body,'$.ticketId') ticket FROM entities
    WHERE project=? AND (kind IN ('assignment','artifact')
      OR (kind='routing' AND json_extract(body,'$.status')='running'))`)
  return { cross:cross.all(scope), linked:linked.all(scope) }
}

export function moveTicketHistory(db, from, to, ticket, origin) {
  if (origin) {
    db.query("UPDATE entities SET project=?,body=? WHERE project=? AND kind='activity' AND id=? AND json_extract(body,'$.ticketId')=?")
      .run(to, JSON.stringify(origin), from, origin.id, ticket)
  }
  db.query(`DELETE FROM ticket_subscriptions WHERE ticket=? AND project=? AND actor NOT IN
    (SELECT userId FROM access_ticket_roles WHERE projectId=?)`).run(ticket, from, to)
  db.query('UPDATE ticket_subscriptions SET project=? WHERE ticket=? AND project=?').run(to, ticket, from)
}
