import { WORKSPACE_SCOPE } from '../../../packages/resource-wire.js'
import { now } from '../data.js'

export function agentDraftStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_drafts (
    actor TEXT NOT NULL REFERENCES access_users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, slot TEXT NOT NULL, id TEXT NOT NULL,
    revision TEXT NOT NULL, updatedAt TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(actor,scope,slot,id)
  ) STRICT`)
  const list = db.query(`SELECT id,revision,updatedAt,json_extract(body,'$.name') AS name FROM agent_drafts
    WHERE actor=? AND scope=? AND slot=? ORDER BY updatedAt DESC`)
  const read = db.query('SELECT revision,body FROM agent_drafts WHERE actor=? AND scope=? AND slot=? AND id=?')
  const save = db.query(`INSERT INTO agent_drafts VALUES (?,?,?,?,?,?,?) ON CONFLICT(actor,scope,slot,id)
    DO UPDATE SET revision=excluded.revision, updatedAt=excluded.updatedAt, body=excluded.body`)
  const remove = db.query('DELETE FROM agent_drafts WHERE actor=? AND scope=? AND slot=? AND id=?')
  const direct = db.query('SELECT 1 FROM resource_grants WHERE resourceId=? AND target=? AND direct=1 AND revokedAt IS NULL')
  return {
    directlyGranted: (resource, projectId) => !!direct.get(resource, projectId),
    forSlot(actor, projectId, slot) {
      const key = [actor, projectId ?? WORKSPACE_SCOPE, slot]
      return {
        list: () => list.all(...key),
        read(id) {
          const row = read.get(...key, id)
          return row && {revision:row.revision, body:JSON.parse(row.body)}
        },
        save: (id, revision, body) => save.run(...key, id, revision, now(), JSON.stringify(body)),
        remove: id => remove.run(...key, id),
      }
    },
  }
}

export function ticketDraftStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_drafts (
    actor TEXT NOT NULL REFERENCES access_users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, slot TEXT NOT NULL, revision TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(actor,scope,slot)
  ) STRICT`)
  const read = db.query('SELECT revision,body FROM ticket_drafts WHERE actor=? AND scope=? AND slot=?')
  const write = db.query(`INSERT INTO ticket_drafts VALUES (?,?,?,?,?) ON CONFLICT(actor,scope,slot)
    DO UPDATE SET revision=excluded.revision, body=excluded.body`)
  const remove = db.query('DELETE FROM ticket_drafts WHERE actor=? AND scope=? AND slot=?')
  return (actor, scope, slot) => ({
    read() {
      const row = read.get(actor, scope, slot)
      return row && {revision:row.revision, text:JSON.parse(row.body)}
    },
    save: (revision, text) => write.run(actor, scope, slot, revision, JSON.stringify(text)),
    remove: () => remove.run(actor, scope, slot),
  })
}

export function preferenceStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_preferences (
    userId TEXT PRIMARY KEY REFERENCES access_users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, settings TEXT NOT NULL
  )`)
  const get = db.query('SELECT revision, settings FROM personal_preferences WHERE userId=?')
  const write = db.query(`INSERT INTO personal_preferences VALUES (?,?,?)
    ON CONFLICT(userId) DO UPDATE SET revision=excluded.revision, settings=excluded.settings`)
  return {
    read(userId) {
      const row = get.get(userId)
      return row && {revision:row.revision, settings:JSON.parse(row.settings)}
    },
    save: (userId, revision, settings) => write.run(userId, revision, JSON.stringify(settings)),
  }
}
