import { resourceRow } from './workspace.js'

export function clientRegistry(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pairings (
      fingerprint TEXT PRIMARY KEY, project TEXT NOT NULL, projectName TEXT NOT NULL,
      owner TEXT NOT NULL, expires INTEGER NOT NULL, pairingId TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS devices (
      fingerprint TEXT PRIMARY KEY, project TEXT NOT NULL, device TEXT NOT NULL UNIQUE, seen INTEGER
    ) STRICT;
  `)

  const remove=hash=>db.query('DELETE FROM pairings WHERE fingerprint=?').run(hash)
  return {
    pending:()=>db.query('SELECT fingerprint,owner,project FROM pairings').all(),
    pairing:hash=>db.query('SELECT * FROM pairings WHERE fingerprint=?').get(hash),
    remove,
    issue(hash,project,name,owner,expires,pairingId) {
      db.query('DELETE FROM pairings WHERE expires<=?').run(Date.now())
      db.query('INSERT INTO pairings VALUES(?,?,?,?,?,?)').run(hash,project,name,owner,expires,pairingId)
    },
    register(hash,fingerprint,project,device) {
      remove(hash)
      db.query('INSERT INTO devices VALUES(?,?,?,NULL)').run(fingerprint,project,device)
    },
    identity:fingerprint=>resourceRow(db.query(`SELECT d.project,d.device,d.seen,r.body
      FROM devices d JOIN workspace_resources r ON r.id=d.device AND r.kind='runtime'
      WHERE d.fingerprint=?`).get(fingerprint)),
    heartbeat:device=>db.query('UPDATE devices SET seen=? WHERE device=?').run(Date.now(),device),
    refresh:device=>db.query("UPDATE workspace_resources SET body=? WHERE id=? AND kind='runtime'")
      .run(JSON.stringify(device),device.id),
  }
}
