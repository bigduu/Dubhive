import { registration } from './git.js'
import { invocationPolicy, visibleBot } from './bot-access.js'
import { inventory, selectHarness } from './harnesses.js'
import { createProjectSkills, resolveProjectSkills } from './project-skills.js'
import { randomBytes } from 'node:crypto'
import { check, current, digest, distinct, field, id, list, now, requireRole, secret } from './data.js'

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
  const sharedSkills = createProjectSkills(db, store)
  db.exec(`
    CREATE TABLE IF NOT EXISTS pairings (
      fingerprint TEXT PRIMARY KEY, project TEXT NOT NULL, projectName TEXT NOT NULL,
      owner TEXT NOT NULL, expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS devices (
      fingerprint TEXT PRIMARY KEY, project TEXT NOT NULL, device TEXT NOT NULL UNIQUE, seen INTEGER
    ) STRICT;
  `)
  if (!db.query('PRAGMA table_info(pairings)').all().some(c => c.name === 'pairingId')) {
    db.exec('ALTER TABLE pairings ADD COLUMN pairingId TEXT')
  }

  function invalidatePairings() {
    for (const row of db.query('SELECT fingerprint,owner,project FROM pairings').all()) {
      if (!access.allowed(row.owner, row.project, 'manage')) {
        db.query('DELETE FROM pairings WHERE fingerprint=?').run(row.fingerprint)
      }
    }
  }

  function register(data) {
    const hash = digest(field(data.code, '配对码', 100))
    const pair = db.query('SELECT * FROM pairings WHERE fingerprint=?').get(hash)
    check(pair && pair.expires > Date.now() && access.allowed(pair.owner, pair.project, 'manage'),
      '配对码已失效，请在项目内重新生成。', 403)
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
    const device = store.put(pair.project, 'device', {
      ...(machine && { machine }),
      id: id(), pairingId: pair.pairingId, name: field(data.name, '设备名称'), workspace: field(data.workspace, '工作区别名', 255),
      harness: field(data.harness, '执行端'), createdAt: now(), revoked: false,
      skills: distinct(skills, 'Skill', s => s.id), mcp: distinct(mcp, 'MCP', m => m.id),
      supportsMcp: data.supportsMcp === true, ...inventory(data), ...registration(data.git),
    })
    const token = secret()
    db.query('DELETE FROM pairings WHERE fingerprint=?').run(hash)
    db.query('INSERT INTO devices VALUES(?,?,?,NULL)').run(digest(token), pair.project, device.id)
    return { deviceId: device.id, token, projectId: pair.project, projectName: pair.projectName }
  }

  function authenticate(auth, operation) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth)?.[1]
    const row = token && db.query('SELECT * FROM devices WHERE fingerprint=?').get(digest(token))
    check(row, '设备未注册。', 401)
    const device = store.get(row.project, 'device', row.device)
    // A revoked device may still deliver the final receipt of its own started job.
    check(!device.revoked || operation === 'report', '设备授权已撤销。', 403)
    if (operation !== 'identity' && !device.revoked && (!row.seen || row.seen < Date.now() - 4000)) {
      db.query('UPDATE devices SET seen=? WHERE device=?').run(Date.now(), row.device)
    }
    return { project: row.project, device }
  }

  function refresh({ project, device }, data) {
    const update = inventory(data, device)
    if (!update || JSON.stringify(update.harnesses) === JSON.stringify(device.harnesses)) return false
    Object.assign(device, update)
    store.put(project, 'device', device)
    return true
  }

  function snapshot(project, manage, userId) {
    const dispatch = access.allowed(userId, project, 'dispatch')
    const seen = new Map(db.query('SELECT device,seen FROM devices WHERE project=?').all(project)
      .map(r => [r.device, r.seen]))
    return {
      devices: store.all(project, 'device').map(d => {
        const stamp = seen.get(d.id)
        if (!manage) delete d.pairingId
        return { ...d, lastSeenAt: stamp ? new Date(stamp).toISOString() : null,
          online: Boolean(!d.revoked && stamp && stamp > Date.now() - 20000) }
      }),
      bots: store.all(project, 'bot').map(bot => visibleBot(bot, manage, userId, dispatch)),
      projectSkills: sharedSkills.snapshot(project),
      knowledge: store.all(project, 'knowledge'),
    }
  }

  function manage(board, path, data, origin) {
    requireRole(board.permissions, 'manage')
    const p = board.projectId
    if (path === 'skills') return sharedSkills.save(p, board.user, data)
    if (path === 'pair') {
      const code = randomBytes(18).toString('base64url')
      const pairingId = id()
      const expires = Date.now() + 600000
      db.query('DELETE FROM pairings WHERE expires<=?').run(Date.now())
      db.query('INSERT INTO pairings VALUES(?,?,?,?,?,?)')
        .run(digest(code), p, board.projects.find(pr => pr.id === p).name, board.user.id, expires, pairingId)
      return { code, pairingId, expiresAt: new Date(expires).toISOString(),
        command: 'dubhive setup --server ' + origin + ' --code=' + code + ' --workspace /absolute/path/to/workspace' }
    }
    const revoke = /^devices\/([^/]+)\/revoke$/.exec(path)
    if (revoke) {
      const d = store.get(p, 'device', revoke[1])
      if (!d.revoked) store.put(p, 'device', { ...d, revoked: true, revokedAt: now() })
      return { ok: true }
    }
    check(path === 'knowledge' || path === 'bots', '此操作不存在。', 404)
    const kind = path === 'bots' ? 'bot' : path
    const prior = data.id == null ? null : store.get(p, kind, data.id)
    if (prior) current(prior.revision, data.revision)
    const entry = { id: prior?.id ?? id(), revision: (prior?.revision ?? 0) + 1, updatedAt: now() }
    if (kind === 'knowledge') {
      return store.put(p, kind, { ...entry, title: field(data.title, '知识标题', 160),
        content: field(data.content, '知识正文', 12000) })
    }
    const device = data.deviceId == null ? null : store.get(p, 'device', data.deviceId)
    check(!device?.revoked, '该设备已停用。', 409)
    const harnessId = data.harnessId ?? (device && prior?.deviceId === device.id ? prior.harnessId : undefined)
    const selected = selectHarness(device, { harnessId, mcp: data.mcp })
    const description = data.description === undefined ? prior?.description ?? '' : data.description
    check(typeof description === 'string', '请填写智能体简介或留空。')
    const pins = data.projectSkills === undefined ? prior?.projectSkills : data.projectSkills
    const projectSkills = resolveProjectSkills(db, p, pins).map(({ id, revision }) => ({ id, revision }))
    return store.put(p, kind, { ...entry, deviceId: device?.id ?? null, name: field(data.name, 'Bot 名称'),
      ...invocationPolicy(access, board, prior, data.access),
      description: field(description, '智能体简介', 500, true), projectSkills,
      ...(selected.id && { harnessId: selected.id }),
      instructions: field(data.instructions, 'Bot 指引', 4000), ...authorizedResources(device, data) })
  }

  return { register, authenticate, refresh, snapshot, manage, invalidatePairings }
}
