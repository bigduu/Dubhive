export function waitStore(db) {
  // New direct children join the wait. Detaching an unfinished child must not
  // silently satisfy it, even when the project was paused during the edit.
  db.exec(`CREATE INDEX IF NOT EXISTS wait_children ON workspace_tickets(scope,json_extract(body,'$.parentId'));
    CREATE INDEX IF NOT EXISTS wait_comments ON entities(project,json_extract(body,'$.ticketId'))
      WHERE kind='activity' AND json_extract(body,'$.kind')='comment';
    CREATE TABLE IF NOT EXISTS child_changes (
      project TEXT NOT NULL, parent TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(project,parent)
    ) STRICT;`)
  for (const action of ['UPDATE','DELETE']) {
    const changed = action === 'UPDATE' ? "AND json_extract(OLD.body,'$.parentId') IS NOT json_extract(NEW.body,'$.parentId')" : ''
    db.exec(`CREATE TRIGGER IF NOT EXISTS wait_child_${action} AFTER ${action} ON workspace_tickets
      WHEN json_extract(OLD.body,'$.parentId') IS NOT NULL ${changed}
      BEGIN
        INSERT INTO child_changes VALUES(OLD.scope,json_extract(OLD.body,'$.parentId'),1)
          ON CONFLICT(project,parent) DO UPDATE SET revision=revision+1;
      END`)
  }
  const children = db.query(`SELECT count(*) total, count(*) FILTER (WHERE json_extract(body,'$.status')='accepted') done
    FROM workspace_tickets WHERE scope=? AND json_extract(body,'$.parentId')=?`)
  const revision = db.query('SELECT revision FROM child_changes WHERE project=? AND parent=?')
  const comments = `FROM entities WHERE project=? AND kind='activity'
    AND json_extract(body,'$.kind')='comment' AND json_extract(body,'$.ticketId')=?`
  const cursor = db.query('SELECT id ' + comments + ' ORDER BY rowid DESC LIMIT 1')
  const replies = db.query(`SELECT 1 ${comments} AND rowid>?
    AND json_extract(body,'$.actorId')=? AND (?5 IS NULL OR json_extract(body,'$.replyTo')=?5) LIMIT 1`)
  const position = db.query(`SELECT rowid ${comments} AND id=?`)
  const step = db.query(`SELECT body FROM entities WHERE kind='assignment' AND project=? AND json_extract(body,'$.ticketId')=?
    AND json_extract(body,'$.workflow.runId')=? AND json_extract(body,'$.workflow.index')=?
    AND json_extract(body,'$.summary') IS NOT NULL ORDER BY rowid DESC LIMIT 1`)
  return {
    children: (scope, ticket) => children.get(scope, ticket),
    childRevision: (scope, ticket) => revision.get(scope, ticket)?.revision ?? 0,
    commentCursor: (scope, ticket) => cursor.get(scope, ticket)?.id ?? null,
    memberName: id => db.query('SELECT name FROM access_users WHERE id=?').get(id).name,
    hasReply(scope, ticket, { commentCursor, memberId, commentId }) {
      const since = commentCursor ? position.get(scope, ticket, commentCursor)?.rowid : 0
      if (since === undefined) return null
      return !!replies.get(scope, ticket, since, memberId, commentId)
    },
    completedStep(scope, ticket, run, index) {
      const row = step.get(scope, ticket, run, index)
      return row && JSON.parse(row.body)
    },
  }
}
