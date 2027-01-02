import { visibleTicketScopes } from './access.js'

export const privateScope = user => 'private-documents:' + user.id

// Lists never load document contents or old revisions.
export function documentIndex(db, scope) {
  return db.query(`SELECT json_remove(body,'$.content') AS meta FROM entities
    WHERE project=? AND kind='knowledge' ORDER BY rowid`).all(scope).map(row => JSON.parse(row.meta))
}

export function knowledgeStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_versions (
    project TEXT NOT NULL, document TEXT NOT NULL, revision INTEGER NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(project,document,revision)
  ) STRICT`)
  const append = db.query('INSERT INTO knowledge_versions VALUES (?,?,?,?)')
  const version = db.query('SELECT body FROM knowledge_versions WHERE project=? AND document=? AND revision=?')
  const versions = db.query(`SELECT revision,json_extract(body,'$.updatedAt') updatedAt,
    json_extract(body,'$.title') title,json_extract(body,'$.editor') editor,
    json_extract(body,'$.restoredFrom') restoredFrom FROM knowledge_versions
    WHERE project=? AND document=? ORDER BY revision DESC`)
  const own = db.query("SELECT id,body->>'content' content FROM entities WHERE kind='knowledge' AND project=?")
  const shared = db.query(`SELECT id,body->>'content' content FROM entities
    WHERE kind='knowledge' AND project IN (${visibleTicketScopes})`)
  return {
    append(scope, note) { append.run(scope, note.id, note.revision, JSON.stringify(note)) },
    revision(scope, id, number) {
      const row = version.get(scope, id, number)
      return row && JSON.parse(row.body)
    },
    versions: (scope, id) => versions.all(scope, id),
    contents: (user, personal) => personal ? own.iterate(privateScope(user)) : shared.iterate(user.id),
  }
}

export function discussionStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_comments (
    project TEXT NOT NULL, document TEXT NOT NULL, revision INTEGER NOT NULL,
    comment TEXT NOT NULL, edit INTEGER NOT NULL, author TEXT NOT NULL,
    name TEXT NOT NULL, content TEXT NOT NULL, updatedAt TEXT NOT NULL,
    PRIMARY KEY(project,document,comment,edit),
    FOREIGN KEY(project,document,revision) REFERENCES knowledge_versions(project,document,revision)
  ) STRICT`)
  const activity = db.query('SELECT COUNT(*) seq FROM knowledge_comments WHERE project=?')
  const append = db.query('INSERT INTO knowledge_comments VALUES (?,?,?,?,?,?,?,?,?)')
  const history = db.query(`SELECT comment,revision,edit,author,name,content,updatedAt
    FROM knowledge_comments WHERE project=? AND document=? AND comment=? ORDER BY edit DESC`)
  const page = db.query(`SELECT latest.comment,latest.revision,latest.edit,latest.author,latest.name,
    latest.content,latest.updatedAt,first.rowid cursor
    FROM knowledge_comments first JOIN knowledge_comments latest
      ON latest.project=first.project AND latest.document=first.document AND latest.comment=first.comment
    WHERE first.project=? AND first.document=? AND first.edit=1 AND first.rowid<?
      AND latest.edit=(SELECT MAX(edit) FROM knowledge_comments
        WHERE project=first.project AND document=first.document AND comment=first.comment)
    ORDER BY first.rowid DESC LIMIT 31`)
  const revisions = db.query(`SELECT revision FROM knowledge_versions WHERE project=? AND document=? ORDER BY revision DESC`)
  const exists = db.query('SELECT 1 FROM knowledge_versions WHERE project=? AND document=? AND revision=?')
  return {
    activity: scope => activity.get(scope).seq,
    history: (scope, id, comment) => history.all(scope, id, comment),
    page: (scope, id, before) => page.all(scope, id, before),
    revisions: (scope, id) => revisions.all(scope, id).map(row => row.revision),
    hasRevision: (scope, id, revision) => !!exists.get(scope, id, revision),
    append(scope, id, revision, comment, edit, user, content, time) {
      append.run(scope, id, revision, comment, edit, user.id, user.name, content, time)
    },
  }
}
