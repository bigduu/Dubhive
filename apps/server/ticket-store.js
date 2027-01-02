import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check } from './data.js'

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
