import { check } from '../data.js'

// A valid event credential determines the project. Rotation can never move a connection.
export function connectionStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_connections (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, fingerprint TEXT, body TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS project_connection_list ON project_connections(project);
  CREATE TABLE IF NOT EXISTS github_receipts(
    connection TEXT NOT NULL, event TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
    PRIMARY KEY(connection,event)
  ) STRICT`)
  const all = db.query('SELECT body FROM project_connections WHERE project=? ORDER BY rowid DESC')
  const get = db.query('SELECT body FROM project_connections WHERE project=? AND id=?')
  const authenticate = db.query('SELECT project,body FROM project_connections WHERE id=? AND fingerprint=?')
  const save = db.query(`INSERT INTO project_connections VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,body=excluded.body WHERE project=excluded.project`)
  const history = db.query('SELECT * FROM github_receipts WHERE connection=? AND event=?')
  const record = db.query('INSERT INTO github_receipts VALUES(?,?,?,?)')
  const list = p => all.all(p).map(r=>JSON.parse(r.body))
  const enabled = db.query('SELECT project,body FROM project_connections WHERE fingerprint IS NOT NULL')
  const binding = row => row && {project:row.project, connection:JSON.parse(row.body)}
  return {
    list,
    get(project, id) {
      const row = get.get(project, id)
      return row && JSON.parse(row.body)
    },
    save(project, connection, fingerprint) {
      const result = save.run(connection.id, project, fingerprint, JSON.stringify(connection))
      check(result.changes, '找不到该项目连接。', 404)
    },
    enabled: () => enabled.all().map(binding),
    authenticate: (id, fingerprint) => binding(authenticate.get(id, fingerprint)),
    receipt(connection, event) {
      const row = history.get(connection, event)
      return row && {fingerprint:row.fingerprint, result:JSON.parse(row.result)}
    },
    record(connection, event, fingerprint, result) {
      record.run(connection, event, fingerprint, JSON.stringify(result))
    },
  }
}
