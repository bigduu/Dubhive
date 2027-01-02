import { visibleTicketScopes } from './access.js'
import { privateScope } from './knowledge.js'

// Iterator reads let the caller stop as soon as enough matches are available.
export function searchIndex(db) {
  const tickets = db.query(`SELECT t.id,t.number,t.projectId,
    t.body->>'title' title,t.body->>'status' status,t.body->>'description' description,
    t.body->>'acceptance' criteria,t.body->>'assigneeName' assignee,a.body->>'botName' agent
    FROM workspace_tickets t LEFT JOIN entities a ON a.kind='assignment' AND a.project=t.scope
      AND a.id=t.body->>'assignmentId'
    WHERE t.scope IN (${visibleTicketScopes}) ORDER BY t.body->>'updatedAt' DESC`)
  const comments = db.query(`SELECT c.id,t.id ticket,c.body->>'body' text
    FROM entities c JOIN workspace_tickets t ON t.id=c.body->>'ticketId' AND t.scope=c.project
    WHERE c.kind='activity' AND c.body->>'kind'='comment' AND c.project IN (${visibleTicketScopes})
    ORDER BY c.rowid DESC`)
  const docs = db.query(`SELECT project,id,body->>'title' title FROM entities
    WHERE kind='knowledge' AND (project IN (${visibleTicketScopes}) OR project=?2)
    ORDER BY body->>'updatedAt' DESC`)
  return {
    tickets: user => tickets.iterate(user.id),
    comments: user => comments.iterate(user.id),
    documents: user => docs.iterate(user.id, privateScope(user)),
  }
}
