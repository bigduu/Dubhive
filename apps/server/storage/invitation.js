export function createInvitationStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS access_codes (
    id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, issuer TEXT NOT NULL REFERENCES access_users,
    target TEXT REFERENCES access_users, teamId TEXT REFERENCES access_teams,
    projectId TEXT REFERENCES access_projects, role TEXT, expiresAt INTEGER NOT NULL,
    guest INTEGER NOT NULL DEFAULT 0 CHECK(guest IN (0,1) AND (NOT guest OR
      (target IS NULL AND teamId IS NULL AND projectId IS NOT NULL AND role='viewer')))
  ) STRICT`)

  function prune() {
    db.query(`DELETE FROM access_codes WHERE expiresAt<=?
      OR NOT EXISTS (SELECT 1 FROM access_users WHERE id=issuer AND admin AND NOT disabled)
      OR (projectId IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM access_effective_roles r WHERE r.userId=issuer AND r.projectId=access_codes.projectId AND r.role='owner'
      ))`).run(Date.now())
  }

  function pending(user) {
    return db.query(`SELECT id,target,teamId,projectId,role,expiresAt,guest FROM access_codes
      WHERE issuer=? AND expiresAt>? ORDER BY rowid DESC`).all(user.id, Date.now()).map(({guest,...row}) => guest ? {...row,guest:true} : row)
  }

  function issue({key, fingerprint, issuer, target, teamId, projectId, role, expiresAt, guest}) {
    db.query('INSERT INTO access_codes VALUES(?,?,?,?,?,?,?,?,?)')
      .run(key, fingerprint, issuer, target, teamId, projectId, role, expiresAt, Number(guest))
  }

  function lookup(fingerprint) {
    return db.query(`SELECT c.* FROM access_codes c JOIN access_users u ON u.id=c.issuer
      WHERE fingerprint=? AND expiresAt>? AND u.admin AND NOT u.disabled`).get(fingerprint, Date.now())
  }

  return {
    prune, pending, issue, lookup,
    cancel: (issuer, id) => !!db.query('DELETE FROM access_codes WHERE id=? AND issuer=?').run(id, issuer).changes,
    revokeResets: userId => db.query('DELETE FROM access_codes WHERE target=?').run(userId),
  }
}
