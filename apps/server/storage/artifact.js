export function artifactStore(db) {
  // Store content separately. Board refreshes, notifications and operation
  // receipts carry metadata only. Both writes share the command transaction.
  db.exec(`CREATE TABLE IF NOT EXISTS artifact_bytes (
    project TEXT NOT NULL, id TEXT NOT NULL, bytes BLOB NOT NULL,
    PRIMARY KEY(project,id)
  ) STRICT`)
  const save = db.query('INSERT INTO artifact_bytes VALUES (?,?,?)')
  const read = db.query('SELECT bytes FROM artifact_bytes WHERE project=? AND id=?')
  const versions = db.query(`SELECT count(*) total,
    count(*) FILTER (WHERE json_extract(body,'$.name')=?) sameName FROM entities
    WHERE project=? AND kind='artifact' AND json_extract(body,'$.ticketId')=?`)
  return {
    counts: (scope, ticketId, name) => versions.get(name, scope, ticketId),
    save: (scope, id, bytes) => save.run(scope, id, bytes),
    content: (scope, id) => read.get(scope, id)?.bytes,
  }
}
