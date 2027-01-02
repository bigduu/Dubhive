import { resourceRow } from './workspace.js'

export function eligibleMember(db,member) {
  return !!db.query('SELECT 1 FROM access_users WHERE id=? AND NOT disabled AND NOT guest').get(member)
}

export function memberByName(db,name,except) {
  return db.query('SELECT id,name FROM access_users WHERE name=? AND id<>? AND NOT guest AND NOT disabled')
    .get(name,except)
}

export function useReceipts(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_use (
    id TEXT PRIMARY KEY, resource TEXT NOT NULL REFERENCES workspace_resources(id),
    member TEXT NOT NULL REFERENCES access_users(id), revision INTEGER NOT NULL,
    UNIQUE(resource,member)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS workspace_use_member ON workspace_use(member)`)
  const valid=db.query('SELECT 1 FROM workspace_use WHERE id=? AND member=?')
  const consent=db.query('SELECT * FROM workspace_use WHERE resource=? AND member=?')
  const remove=db.query('DELETE FROM workspace_use WHERE resource=? AND member=? AND id=?')
  const borrowed=()=>db.query(`SELECT r.*,g.id receipt,g.revision,u.name ownerName,d.seen
    FROM workspace_use g JOIN workspace_resources r ON g.resource=r.id
    JOIN access_users u ON u.id=r.owner LEFT JOIN devices d ON d.device=r.id
    WHERE g.member=? AND NOT u.disabled ORDER BY r.rowid`)
  const recipients=db.query(`SELECT g.id,g.member,g.revision,u.name FROM workspace_use g
    JOIN access_users u ON u.id=g.member WHERE g.resource=? ORDER BY g.rowid`)
  const local=db.query(`SELECT id FROM workspace_resources WHERE kind=?
    AND json_extract(body,'$.deviceId')=? AND json_extract(body,'$.id')=?`)
  return {
    valid:(key,member)=>!!valid.get(key,member),
    consent:(resource,member)=>consent.get(resource,member),
    borrowed:member=>borrowed().all(member).map(resourceRow),
    recipients:resource=>recipients.all(resource),
    capability:(kind,device,key)=>local.get(kind,device,key)?.id,
    issue:(key,resource,member,revision)=>db.query('INSERT INTO workspace_use VALUES (?,?,?,?)').run(key,resource,member,revision),
    revoke(resource,member,key) {
      if (!remove.run(resource.id,member,key).changes) return false
      if (resource.kind==='runtime') db.query(`DELETE FROM workspace_use WHERE member=? AND resource IN
        (SELECT id FROM workspace_resources WHERE kind IN ('mcp','localSkill') AND json_extract(body,'$.deviceId')=?)`)
        .run(member,resource.id)
      return true
    },
    invalidate() {
      db.exec(`DELETE FROM workspace_use WHERE member IN (SELECT id FROM access_users WHERE disabled OR guest)
        OR resource IN (SELECT r.id FROM workspace_resources r JOIN access_users u ON r.owner=u.id
          WHERE u.disabled OR u.guest OR json_extract(r.body,'$.revoked'))`)
    },
  }
}
