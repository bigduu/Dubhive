import { visibleTicketScopes } from './access-store.js'
import { check, distinct, field, list } from './data.js'

// Cross-context links never enter the ticket JSON, execution snapshot, activity
// body or command receipt. Resolve references against the current reader.
export function ticketBlockers(db,access) {
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_blockers (
    source TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(source,target)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS incoming_blockers ON ticket_blockers(target)`)
  const same = db.query(`SELECT 1 FROM workspace_tickets WHERE scope=? AND id=? AND json_extract(body,'$.status')!='duplicate'`)
  const lookup = db.query(`SELECT scope FROM workspace_tickets WHERE id=? AND json_extract(body,'$.status')!='duplicate'`)
  const outgoing = db.query('SELECT target FROM ticket_blockers WHERE source=? ORDER BY target')
  const add = db.query('INSERT INTO ticket_blockers VALUES (?,?)')
  const remove = db.query('DELETE FROM ticket_blockers WHERE source=? AND target=?')
  const parents = db.query(`SELECT value AS target FROM workspace_tickets t, json_each(t.body,'$.dependencyIds') WHERE t.id=?1
    UNION ALL SELECT target FROM ticket_blockers WHERE source=?1`)
  const pending = db.query(`SELECT 1 FROM ticket_blockers b JOIN workspace_tickets t ON t.id=b.target
    WHERE b.source=? AND json_extract(t.body,'$.status')!='accepted' LIMIT 1`)
  // A restricted dependency can block delivery without identifying the ticket.
  const links = db.query(`WITH visible AS (${visibleTicketScopes})
    SELECT DISTINCT b.source, CASE WHEN t.scope IN visible THEN b.target END target,
      json_extract(t.body,'$.status')!='accepted' pending
    FROM workspace_tickets s JOIN ticket_blockers b ON b.source=s.id JOIN workspace_tickets t ON t.id=b.target
    WHERE s.scope=?2 AND s.scope IN visible`)

  function save(scope,user,id,local,input) {
    const keys = values=>distinct(list(values,'前置工单').map(v=>field(v,'编号',80)),'前置工单')
    const dependencyIds = keys(local)
    for (const key of dependencyIds) check(key===id || same.get(scope,key),'未找到本范围中的前置工单。',404)
    const prior = outgoing.all(id).map(row=>row.target)
    const next = input===undefined ? prior : keys(input)
    const added = next.filter(key=>!prior.includes(key))
    const removed = prior.filter(key=>!next.includes(key))
    for (const key of [...added,...removed]) {
      const target = lookup.get(key)?.scope
      check(target && target!==scope && access.allowed(user.id,target,'dispatch'),'未找到可关联的前置工单。',404)
    }
    const stack = [...dependencyIds,...next]
    check(stack.length<=64,'最多关联 64 张前置工单。')
    const seen = new Set()
    while (stack.length) {
      const key = stack.pop()
      check(key !== id,'前置工单形成循环，请重新选择。',409)
      if (seen.has(key)) continue
      seen.add(key)
      for (const {target} of parents.all(key)) stack.push(target)
    }
    for (const key of added) add.run(id,key)
    for (const key of removed) remove.run(id,key)
    return { dependencyIds, changed: !!(added.length || removed.length) }
  }

  function project({projectId,user},actions) {
    for (const {source,target,pending} of links.all(user.id,projectId)) {
      const action = actions[source]
      if (target) {
        action.crossDependencyIds ??= []
        action.crossDependencyIds.push(target)
        if (pending) action.blockedBy.push(target)
      } else if (pending) {
        action.restrictedBlocker=true
        action.blockedBy.push(null)
      }
    }
  }
  return {save,project,pending:id=>!!pending.get(id)}
}
