// Dependency selection requires dispatch in both scopes. A source ticket's
// parent and optimistic version are needed only for linking local children.
export function composeOptions(db) {
  const tickets = db.query(`SELECT t.id, t.number, t.projectId, t.body->>'title' title, t.body->>'status' status,
      CASE WHEN t.scope=?2 THEN t.body->>'version' END version,
      CASE WHEN t.scope=?2 THEN t.body->>'parentId' END parentId
    FROM access_ticket_dispatchers d JOIN workspace_tickets t ON t.scope=d.projectId
    WHERE d.userId=?1 AND t.body->>'status' != 'duplicate'
    ORDER BY CASE WHEN t.scope=?2 THEN t.number END, t.body->>'updatedAt' DESC, t.number DESC`)
  const skill = db.query('SELECT name FROM project_skill_versions WHERE project=? AND id=? AND revision=?')
  const goals = db.query("SELECT id, body->>'title' title FROM entities WHERE project=? AND kind='goal' ORDER BY rowid")
  return {
    tickets:(actor,p) => tickets.all(actor,p),
    goals:p => goals.all(p),
    skillName:(p,pin) => skill.get(p,pin.id,pin.revision)?.name,
  }
}
