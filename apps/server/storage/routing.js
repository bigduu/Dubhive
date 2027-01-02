export function routingStore(db) {
  const latest = db.query(`SELECT body FROM entities WHERE kind='routing' AND project=?
    AND json_extract(body,'$.ticketId')=? ORDER BY rowid DESC LIMIT 1`)
  const pending = db.query(`SELECT body FROM entities WHERE kind='routing' AND project=?
    AND json_extract(body,'$.status') IN ('queued','running','suggested')`)
  const history = db.query(`SELECT body FROM entities WHERE rowid IN
    (SELECT MAX(e.rowid) FROM entities e JOIN workspace_tickets t
      ON t.id=json_extract(e.body,'$.ticketId') AND t.scope=e.project
      WHERE e.kind='routing' AND e.project=? GROUP BY t.id)`)
  const queue = db.query(`SELECT body FROM entities WHERE project=? AND kind='routing'
    AND json_extract(body,'$.deviceId')=? AND json_extract(body,'$.status') IN ('queued','running')
    ORDER BY json_extract(body,'$.status') DESC, rowid`)

  const scopes = db.query("SELECT DISTINCT project FROM entities WHERE kind IN ('routing-settings','routing')")
  const parse = row => JSON.parse(row.body)
  return {
    scopes: () => scopes.all().map(row => row.project),
    latest: (scope, id) => JSON.parse(latest.get(scope, id)?.body ?? 'null'),
    pending: scope => pending.all(scope).map(parse),
    history: scope => history.all(scope).map(parse),
    queued: (scope, device) => queue.all(scope, device).map(parse),
  }
}
