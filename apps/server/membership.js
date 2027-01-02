import { createInvitationStore } from './storage/invitation.js'
import { check, digest, id, secret } from './data.js'

// Only a digest survives issuance. A project invitation is an unconsumed
// grant, so losing the right to grant must retire it even after a re-grant.
export function createMembership(db, {
  accounts, members, requireUser, allowed, grant, signIn, sessionResponse, record, permissionsChanged, nameOf, validatePassword, passwordOptions,
}) {
  const invitations = createInvitationStore(db)
  const { pending, prune } = invitations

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
      members.hasTeam(teamId), '未找到团队。', 404)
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
      check(members.addMember(teamId, account.id), '该账号已在团队中。',409)
    }
    if (projectId) {
      check(!members.hasDirectGrant(projectId,account.id),'已有直接授权，请在项目权限页调整。',409)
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
    accounts.setRole(actor.id, account.id, role)
    revoke(account.id)
    permissionsChanged()
    record(actor,'workspace.role',account.id,{role})
    return {ok:true}
  }

  function issue(user, origin, data, target = null) {
    const {guest,teamId,projectId,role} = invitationScope(user,data)
    const key = id(), code = secret(), kind = target ? 'reset' : 'invite'
    const expiresAt = Date.now() + (target ? 30 * 60 : 24 * 3600) * 1000
    invitations.issue({ key, fingerprint:digest(code), issuer:user.id, target, teamId, projectId, role, expiresAt, guest })
    record(user, kind + '.issued', key, { target, teamId, projectId, role, guest })
    return { id: key, code, expiresAt, url: origin + '/#' + kind + '=' + code }
  }

  function lookup(code, reset) {
    const error = '链接无效、已过期或已使用，请向空间管理员申请新链接。'
    check(typeof code === 'string' && /^[\w-]{43}$/.test(code), error, 409)
    const row = invitations.lookup(digest(code))
    check(row && !!row.target === reset && (!row.projectId || allowed(row.issuer, row.projectId, 'manage')), error, 409)
    return row
  }

  function revoke(userId) {
    accounts.revoke(userId)
    invitations.revokeResets(userId)
  }

  function setPassword(userId, hash) {
    revoke(userId)
    accounts.setPassword(userId, hash)
  }

  async function redeem(request, data, reset) {
    lookup(data.code, reset)
    const name = reset ? null : nameOf(data.name)
    validatePassword(data.password)
    const hash = await Bun.password.hash(data.password, passwordOptions)
    return db.transaction(() => {
      const row = lookup(data.code, reset)
      invitations.cancel(row.issuer, row.id)
      const issuer = { id: row.issuer }
      let user
      if (reset) {
        user = accounts.resetTarget(row.target)
        check(user, '此账号无法使用重置链接。', 409)
        user = {id:user.id,name:user.name,admin:false,...(user.guest && {guest:true})}
        setPassword(user.id, hash)
      } else {
        check(!accounts.nameTaken(name), '用户名已存在。', 409)
        user = { id: id(), name, admin: false, ...(row.guest && {guest:true}) }
        accounts.create(user, hash)
        if (row.teamId) members.addMember(row.teamId, user.id)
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
    check(await Bun.password.verify(data.currentPassword, accounts.passwordHash(user.id)), '当前密码不正确。', 403)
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
        check(invitations.cancel(admin.id, cancel[1]), '找不到有效的链接。', 404)
        record(admin, 'code.revoked', cancel[1])
        return Response.json({ ok: true })
      }
      const [, userId, operation] = action
      const user = members.member(userId)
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
        accounts.setPassword(userId, '')
        return Response.json(issue(admin, origin, {}, userId))
      }
      record(admin, 'user.' + operation, userId)
      if (operation !== 'revoke') {
        accounts.setDisabled(userId, operation === 'disable')
        permissionsChanged()
      }
      return Response.json({ ok: true })
    }).immediate()
  }

  return { handle, pending, prune, guestProject }
}
