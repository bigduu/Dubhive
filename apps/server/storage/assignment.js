const parse = row => JSON.parse(row.body)
const scoped = row => ({ project:row.project, assignment:parse(row) })

export function assignmentQueueStore(db) {
  const openWork = db.query(`SELECT body FROM entities WHERE project=?1 AND kind='assignment'
    AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')
    AND (?2 IS NULL OR json_extract(body,'$.deviceId')=?2) ORDER BY rowid`)
  const reviews = db.query(`SELECT project, body FROM entities
      WHERE kind='assignment' AND json_extract(body,'$.pendingReview')=1
      AND (?1 IS NULL OR project=?1)`)
  const scopes = db.query(`SELECT DISTINCT project FROM entities WHERE kind='assignment'
      AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')`)
  return {
    open: (scope, device) => openWork.all(scope, device).map(parse),
    reviews: scope => reviews.all(scope ?? null).map(scoped),
    scopes: () => scopes.all().map(row => row.project),
  }
}

export function dispatchHistory(db) {
  const attempts = db.query(`SELECT json_extract(body,'$.decision') decision, json_extract(body,'$.note') note
    FROM entities WHERE project=? AND kind='assignment'
    AND json_extract(body,'$.ticketId')=? ORDER BY rowid DESC`)
  const results = db.query(`SELECT id, json_extract(body,'$.summary') summary, json_extract(body,'$.workflow.index') step,
    json_extract(body,'$.instruction') instruction, json_extract(body,'$.note') note,
    json_extract(body,'$.git.head') head, json_extract(body,'$.git.check') proof, json_extract(body,'$.outcome') outcome FROM entities
    WHERE project=? AND kind='assignment' AND json_extract(body,'$.ticketId')=?
    AND json_extract(body,'$.workflow.runId')=? ORDER BY rowid`)

  return {
    attempts: (scope, ticket) => attempts.all(scope, ticket),
    results: (scope, ticket, run) => results.all(scope, ticket, run).map(row => ({
      ...row, proof:row.proof && JSON.parse(row.proof),
    })),
  }
}

export function squadStore(db) {
  const activeWhere = `kind='assignment' AND json_extract(body,'$.autonomy') IS NOT NULL
    AND json_extract(body,'$.status') IN ('running','unknown','waiting')`
  db.exec('CREATE INDEX IF NOT EXISTS squad_active ON entities(project) WHERE '+activeWhere)
  const active = db.query(`SELECT project,body FROM entities WHERE ${activeWhere} AND (?1 IS NULL OR project=?1)`)
  const user = db.query('SELECT id,name FROM access_users WHERE id=?')
  return {
    active: scope => active.all(scope ?? null).map(scoped),
    actor: id => user.get(id),
  }
}
