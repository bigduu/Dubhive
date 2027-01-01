import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'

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
  const insert = db.query('INSERT INTO workspace_tickets(id,projectId,body) VALUES(?,?,?) RETURNING number')
  const update = db.query('UPDATE workspace_tickets SET body=? WHERE id=? AND scope=? RETURNING number')
  const unpack = ({body,id,number,projectId}) => ({...JSON.parse(body),id,number,projectId})
  return {
    get(scope,key) {
      const row = one.get(key,scope)
      return row && unpack(row)
    },
    all: scope => list.all(scope).map(unpack),
    put(scope,{id,number,projectId,...fields}) {
      const context = scope === WORKSPACE_SCOPE ? null : scope
      const body = JSON.stringify(fields)
      const saved = update.get(body,id,scope) ?? insert.get(id,context,body)
      return {...fields,id,number:saved.number,projectId:context}
    },
  }
}
