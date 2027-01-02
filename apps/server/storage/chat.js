const parse = row => JSON.parse(row.body)

export function chatStore(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS chat_owner ON entities(project,json_extract(body,'$.actor')) WHERE kind='chat';
    CREATE INDEX IF NOT EXISTS chat_history ON entities(project,json_extract(body,'$.chatId')) WHERE kind='chat-turn'`)
  const mine = db.query("SELECT body FROM entities WHERE project=? AND kind='chat' AND json_extract(body,'$.actor')=? ORDER BY rowid DESC")
  const history = db.query("SELECT body FROM entities WHERE project=? AND kind='chat-turn' AND json_extract(body,'$.chatId')=? AND json_extract(body,'$.actor')=? ORDER BY rowid")
  const personal = db.query("SELECT body->>'botId' botId FROM entities WHERE project=? AND kind='chat-lead' AND id=?")
  const projectList = db.query(`SELECT number, json_extract(body,'$.title') title,
    json_extract(body,'$.status') status, json_extract(body,'$.dueDate') dueDate FROM workspace_tickets
    WHERE scope=? AND json_extract(body,'$.status')!='accepted'
    ORDER BY json_extract(body,'$.updatedAt') DESC LIMIT 50`)
  const aliases = db.query(`SELECT g.target, CASE WHEN g.direct THEN g.resource ELSE g.id END alias,
    r.id resource FROM resource_grants g JOIN workspace_resources r ON r.id=g.resourceId AND r.kind='bot'
    WHERE g.kind='bot' AND g.revokedAt IS NULL AND g.target IN
      (SELECT projectId FROM access_ticket_dispatchers WHERE userId=?)`)

  return {
    mine: (scope, actor) => mine.all(scope, actor).map(parse),
    lead: (scope, actor) => personal.get(scope, actor)?.botId ?? null,
    turns: (scope, actor, chat) => history.all(scope, chat, actor).map(parse),
    openTickets: scope => projectList.all(scope),
    aliases(actor) {
      const projects = new Map()
      for (const {target, alias, resource} of aliases.all(actor)) {
        if (!projects.has(target)) projects.set(target, new Map())
        projects.get(target).set(alias, resource)
      }
      return projects
    },
  }
}

// Reconciliation can span actors after a grant changes. Device polling always uses its binding.
export function chatQueue(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS chat_queue ON entities(project,json_extract(body,'$.deviceId'))
    WHERE kind='chat-turn' AND json_extract(body,'$.status') IN ('queued','running')`)
  const active = db.query(`SELECT project, body FROM entities WHERE kind='chat-turn'
    AND json_extract(body,'$.status') IN ('queued','running')
    AND (?1 IS NULL OR project=?1) AND (?2 IS NULL OR json_extract(body,'$.actor')=?2)`)
  const queue = db.query(`SELECT body FROM entities WHERE kind='chat-turn'
    AND json_extract(body,'$.status') IN ('queued','running')
    AND project=? AND json_extract(body,'$.deviceId')=? ORDER BY json_extract(body,'$.status') DESC, rowid`)
  const busy = db.query(`SELECT 1 FROM entities WHERE project=? AND json_extract(body,'$.deviceId')=? AND
    ((kind='assignment' AND json_extract(body,'$.status') IN ('running','unknown')) OR
      (kind='routing' AND json_extract(body,'$.status')='running')) LIMIT 1`)

  return {
    active: (scope, actor) => active.all(scope, actor).map(row => ({project:row.project, turn:parse(row)})),
    queued: (scope, device) => queue.all(scope, device).map(parse),
    busy: (scope, device) => !!busy.get(scope, device),
  }
}
