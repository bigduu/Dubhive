import { workspacePlugins } from './plugins.js'
import { randomBytes } from 'node:crypto'
import { WORKSPACE_ID } from '../../packages/resource-wire.js'
import { clientRegistry } from './storage/catalog.js'
import { eligibleMember } from './storage/workspace-use.js'
import { registration } from './git.js'
import { inventory, mcpTools } from './harnesses.js'
import { check, digest, distinct, field, id, list, now, secret } from './data.js'

function key(value) {
  const s = field(value, '能力标识', 100)
  check(s === value && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(s), '能力标识格式不正确。')
  return s
}

// Registration identifies the physical Client. Only the runtime pool selects a job's scope.
export function runtimeRegistry(db, store, allowed, npmFetch) {
  const clients = clientRegistry(db)
  const plugins = workspacePlugins(db,npmFetch)

  function canPair(owner, project) {
    return project === WORKSPACE_ID
      ? eligibleMember(db,owner)
      : allowed(owner, project, 'manage')
  }

  function invalidatePairings() {
    for (const row of clients.pending()) {
      if (!canPair(row.owner, row.project)) {
        clients.remove(row.fingerprint)
      }
    }
  }

  function register(data, onRegistered) {
    const hash = digest(field(data.code, '配对码', 100))
    const pair = clients.pairing(hash)
    check(pair && pair.expires > Date.now() && canPair(pair.owner, pair.project),
      '配对码已失效，请重新生成。', 403)
    check(pair.project !== WORKSPACE_ID || data.git == null, 'Git 工作区需在项目内单独登记。', 409)
    const skills = list(data.skills ?? [], 'Skill').map(s => ({
      id: key(s?.id), name: field(s.name, 'Skill 名称'), version: field(s.version, '版本', 80)
    }))
    const mcp = list(data.mcp ?? [], 'MCP').map(m => ({
      id: key(m?.id), name: field(m.name, 'MCP 名称'), tools: mcpTools(m.tools)
    }))
    // This optional operator label is for display only. Device credentials
    // remain the source of identity and authority, including across hosts.
    const machine = data.machine === undefined ? null : field(data.machine, '机器名称', 64)
    check(!machine || (machine === data.machine && !/[\p{Cc}/\\]/u.test(machine)), '机器名称无效。')
    const deviceId = id()
    const device = {
      ...(machine && { machine }),
      id: deviceId, pairingId: pair.pairingId, name: field(data.name, '设备名称'), workspace: field(data.workspace, '工作区别名', 255),
      harness: field(data.harness, '执行端'), createdAt: now(), revoked: false,
      skills: distinct(skills, 'Skill', s => s.id), mcp: distinct(mcp, 'MCP', m => m.id),
      supportsMcp: data.supportsMcp === true, ...plugins.inventory(deviceId,inventory(data)), ...registration(data.git),
    }
    if (pair.project !== WORKSPACE_ID) store.put(pair.project, 'device', device)
    const token = secret()
    clients.register(hash,digest(token),pair.project,device.id)
    onRegistered(pair.owner, pair.project, device)
    return { deviceId: device.id, token, projectId: pair.project, projectName: pair.projectName }
  }

  function authenticate(auth, operation) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth)?.[1]
    // devices.project is a wire identity, never evidence of an active grant.
    // The original project and its local device projection may no longer exist.
    const row = token && clients.identity(digest(token))
    check(row, '设备未注册。', 401)
    const device = row.body
    check(device.id === row.device, '运行时登记已变化。', 403)
    // A revoked device may still deliver the final receipt of its own started job.
    check(!device.revoked || operation === 'report', '设备授权已撤销。', 403)
    if (operation !== 'identity' && !device.revoked && (!row.seen || row.seen < Date.now() - 4000)) {
      clients.heartbeat(row.device)
    }
    return { project: row.project, device }
  }

  function refresh({ device }, data) {
    const update = plugins.inventory(device.id,inventory(data, device))
    const sharing = data.sharedProjects === true && (!device.legacyGit || Array.isArray(data.gitPool))
    const changed = sharing !== !!device.sharedProjects
    if (changed) device.sharedProjects = sharing
    if (!update && !changed) return false
    if (update) {
      const capable = data.supportsRefresh === true
      const completed = capable && device.refreshId && data.refreshed === device.refreshId
      if (!changed && !completed && capable === !!device.supportsRefresh &&
          JSON.stringify(update.harnesses) === JSON.stringify(device.harnesses)) return false
      Object.assign(device, update, { supportsRefresh: capable })
      if (completed) {
        delete device.refreshId
        device.refreshedAt = now()
      }
    }
    clients.refresh(device)
    return true
  }

  function pair(user,origin,p=WORKSPACE_ID,name='Workspace') {
    check(canPair(user.id, p), '当前范围不允许配对。', 403)
    const code = randomBytes(18).toString('base64url')
    const pairingId = id()
    const expires = Date.now() + 600000
    clients.issue(digest(code),p,name,user.id,expires,pairingId)
    return { code, pairingId, expiresAt: new Date(expires).toISOString(),
      command: 'dubhive setup --server ' + origin + ' --code=' + code + ' --workspace /absolute/path/to/workspace' }
  }

  return { pair, register, authenticate, refresh, invalidatePairings, plugins, saveCapabilities:clients.refresh }
}
