import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'

// Only ticket executions, never personal chats, Triage prompts, or human submissions.
// Join on the ticket's current scope so history can't outlive the audience that owns it.
export function usageIndex(db) {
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
    WHERE a.project=? AND a.kind='assignment' AND (a.body ->> 'botId') IS NOT NULL
      AND ((a.body ->> 'startedAt') IS NOT NULL OR (a.body ->> 'status') IN ('failed','unknown'))
      AND coalesce(a.body ->> 'startedAt', a.body ->> 'createdAt') >= ?
    ORDER BY a.rowid`)
  return projects => {
    // Fetch one extra day for the browser's local midnight at the 90-day boundary.
    const cutoff = new Date(Date.now()-91*86400000).toISOString()
    const agents = new Map()
    const runs = []
    for (const scope of [WORKSPACE_SCOPE, ...projects.map(p=>p.id)]) {
      for (const {agent, started, completed, ...run} of rows.all(scope, cutoff)) {
        // Use an already visible run as the group key. No resource IDs or credentials.
        if (!agents.has(agent)) agents.set(agent, run.id)
        const duration = started && completed ? Math.max(0, Date.parse(completed)-Date.parse(started)) : null
        runs.push({...run, agent:agents.get(agent), duration})
      }
    }
    return runs
  }
}
