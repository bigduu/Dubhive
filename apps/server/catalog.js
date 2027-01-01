import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { createKnowledge } from './knowledge.js'
import { runtimeSeen } from './runtime-pool.js'
import { registration } from './git.js'
import { invocationPolicy, visibleBot } from './bot-access.js'
import { inventory, selectHarness } from './harnesses.js'
import { createProjectSkills, resolveProjectSkills } from './project-skills.js'
import { randomBytes } from 'node:crypto'
import { check, current, digest, distinct, field, id, list, now, requireRole, secret } from './data.js'

export { WORKSPACE_ID }

function key(value) {
  const s = field(value, '能力标识', 100)
  check(s === value && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(s), '能力标识格式不正确。')
  return s
}

function tools(values) {
  const names = list(values, '工具', 128).map(value => field(value, '工具名称', 160))
  check(names.length > 0, 'MCP 需要声明已授权工具。')
  return distinct(names, '工具').sort()
}

function authorizedResources(device, data) {
  const skills = list(data.skills ?? [], 'Skill', 16).map(s => {
    const registered = device?.skills.find(x => x.id === s?.id && x.version === s?.version)
    check(registered, '所选 Skill 或版本在此执行位置不可用。', 409)
    return { id: registered.id, version: registered.version }
  })
  const mcp = list(data.mcp ?? [], 'MCP', 16).map(m => {
    const registered = device.mcp.find(x => x.id === m?.id)
    check(registered && JSON.stringify(registered.tools) === JSON.stringify(tools(m.tools)),
      '只能选择本机已核准的整组 MCP 工具。', 409)
    return { id: registered.id, tools: registered.tools }
  })
  return { skills: distinct(skills, 'Skill', x => x.id), mcp: distinct(mcp, 'MCP', x => x.id) }
}

export function createCatalog(db, store, access) {
  const knowledge = createKnowledge(db,store)
  const sharedSkills = createProjectSkills(db, store)
  db.exec(`
    CREATE TABLE IF NOT EXISTS pairings (
      fingerprint TEXT PRIMARY KEY, project TEXT NOT NULL, projectName TEXT NOT NULL,
      owner TEXT NOT NULL, expires INTEGER NOT NULL, pairingId TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS devices (
      fingerprint TEXT PRIMARY KEY, project TEXT NOT NULL, device TEXT NOT NULL UNIQUE, seen INTEGER
    ) STRICT;
  `)

  function canPair(owner, project) {
    return project === WORKSPACE_ID
      ? !!db.query('SELECT 1 FROM access_users WHERE id=? AND NOT disabled').get(owner)
      : access.allowed(owner, project, 'manage')
  }

  function invalidatePairings() {
    for (const row of db.query('SELECT fingerprint,owner,project FROM pairings').all()) {
      if (!canPair(row.owner, row.project)) {
        db.query('DELETE FROM pairings WHERE fingerprint=?').run(row.fingerprint)
      }
    }
  }

  function register(data, onRegistered) {
    const hash = digest(field(data.code, '配对码', 100))
    const pair = db.query('SELECT * FROM pairings WHERE fingerprint=?').get(hash)
    check(pair && pair.expires > Date.now() && canPair(pair.owner, pair.project),
      '配对码已失效，请重新生成。', 403)
    check(pair.project !== WORKSPACE_ID || data.git == null, 'Git 工作区需在项目内单独登记。', 409)
    const skills = list(data.skills ?? [], 'Skill').map(s => ({
      id: key(s?.id), name: field(s.name, 'Skill 名称'), version: field(s.version, '版本', 80)
    }))
    const mcp = list(data.mcp ?? [], 'MCP').map(m => ({
      id: key(m?.id), name: field(m.name, 'MCP 名称'), tools: tools(m.tools)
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
    db.query('DELETE FROM pairings WHERE fingerprint=?').run(hash)
    db.query('INSERT INTO devices VALUES(?,?,?,NULL)').run(digest(token), pair.project, device.id)
    onRegistered(pair.owner, pair.project, device)
    return { deviceId: device.id, token, projectId: pair.project, projectName: pair.projectName }
  }

  function authenticate(auth, operation) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth)?.[1]
    // devices.project is a wire identity, never evidence of an active grant.
    // The original project and its local device projection may no longer exist.
    const row = token && db.query(`SELECT d.project,d.device,d.seen,r.body
      FROM devices d JOIN workspace_resources r ON r.id=d.device AND r.kind='runtime'
      WHERE d.fingerprint=?`).get(digest(token))
    check(row, '设备未注册。', 401)
    const device = JSON.parse(row.body)
    check(device.id === row.device, '运行时登记已变化。', 403)
    // A revoked device may still deliver the final receipt of its own started job.
    check(!device.revoked || operation === 'report', '设备授权已撤销。', 403)
    if (operation !== 'identity' && !device.revoked && (!row.seen || row.seen < Date.now() - 4000)) {
      db.query('UPDATE devices SET seen=? WHERE device=?').run(Date.now(), row.device)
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
    db.query("UPDATE workspace_resources SET body=? WHERE id=? AND kind='runtime'")
      .run(JSON.stringify(device),device.id)
    return true
  }

  // This namespace cannot be addressed by a project route or a Client grant.
  // Resolve it exclusively from the current session, including for history,
  // folder lookups and idempotency receipts.
  const privateScope = user => 'private-documents:' + user.id
  // Read only metadata for lists and polling. The history reader re-checks
  // the selected scope before returning the requested revision's body.
  const summaries = db.query(`SELECT json_remove(body,'$.content') AS meta FROM entities
    WHERE project=? AND kind='knowledge' ORDER BY rowid`)
  const documentIndex = scope => summaries.all(scope).map(row=>JSON.parse(row.meta))
  function documents(scope) {
    return {
      knowledge:documentIndex(scope),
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
    if (path==='knowledge/search') return knowledge.matches(privateScope(user),user,data)
    return knowledge.command({projectId:privateScope(user),user,permissions:['view','manage']},path,data)
  }

  function snapshot(project, manage, userId) {
    const dispatch = access.allowed(userId, project, 'dispatch')
    const clientGroups = new Map()
    const seen = runtimeSeen(db,project,clientGroups)
    const imported = new Map(db.query(`SELECT json_extract(pin.value,'$.id') id, g.kind FROM resource_grants g, json_each(g.refs) pin
      WHERE g.target=? AND g.revokedAt IS NULL`).all(project).map(s=>[s.id,s.kind]))
    const readOnly = new Set(manage ? db.query(`SELECT r.id FROM workspace_resources r
      JOIN resource_grants g ON g.resourceId=r.id WHERE g.target=? AND g.direct=1 AND g.revokedAt IS NULL AND r.owner<>?`)
      .all(project,userId).map(r=>r.id) : [])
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
        const stamp = seen.get(d.id)
        if (readOnly.has(d.id)) d.canEdit=false
        if (!manage) {
          delete d.pairingId
          delete d.repositoryKey
        }
        if (hiddenDevices.has(d.id)) Object.assign(d,{skills:[],mcp:[]})
        return { ...d, clientGroup:clientGroups.get(d.id), lastSeenAt: stamp ? new Date(stamp).toISOString() : null,
          online: Boolean(!d.revoked && stamp && stamp > Date.now() - 20000) }
      }),
      bots,
      projectSkills: sharedSkills.snapshot(project).filter(s=>!hiddenSkills.has(s.id)).map(s=>imported.has(s.id) ? {...s,shared:true,botOnly:imported.get(s.id)==='bot'} : readOnly.has(s.id) ? {...s,canEdit:false} : s),
      knowledge: documentIndex(project),
      knowledgeFolders: store.all(project, 'knowledge-folder'),
      knowledgeActivity: knowledge.activity(project),
    }
  }

  function pair(user,origin,p=WORKSPACE_ID,name='Workspace') {
    const code = randomBytes(18).toString('base64url')
    const pairingId = id()
    const expires = Date.now() + 600000
    db.query('DELETE FROM pairings WHERE expires<=?').run(Date.now())
    db.query('INSERT INTO pairings VALUES(?,?,?,?,?,?)')
      .run(digest(code), p, name, user.id, expires, pairingId)
    return { code, pairingId, expiresAt: new Date(expires).toISOString(),
      command: 'dubhive setup --server ' + origin + ' --code=' + code + ' --workspace /absolute/path/to/workspace' }
  }

  function manage(board, path, data, origin) {
    if (path === 'knowledge' || path.startsWith('knowledge/')) return knowledge.command(board,path,data)
    requireRole(board.permissions, 'manage')
    const p = board.projectId
    const sharedPin = key => typeof key === 'string' && db.query(`SELECT g.kind FROM resource_grants g, json_each(g.refs) pin
      WHERE target=? AND g.revokedAt IS NULL AND json_extract(pin.value,'$.id')=?`).get(p,key)
    if (path === 'skills') {
      check(!sharedPin(data.id),'共享 Skill 为固定版本，请在工作空间维护。',403)
      return sharedSkills.save(p, board.user, data, () => {
        if (typeof data.id !== 'string') return
        const resource=db.query("SELECT json_extract(body,'$.revision') revision FROM workspace_resources WHERE kind='skill' AND id=?").get(data.id)
        if (resource) current(resource.revision,data.revision)
      })
    }
    if (path === 'pair') return pair(board.user,origin,p,board.projects.find(pr=>pr.id===p).name)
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
    check(bot.projectSkills.every(pin=>sharedPin(pin.id)?.kind!=='bot'),'该 Skill 仅供已授权智能体使用。',403)
    return store.put(p,kind,bot)
  }

  return { documentIndex, pair, register, authenticate, refresh, snapshot, manage, invalidatePairings, privateDocument, privateDocuments, workspaceDocument, workspaceDocuments }
}

// No remote image fetching. Only a single emoji or a tiny normalized
// WebP thumbnail is copied into the authorized directory.
export function agentAvatar(value) {
  if (!value) return {}
  check(typeof value === 'string' && value.length <= 16384, '头像无效或过大。')
  if (/^\p{Extended_Pictographic}\uFE0F?$/u.test(value)) return {avatar:value}
  const prefix = 'data:image/webp;base64,'
  check(value.startsWith(prefix), '请选择有效的头像。')
  const bytes = Buffer.from(value.slice(prefix.length),'base64')
  check(bytes.length >= 30 && prefix + bytes.toString('base64') === value &&
    bytes.toString('latin1',0,4)==='RIFF' && bytes.readUInt32LE(4)===bytes.length-8 &&
    bytes.toString('latin1',8,12)==='WEBP','头像格式无效。')
  // Chromium may include a colour profile before the VP8 image chunk.
  let offset = 12
  if (bytes.toString('latin1',12,16)==='VP8X') {
    check(bytes.readUInt32LE(16)===10 && (bytes[20] & ~32)===0 &&
      bytes.readUIntLE(24,3)===79 && bytes.readUIntLE(27,3)===79,'头像格式无效。')
    offset = 30
    if (bytes.length >= 38 && bytes.toString('latin1',30,34)==='ICCP') {
      const length = bytes.readUInt32LE(34)
      offset += 8 + length + length%2
    }
  }
  check(bytes.length >= offset+18 && bytes.toString('latin1',offset,offset+4)==='VP8 ' &&
    bytes.readUIntLE(offset+11,3)===0x2a019d &&
    bytes.readUInt16LE(offset+14)===80 && bytes.readUInt16LE(offset+16)===80,'头像格式无效。')
  return {avatar:value}
}

// Starters are public suggestions for authorized chats, never agent instructions.
export function agentStarters(value, draft = false) {
  if (value === undefined) return {}
  const starters = list(value, '开场建议', 3).map(item => {
    check(typeof item?.label === 'string' && typeof item.prompt === 'string' &&
      Object.keys(item).length === 2 && item.label.length <= 80 && item.prompt.length <= 4000, '请检查开场建议的名称和内容。')
    const label = field(item.label, '开场建议名称', 80, draft)
    const prompt = field(item.prompt, '开场建议内容', 4000, draft)
    return draft ? item : {label, prompt}
  })
  return starters.length ? {starters} : {}
}

export function defineBot(access,board,prior,data,device,resolve) {
  if (prior) current(prior.revision, data.revision)
  const entry = { id: prior?.id ?? id(), revision: (prior?.revision ?? 0) + 1, updatedAt: now() }
  check(!device?.botOnly,'此运行时只供已授权智能体使用。',403)
  check(!device?.revoked, '该设备已停用。', 409)
  const harnessId = data.harnessId ?? (device && prior?.deviceId === device.id ? prior.harnessId : undefined)
  const selected = selectHarness(device, { harnessId, mcp: data.mcp })
  const description = data.description === undefined ? prior?.description ?? '' : data.description
  check(typeof description === 'string', '请填写智能体简介或留空。')
  const pins = data.projectSkills === undefined ? prior?.projectSkills : data.projectSkills
  const modelId = field(data.modelId === undefined ? prior?.modelId : data.modelId, 'ACP 模型 ID', 120, true)
  check(!/\s/.test(modelId), '模型 ID 请勿包含空白字符。')
  const projectSkills = resolve(pins).map(({id,revision})=>({id,revision}))
  return { ...entry, ...agentAvatar(data.avatar === undefined ? prior?.avatar : data.avatar), deviceId: device?.id ?? null, name: field(data.name, 'Bot 名称'),
    ...invocationPolicy(access, board, prior, data.access),
    ...agentStarters(data.starters === undefined ? prior?.starters : data.starters),
    description: field(description, '智能体简介', 500, true), projectSkills,
    ...(selected.id && { harnessId: selected.id }),
    ...(modelId && {modelId}),
    instructions: field(data.instructions, 'Bot 指引', 4000), ...authorizedResources(device, data) }
}
