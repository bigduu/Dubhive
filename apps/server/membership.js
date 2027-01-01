import { check, digest, id, secret } from './data.js'

// Only a digest survives issuance. A project invitation is an unconsumed
// grant, so losing the right to grant must retire it even after a re-grant.
export function createMembership(db, {
  requireUser, allowed, grant, signIn, sessionResponse, record, permissionsChanged, nameOf, validatePassword, passwordOptions,
}) {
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

  // Both direct account creation and an invitation require an explicit,
  // managed project. No inherited team rights or workspace-wide fallback.
  function guestProject(user, {guest = false, projectId, role, teamId}) {
    check(typeof guest === 'boolean', '请选择成员类型。')
    if (!guest) return false
    check(typeof projectId === 'string' && projectId, '请为访客选择一个项目。')
    check(teamId == null && (role == null || role === 'viewer'), '访客只能获得项目只读权限。', 403)
    check(allowed(user.id, projectId, 'manage'), '只能为自己管理的项目添加访客。', 403)
    return true
  }

  function invitationScope(user, data) {
    const guest = guestProject(user,data)
    const {teamId = null, projectId = null} = data
    const role = guest ? 'viewer' : data.role ?? null
    prune()
    if (teamId !== null) check(typeof teamId === 'string' &&
      db.query('SELECT 1 FROM access_teams WHERE id=?').get(teamId), '未找到团队。', 404)
    if (projectId !== null) {
      check(allowed(user.id, projectId, 'manage'), '只能邀请成员加入你管理的项目。', 403)
      check(['viewer', 'dispatcher', 'reviewer'].includes(role), '请选择只读、派工或验收角色。')
    } else check(role === null, '请先指定项目。')
    return { guest, teamId, projectId, role }
  }

  function addExisting(actor, account, data) {
    check(!account.disabled, '无法添加已停用的账号。', 409)
    const {teamId,projectId,role} = invitationScope(actor, {...data, guest:!!account.guest})
    check(teamId || projectId, '请选择团队或项目。')
    if (teamId) {
      const inserted = db.query('INSERT OR IGNORE INTO access_members(teamId,userId) VALUES(?,?)').run(teamId,account.id)
      check(inserted.changes, '该账号已在团队中。',409)
    }
    if (projectId) {
      check(!db.query("SELECT 1 FROM access_grants WHERE projectId=? AND subjectType='user' AND subjectId=?")
        .get(projectId,account.id),'已有直接授权，请在项目权限页调整。',409)
      grant(actor,projectId,{subjectType:'user',subjectId:account.id,role})
    } else permissionsChanged()
    record(actor,'user.join',account.id,{teamId,projectId,role})
    return {ok:true}
  }

  function changeRole(actor, account, role) {
    check(actor.workspaceOwner,'仅工作空间所有者可以调整空间角色。',403)
    check(!account.workspaceOwner,'请先将所有权交接给其他成员。',409)
    check(!account.disabled && !account.guest && account.ready,'请先选择已激活的空间成员。',409)
    check(['owner','admin','member'].includes(role),'无效的空间角色。')
    check(role==='owner' || !!account.admin !== (role==='admin'),'角色未变化。',409)
    // A transfer is one transaction. Project access, resource ownership and
    // private conversations remain attached to the original account.
    if (role==='owner') db.query('UPDATE access_users SET workspaceOwner=0 WHERE id=?').run(actor.id)
    db.query('UPDATE access_users SET admin=?,workspaceOwner=? WHERE id=?')
      .run(Number(role!=='member'),Number(role==='owner'),account.id)
    revoke(account.id)
    permissionsChanged()
    record(actor,'workspace.role',account.id,{role})
    return {ok:true}
  }

  function issue(user, origin, data, target = null) {
    const {guest,teamId,projectId,role} = invitationScope(user,data)
    const key = id(), code = secret(), kind = target ? 'reset' : 'invite'
    const expiresAt = Date.now() + (target ? 30 * 60 : 24 * 3600) * 1000
    db.query('INSERT INTO access_codes VALUES(?,?,?,?,?,?,?,?,?)')
      .run(key, digest(code), user.id, target, teamId, projectId, role, expiresAt, Number(guest))
    record(user, kind + '.issued', key, { target, teamId, projectId, role, guest })
    return { id: key, code, expiresAt, url: origin + '/#' + kind + '=' + code }
  }

  function lookup(code, reset) {
    const error = '链接无效、已过期或已使用，请向空间管理员申请新链接。'
    check(typeof code === 'string' && /^[\w-]{43}$/.test(code), error, 409)
    const row = db.query(`SELECT c.* FROM access_codes c JOIN access_users u ON u.id=c.issuer
      WHERE fingerprint=? AND expiresAt>? AND u.admin AND NOT u.disabled`).get(digest(code), Date.now())
    check(row && !!row.target === reset && (!row.projectId || allowed(row.issuer, row.projectId, 'manage')), error, 409)
    return row
  }

  function revoke(userId) {
    db.query('DELETE FROM access_sessions WHERE userId=?').run(userId)
    db.query('UPDATE access_users SET authRevision=authRevision+1 WHERE id=?').run(userId)
    db.query('DELETE FROM access_codes WHERE target=?').run(userId)
  }

  function setPassword(userId, hash) {
    revoke(userId)
    db.query('UPDATE access_users SET passwordHash=? WHERE id=?').run(hash, userId)
  }

  async function redeem(request, data, reset) {
    lookup(data.code, reset)
    const name = reset ? null : nameOf(data.name)
    validatePassword(data.password)
    const hash = await Bun.password.hash(data.password, passwordOptions)
    return db.transaction(() => {
      const row = lookup(data.code, reset)
      db.query('DELETE FROM access_codes WHERE id=?').run(row.id)
      const issuer = { id: row.issuer }
      let user
      if (reset) {
        user = db.query('SELECT id,name,guest FROM access_users WHERE id=? AND NOT disabled AND NOT admin').get(row.target)
        check(user, '此账号无法使用重置链接。', 409)
        user = {id:user.id,name:user.name,admin:false,...(user.guest && {guest:true})}
        setPassword(user.id, hash)
      } else {
        check(!db.query('SELECT 1 FROM access_users WHERE name=?').get(name), '用户名已存在。', 409)
        user = { id: id(), name, admin: false, ...(row.guest && {guest:true}) }
        db.query('INSERT INTO access_users(id,name,passwordHash,admin,guest) VALUES(?,?,?,0,?)').run(user.id, name, hash, row.guest)
        if (row.teamId) db.query('INSERT INTO access_members VALUES(?,?)').run(row.teamId, user.id)
        if (row.projectId) grant(issuer, row.projectId, { subjectType: 'user', subjectId: user.id, role: row.role })
      }
      record(user, reset ? 'reset.accepted' : 'invite.accepted', row.id, { issuer: row.issuer })
      return signIn(request, user)
    }).immediate()
  }

  async function changePassword(request, data) {
    const user = requireUser(request)
    validatePassword(data.password)
    validatePassword(data.currentPassword)
    const row = db.query('SELECT passwordHash FROM access_users WHERE id=?').get(user.id)
    check(await Bun.password.verify(data.currentPassword, row.passwordHash), '当前密码不正确。', 403)
    const hash = await Bun.password.hash(data.password, passwordOptions)
    return db.transaction(() => {
      check(requireUser(request).id === user.id, '请重新登录。', 401)
      setPassword(user.id, hash)
      record(user, 'password.changed', user.id)
      return signIn(request, user)
    }).immediate()
  }

  function handle(request, path, data, origin) {
    if (path === '/api/account/revoke') return db.transaction(() => {
      const user = requireUser(request)
      revoke(user.id)
      record(user, 'user.revoke', user.id)
      return sessionResponse(request, { ok: true })
    }).immediate()
    if (path === '/api/account/password') return changePassword(request, data)
    if (path === '/api/invitations/accept') return redeem(request, data, false)
    if (path === '/api/account/reset') return redeem(request, data, true)
    const cancel = /^\/api\/invitations\/([^/]+)\/revoke$/.exec(path)
    const action = /^\/api\/users\/([^/]+)\/(disable|enable|revoke|reset|role|join)$/.exec(path)
    if (!cancel && !action && path !== '/api/invitations') return undefined
    return db.transaction(() => {
      const admin = requireUser(request, true)
      if (path === '/api/invitations') return Response.json(issue(admin, origin, data))
      if (cancel) {
        const result = db.query('DELETE FROM access_codes WHERE id=? AND issuer=?').run(cancel[1], admin.id)
        check(result.changes, '找不到有效的链接。', 404)
        record(admin, 'code.revoked', cancel[1])
        return Response.json({ ok: true })
      }
      const [, userId, operation] = action
      const user = db.query("SELECT id,admin,disabled,guest,workspaceOwner,passwordHash<>'' ready FROM access_users WHERE id=?").get(userId)
      check(user, '未找到成员。', 404)
      if (operation === 'role') return Response.json(changeRole(admin,user,data.role))
      if (operation === 'join') return Response.json(addExisting(admin,user,data))
      check(!user.workspaceOwner || admin.workspaceOwner,'仅所有者本人可管理其登录会话。',403)
      check(!user.admin || operation === 'revoke', '不能停用管理员或为管理员签发重置链接。', 403)
      check(operation === 'enable' ? user.disabled : !user.disabled, '成员状态已变化，请刷新。', 409)
      revoke(userId)
      if (operation === 'reset') {
        // Invalidate the previous password immediately. A replacement link
        // can be issued if the first expires or is withdrawn.
        db.query("UPDATE access_users SET passwordHash='' WHERE id=?").run(userId)
        return Response.json(issue(admin, origin, {}, userId))
      }
      record(admin, 'user.' + operation, userId)
      if (operation !== 'revoke') {
        db.query('UPDATE access_users SET disabled=? WHERE id=?').run(Number(operation === 'disable'), userId)
        permissionsChanged()
      }
      return Response.json({ ok: true })
    }).immediate()
  }

  return { handle, pending, prune, guestProject }
}
