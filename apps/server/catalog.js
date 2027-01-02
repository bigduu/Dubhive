import { clientRegistry } from './storage/catalog.js'
import { documentIndex, privateScope } from './storage/knowledge.js'
import { projectPins, readOnlyResources, directSkill } from './storage/grant.js'
import { eligibleMember } from './storage/workspace-use.js'
import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { createKnowledge } from './knowledge.js'
import { runtimePresence, runtimeSeen } from './storage/runtime.js'
import { registration } from './git.js'
import { defineBot, mcpTools } from './agent-definition.js'
import { visibleBot } from './bot-access.js'
import { inventory } from './harnesses.js'
import { createProjectSkills, resolveProjectSkills } from './project-skills.js'
import { randomBytes } from 'node:crypto'
import { check, current, digest, distinct, field, id, list, now, requireRole, secret } from './data.js'

function key(value) {
  const s = field(value, '能力标识', 100)
  check(s === value && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(s), '能力标识格式不正确。')
  return s
}

export function createCatalog(db, store, access) {
  const knowledge = createKnowledge(db,store)
  const sharedSkills = createProjectSkills(db, store)
  const clients = clientRegistry(db)

  function canPair(owner, project) {
    return project === WORKSPACE_ID
      ? eligibleMember(db,owner)
      : access.allowed(owner, project, 'manage')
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
    const device = {
      ...(machine && { machine }),
      id: id(), pairingId: pair.pairingId, name: field(data.name, '设备名称'), workspace: field(data.workspace, '工作区别名', 255),
      harness: field(data.harness, '执行端'), createdAt: now(), revoked: false,
      skills: distinct(skills, 'Skill', s => s.id), mcp: distinct(mcp, 'MCP', m => m.id),
      supportsMcp: data.supportsMcp === true, ...inventory(data), ...registration(data.git),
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
    const update = inventory(data, device)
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

  function documents(scope) {
    return {
      knowledge:documentIndex(db,scope),
      knowledgeFolders:store.all(scope,'knowledge-folder'),
    }
  }
  const privateDocuments = user => documents(privateScope(user))
  function workspaceDocuments(user) {
    check(user,'请先登录。',401)
    return {projectId:null,...documents(WORKSPACE_SCOPE),knowledgeActivity:knowledge.activity(WORKSPACE_SCOPE)}
  }
  // Sharing a document grants no project rights. The namespace is derived
  // from the route and only the authenticated author can change a comment.
  function workspaceDocument(user, path, data) {
    check(user,'请先登录。',401)
    check(data.projectId == null && !data.private,'请核对文档所属范围。')
    return knowledge.command({projectId:WORKSPACE_SCOPE,user,permissions:['view','dispatch','manage']},path,data)
  }
  function privateDocument(user, path, data) {
    check(user,'请先登录。',401)
    if (path==='knowledge/publish') return knowledge.publish(privateScope(user),user,data)
    if (path==='knowledge/search') return knowledge.matches(user,data)
    return knowledge.command({projectId:privateScope(user),user,permissions:['view','manage']},path,data)
  }

  function snapshot(project, manage, userId) {
    const dispatch = access.allowed(userId, project, 'dispatch')
    const clientGroups = new Map()
    const seen = runtimeSeen(db,project,clientGroups)
    const imported = projectPins(db,project)
    const readOnly = manage ? readOnlyResources(db,project,userId) : new Set()
    const bots = store.all(project,'bot').filter(bot=>!bot.revoked).map(bot=>visibleBot(bot,manage,userId,dispatch))
    // A private grant is callable only by its owner. Other target members see
    // the identity for work history, never the private recipe or dependencies.
    const hiddenDevices = new Set(), hiddenSkills = new Set()
    for (const bot of bots) {
      if (readOnly.has(bot.id)) bot.canEdit=false
      if (!bot.canInvoke && bot.ownerId!==userId) delete bot.starters
      if (bot.access.mode==='project' || bot.canInvoke || bot.ownerId===userId) continue
      if (bot.shared && store.get(project,'device',bot.deviceId).botOnly) hiddenDevices.add(bot.deviceId)
      if (bot.shared) for (const ref of bot.projectSkills) hiddenSkills.add(ref.id)
      Object.assign(bot,{instructions:'',projectSkills:[],skills:[],mcp:[]})
    }
    return {
      devices: store.all(project, 'device').map(d => {
        const stamp = d.revoked ? null : seen.get(d.id)
        if (readOnly.has(d.id)) d.canEdit=false
        if (!manage) {
          delete d.pairingId
          delete d.repositoryKey
        }
        if (hiddenDevices.has(d.id)) Object.assign(d,{skills:[],mcp:[]})
        return { ...d, clientGroup:clientGroups.get(d.id), ...runtimePresence(stamp) }
      }),
      bots,
      projectSkills: sharedSkills.snapshot(project).filter(s=>!hiddenSkills.has(s.id)).map(s=>imported.has(s.id) ? {...s,shared:true,botOnly:imported.get(s.id)==='bot'} : readOnly.has(s.id) ? {...s,canEdit:false} : s),
      knowledge: documentIndex(db,project),
      knowledgeFolders: store.all(project, 'knowledge-folder'),
      knowledgeActivity: knowledge.activity(project),
    }
  }

  function pair(user,origin,p=WORKSPACE_ID,name='Workspace') {
    const code = randomBytes(18).toString('base64url')
    const pairingId = id()
    const expires = Date.now() + 600000
    clients.issue(digest(code),p,name,user.id,expires,pairingId)
    return { code, pairingId, expiresAt: new Date(expires).toISOString(),
      command: 'dubhive setup --server ' + origin + ' --code=' + code + ' --workspace /absolute/path/to/workspace' }
  }

  function manage(board, path, data, origin) {
    if (path === 'knowledge' || path.startsWith('knowledge/')) return knowledge.command(board,path,data)
    requireRole(board.permissions, 'manage')
    const p = board.projectId
    const pins = projectPins(db,p)
    if (path === 'skills') {
      check(!pins.has(data.id),'共享 Skill 为固定版本，请在工作空间维护。',403)
      return sharedSkills.save(p, board.user, data, () => {
        if (typeof data.id !== 'string') return
        const resource=directSkill(db,p,data.id)
        if (resource) current(resource.revision,data.revision)
      })
    }
    if (path === 'pair') return pair(board.user,origin,p,board.profile.name)
    const refreshRequest = /^devices\/([^/]+)\/refresh$/.exec(path)
    if (refreshRequest) {
      check(Object.keys(data).every(key => key === 'operationId'), '重新发现不接受任何参数。')
      return store.once(p, board.user.id, path, data, () => {
        const d = store.get(p, 'device', refreshRequest[1])
        check(!d.revoked && d.harnesses && d.supportsRefresh, '请更新 Client 并启用自动发现。', 409)
        if (!d.refreshId) {
          check(!d.refreshRequestedAt || Date.now() - Date.parse(d.refreshRequestedAt) >= 30000,
            '刚刚请求过重新发现，请稍后重试。', 429)
          store.put(p, 'device', { ...d, refreshId: id(), refreshRequestedAt: now() })
        }
        return { ok: true }
      })
    }
    const revoke = /^devices\/([^/]+)\/revoke$/.exec(path)
    if (revoke) {
      const d = store.get(p, 'device', revoke[1])
      check(!d.shared,'请在团队资源中撤销项目授权。',403)
      if (!d.revoked) store.put(p, 'device', { ...d, revoked: true, revokedAt: now() })
      return { ok: true }
    }
    check(path === 'bots', '此操作不存在。', 404)
    const kind = 'bot'
    const prior = data.id == null ? null : store.get(p, kind, data.id)
    check(!prior?.shared,'共享智能体只能在工作空间编辑。',403)
    const device = data.deviceId == null ? null : store.get(p, 'device', data.deviceId)
    const bot = defineBot(access,board,prior,data,device,pins=>resolveProjectSkills(db,p,pins))
    check(bot.projectSkills.every(pin=>pins.get(pin.id)!=='bot'),'该 Skill 仅供已授权智能体使用。',403)
    return store.put(p,kind,bot)
  }

  return { documentIndex:scope=>documentIndex(db,scope), pair, register, authenticate, refresh, snapshot, manage, invalidatePairings, privateDocument, privateDocuments, workspaceDocument, workspaceDocuments }
}
