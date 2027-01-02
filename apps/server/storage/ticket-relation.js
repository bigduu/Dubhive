import { visibleTicketScopes } from './access.js'

export function blockerStore(db) {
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
  return {
    local: (scope, id) => !!same.get(scope, id),
    targetScope: id => lookup.get(id)?.scope,
    outgoing: id => outgoing.all(id).map(row => row.target),
    dependencies: id => parents.all(id),
    pending: id => !!pending.get(id),
    visibleLinks: (actor, scope) => links.all(actor, scope),
    update(source, added, removed) {
      for (const target of added) add.run(source, target)
      for (const target of removed) remove.run(source, target)
    },
  }
}

export function duplicateStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_duplicates (
    source TEXT PRIMARY KEY REFERENCES workspace_tickets(id),
    target TEXT NOT NULL REFERENCES workspace_tickets(id),
    CHECK(source<>target)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS duplicate_target ON ticket_duplicates(target)`)
  const incoming = db.query('SELECT 1 FROM ticket_duplicates WHERE target=? LIMIT 1')
  const blocked = db.query(`SELECT 1 FROM ticket_blockers WHERE target=?1
    UNION ALL SELECT 1 FROM workspace_tickets t, json_each(t.body,'$.dependencyIds') d
      WHERE t.scope=?2 AND d.value=?1
    UNION ALL SELECT 1 FROM workspace_tickets WHERE scope=?2 AND json_extract(body,'$.parentId')=?1 LIMIT 1`)
  return {
    hasDuplicates: id => !!incoming.get(id),
    hasDependents: (scope, id) => !!blocked.get(id, scope),
    mark: (id, target) => db.query('INSERT INTO ticket_duplicates(source,target) VALUES(?,?)').run(id, target),
    clear: id => db.query('DELETE FROM ticket_duplicates WHERE source=?').run(id),
  }
}

export function parentChain(db) {
  // Follow the proposed parent chain in the write transaction. UNION terminates
  // even on an existing cycle. CROSS JOIN keeps the next lookup keyed by
  // the workspace UUID instead of scanning the entire project at each step.
  const ancestry = db.query(`WITH RECURSIVE chain(id,parentId) AS (
    SELECT id,json_extract(body,'$.parentId') FROM workspace_tickets WHERE scope=?1 AND id=?2
    UNION
    SELECT t.id,json_extract(t.body,'$.parentId') FROM chain c CROSS JOIN workspace_tickets t
      WHERE t.scope=?1 AND t.id=c.parentId
  ) SELECT MAX(id=?3) AS includesSelf,MAX(parentId IS NULL) AS rooted FROM chain`)
  return (scope, parentId, ticketId) => ancestry.get(scope, parentId, ticketId)
}
