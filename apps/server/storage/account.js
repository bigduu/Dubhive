import { publicUser } from './access.js'

export function createAccountStore(db) {
  function currentSession(key, now) {
    const row = db.query(`SELECT u.id,u.name,u.admin,u.guest,u.workspaceOwner FROM access_sessions s
      JOIN access_users u ON u.id=s.userId WHERE s.digest=? AND s.expiresAt>? AND NOT u.disabled`).get(key, now)
    return row && publicUser(row)
  }

  function startSession(previous, key, userId, now, expiresAt) {
    db.query('DELETE FROM access_sessions WHERE digest=? OR expiresAt<=?').run(previous, now)
    db.query('INSERT INTO access_sessions VALUES(?,?,?)').run(key, userId, expiresAt)
  }

  function revoke(userId) {
    db.query('DELETE FROM access_sessions WHERE userId=?').run(userId)
    db.query('UPDATE access_users SET authRevision=authRevision+1 WHERE id=?').run(userId)
  }

  function create({id, name, admin, guest = false, workspaceOwner = false}, hash) {
    db.query('INSERT INTO access_users(id,name,passwordHash,admin,guest,workspaceOwner) VALUES(?,?,?,?,?,?)')
      .run(id, name, hash, Number(admin), Number(guest), Number(workspaceOwner))
  }

  function setRole(actorId, userId, role) {
    if (role === 'owner') db.query('UPDATE access_users SET workspaceOwner=0 WHERE id=?').run(actorId)
    db.query('UPDATE access_users SET admin=?,workspaceOwner=? WHERE id=?')
      .run(Number(role !== 'member'), Number(role === 'owner'), userId)
  }

  return {
    currentSession, startSession, revoke, create, setRole,
    needsSetup: () => !db.query('SELECT 1 FROM access_users LIMIT 1').get(),
    nameTaken: name => !!db.query('SELECT 1 FROM access_users WHERE name=?').get(name),
    endSession: key => db.query('DELETE FROM access_sessions WHERE digest=?').run(key),
    login: name => db.query("SELECT * FROM access_users WHERE name=? AND NOT disabled AND passwordHash<>''").get(name),
    stillActive: (userId, revision) => !!db.query('SELECT 1 FROM access_users WHERE id=? AND authRevision=? AND NOT disabled')
      .get(userId, revision),
    resetTarget: userId => db.query('SELECT id,name,guest FROM access_users WHERE id=? AND NOT disabled AND NOT admin').get(userId),
    passwordHash: userId => db.query('SELECT passwordHash FROM access_users WHERE id=?').get(userId).passwordHash,
    setPassword: (userId, hash) => db.query('UPDATE access_users SET passwordHash=? WHERE id=?').run(hash, userId),
    setDisabled: (userId, disabled) => db.query('UPDATE access_users SET disabled=? WHERE id=?').run(Number(disabled), userId),
  }
}
