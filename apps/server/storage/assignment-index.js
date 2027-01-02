import { visibleTicketScopes } from './access.js'

export function progressReader(db) {
  // Match the partial busy index so a live refresh skips the project's history.
  const running = db.query(`SELECT id, json_extract(body,'$.ticketId') ticketId,
    json_extract(body,'$.status') status, json_extract(body,'$.startedAt') startedAt,
    json_extract(body,'$.progress') progress FROM entities INDEXED BY busy
    WHERE project=? AND kind='assignment' AND json_extract(body,'$.status') IN ('running','unknown')
    AND json_extract(body,'$.status')='running'`)

  return function progress(p) {
    return running.all(p).map(row => ({ ...row, progress: JSON.parse(row.progress) }))
  }
}

// Bind the actor, including the visibility check on each ticket's current scope.
export function usageReader(db) {
  const rows = db.query(`
    SELECT a.id, t.id AS ticketId,
      coalesce(g.resourceId, a.body ->> 'botId') AS agent,
      a.body ->> 'botName' AS name, a.body ->> 'harness' AS harness,
      a.body ->> 'generation' AS generation,
      coalesce(a.body ->> 'startedAt', a.body ->> 'createdAt') AS at,
      a.body ->> 'startedAt' AS started, a.body ->> 'completedAt' AS completed,
      a.body ->> 'status' AS status, a.body ->> 'outcome' AS outcome,
      a.body ->> '$.usage.totalTokens' AS tokens,
      a.body ->> '$.usage.cost.currency' AS currency,
      a.body ->> '$.usage.cost.amount' AS cost
    FROM entities a JOIN workspace_tickets t ON t.scope=a.project AND t.id=(a.body ->> 'ticketId')
    LEFT JOIN resource_grants g ON g.id=(a.body ->> 'botId') AND g.target=t.scope AND g.kind='bot'
    WHERE a.project IN (${visibleTicketScopes}) AND a.kind='assignment' AND (a.body ->> 'botId') IS NOT NULL
      AND ((a.body ->> 'startedAt') IS NOT NULL OR (a.body ->> 'status') IN ('failed','unknown'))
      AND coalesce(a.body ->> 'startedAt', a.body ->> 'createdAt') >= ?2
    ORDER BY a.rowid`)
  return (actor, cutoff) => rows.iterate(actor, cutoff)
}
