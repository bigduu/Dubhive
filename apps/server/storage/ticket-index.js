import { visibleTicketScopes } from './access.js'

// Navigation needs links, without joining assignments or ticket history.
export function ticketLinks(db) {
  const links = db.query(`WITH visible AS (${visibleTicketScopes}),
    recent AS (SELECT id FROM workspace_tickets WHERE scope IN visible
      ORDER BY body->>'updatedAt' DESC,number DESC LIMIT 8)
    SELECT id,number,projectId,body->>'title' title,body->>'status' status,body->>'updatedAt' updatedAt
    FROM workspace_tickets WHERE scope IN visible
      AND id IN (SELECT id FROM recent UNION SELECT value FROM json_each(?2))
    ORDER BY updatedAt DESC,number DESC`)
  return (actor, runs = []) => links.all(actor, JSON.stringify([...new Set(runs.map(r=>r.ticketId))]))
}

// Fetch only the current actor's tickets. A duplicate target or dependency
// can belong to an entirely different audience. Filter both before projection.
export function ticketIndex(db) {
  const indexed = db.query(`WITH visible AS (${visibleTicketScopes})
    SELECT t.scope,t.id, json_extract(t.body,'$.title') title,
    f.subscribed, f.readVersion, pin.ticket pinned, original.id duplicateOf, original.number originalNumber,
    t.number, json_extract(t.body,'$.status') status,
    json_extract(t.body,'$.updatedAt') updatedAt, json_extract(t.body,'$.runAt') runAt,
    json_extract(t.body,'$.createdAt') createdAt, json_extract(t.body,'$.columnId') columnId,
    json_extract(t.body,'$.attributes') attributes,json_extract(t.body,'$.startDate') startDate, json_extract(t.body,'$.labels') labels,
    json_extract(t.body,'$.goalId') goalId, json_extract(g.body,'$.title') goalTitle,
    json_extract(t.body,'$.parentId') parentId,
    coalesce(json_array_length(t.body,'$.dependencyIds'),0) +
    (SELECT count(*) FROM ticket_blockers b JOIN workspace_tickets other ON other.id=b.target
      WHERE b.source=t.id AND other.scope IN visible) dependencyCount,
    json_extract(c.body,'$.actorId') creatorId, json_extract(c.body,'$.actorName') creatorName,
    json_extract(a.body,'$.botId') botId, json_extract(a.body,'$.botName') botName, json_extract(a.body,'$.kind') kind,
    json_extract(a.body,'$.workflow.id') workflowId, json_extract(a.body,'$.workflow.name') workflowName,
    json_extract(a.body,'$.workflow.index') stepNumber,
    json_extract(a.body,'$.workflow.steps[' || json_extract(a.body,'$.workflow.index') || ']') workflowStep,
    json_extract(a.body,'$.handoffStopped') stopped, json_extract(a.body,'$.authorityLost') authorityLost,
    json_extract(a.body,'$.pendingReview') pendingReview, json_extract(a.body,'$.workflow.runId') workflowRun,
    json_extract(t.body,'$.assigneeId') assigneeId, json_extract(t.body,'$.assigneeName') assigneeName,
    json_extract(t.body,'$.version') version, json_extract(t.body,'$.priority') priority,
    json_extract(t.body,'$.triageDeferred') triageDeferred, length(json_extract(t.body,'$.acceptance')) > 0 hasAcceptance,
    json_extract(t.body,'$.dueDate') dueDate, json_extract(a.body,'$.stopRequest.at') stopRequestedAt,
    json_extract(a.body,'$.autonomy.phase') squadPhase,
    json_extract(a.body,'$.deviceId') deviceId, json_extract(a.body,'$.generation') generation, json_extract(a.body,'$.completedAt') completedAt
    FROM workspace_tickets t LEFT JOIN entities a ON t.scope=a.project AND a.kind='assignment'
      AND a.id=json_extract(t.body,'$.assignmentId')
    LEFT JOIN entities g ON g.project=t.scope AND g.kind='goal' AND g.id=json_extract(t.body,'$.goalId')
    LEFT JOIN entities c ON c.rowid=(SELECT rowid FROM entities WHERE project=t.scope AND kind='activity'
      AND json_extract(body,'$.kind')='created' AND CAST(json_extract(body,'$.ticketId') AS TEXT)=t.id ORDER BY rowid LIMIT 1)
    LEFT JOIN ticket_duplicates duplicate ON duplicate.source=t.id
    LEFT JOIN workspace_tickets original ON original.id=duplicate.target AND original.scope IN visible
    LEFT JOIN ticket_pins pin ON pin.actor=?1 AND pin.ticket=t.id
    LEFT JOIN ticket_subscriptions f ON f.actor=?1 AND f.project=t.scope AND f.ticket=t.id
    WHERE t.scope IN visible ORDER BY t.number`)

  return actorId => {
    const scopes = new Map()
    for (const row of indexed.iterate(actorId)) {
      if (!scopes.has(row.scope)) scopes.set(row.scope, [])
      row.labels = row.labels ? JSON.parse(row.labels) : []
      if (row.attributes) row.attributes = JSON.parse(row.attributes)
      if (row.workflowStep) row.workflowStep = JSON.parse(row.workflowStep)
      scopes.get(row.scope).push(row)
    }
    return scopes
  }
}
