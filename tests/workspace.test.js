import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash, randomBytes, randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const inventory = { defaultHarnessId:'codex', harnesses:[{ id:'codex', name:'Codex', status:'ready', supportsMcp:true }] }
const native = { sharedProjects:true, nativeSessions:true, sessions:true }
const skills = [{ id:'style', version:'2' }]
const mcp = [{ id:'docs', tools:['read'] }]
const registration = { name:'工作站', workspace:'工作站专用目录', harness:'Codex', ...inventory,
  skills:[{ ...skills[0], name:'排版' }], mcp:[{ ...mcp[0], name:'文档' }, { id:'plan', name:'内部计划', tools:['write'] }] }
const command = (user, path, body = {}, status) =>
  user.request('library/' + path, { operationId:uid(), ...body }, status)
const library = async user => (await user.request('board?library=1')).library
const grant = (user, {resourceId, revision}, project, status) =>
  command(user, 'grant', { resourceId, revision, targetId:project.id }, status)
const revoke = (user, grantId, status) => command(user, 'revoke', { grantId }, status)
const post = (user, project, path, body, status) =>
  user.project(project, path, { operationId:uid(), ...body }, status)

async function setup(seed) {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-workspace-'))
  let server
  async function close() {
    try { await server?.stop() }
    finally { rmSync(home, { recursive:true, force:true }) }
  }
  async function restart() {
    await server?.stop()
    server = createServer({ port:0, home })
  }
  try {
    const credentials = { name:'主管', password:uid() }
    const old = seed?.(join(home,'space.sqlite'), credentials)
    await restart()
    const site = { get url() { return server.url } }
    const owner = connection(site)
    await owner.request(seed ? 'login' : 'setup', credentials)
    return { site, owner, restart, old, [Symbol.asyncDispose]:close }
  } catch (error) {
    await close()
    throw error
  }
}

async function pair(site, user) {
  const { code } = await command(user, 'pair')
  const input = { code, ...registration }
  const { deviceId, token } = await connection(site).client('register', input)
  await connection(site).client('register', input, 403)
  const { client } = connection(site, token)
  const poll = (data = {}, status) => client('poll', { ...inventory, ...native, supportsRefresh:true, ...data }, status)
  expect((await poll()).job).toBeNull()
  return { deviceId, client, poll }
}

async function editor(user, deviceId, access) {
  const skill = await command(user, 'skills', { name:'品牌用语', text:'使用第二人称' })
  const projectSkills = [{ id:skill.id, revision:skill.revision }]
  const bot = await command(user, 'bots', { name:'跨项目编辑', instructions:'校对成稿', access,
    deviceId, harnessId:'codex', skills, mcp, projectSkills })
  return { skill, bot, item:(await library(user)).items.find(row => row.id === bot.id) }
}

test('before the first project, create and refresh workspace resources without granting implicit access', async () => {
  await using f = await setup()
  const { site, owner } = f
  const initial = await owner.request('board?library=1')
  expect(initial.projects).toEqual([])
  expect(initial.library).toMatchObject({ canCreate:true, managers:[], items:[] })
  const { code } = await command(owner, 'pair')
  await connection(site).client('register', { code, ...registration, git:{} }, 409)
  const { deviceId, poll } = await pair(site, owner)
  await command(owner, 'devices/' + deviceId + '/refresh')
  const { refreshId } = await poll()
  expect(refreshId).toBeTruthy()
  expect((await poll({ refreshed:refreshId })).refreshId).toBeUndefined()
  const { skill, bot } = await editor(owner, deviceId)
  const { items, devices, bots, projectSkills } = await library(owner)
  expect(items.map(i => i.kind).sort()).toEqual(['bot','localSkill','mcp','mcp','runtime','skill'])
  expect(new Set(items.map(i => i.resourceId)).size).toBe(items.length)
  for (const row of items) {
    expect(row.resourceId).toMatch(/^[0-9a-f-]{36}$/)
    expect(row).toMatchObject({ projectId:null, grants:[], canShare:true })
    if (row.kind !== 'skill') expect(row.deviceId).toBe(deviceId)
    if (['bot','skill'].includes(row.kind)) expect(row.canEdit).toBe(true)
  }
  expect(devices[0]).toMatchObject({ id:deviceId, ...inventory })
  expect(bots[0]).toMatchObject({ id:bot.id, mcp, skills, projectSkills:[{ id:skill.id, revision:1 }] })
  expect(projectSkills[0]).toMatchObject({ id:skill.id, text:skill.text })
  const project = await owner.request('projects', { name:'产品文档' })
  expect(await owner.board(project)).toMatchObject({ devices:[], bots:[], projectSkills:[] })
  expect((await library(owner)).managers).toEqual([project.id])
})

test('same-name MCP and local Skills require their own granted runtime, and project documents pin one version', async () => {
  await using f = await setup()
  const { site, owner } = f
  const { deviceId } = await pair(site, owner)
  const skill = await command(owner, 'skills', { name:'品牌用语', text:'使用第二人称' })
  const project = await owner.request('projects', { name:'产品文档' })
  const resources = Object.fromEntries((await library(owner)).items.map(row => [row.id, row]))
  const second = await pair(site, owner)
  const refreshed = await library(owner)
  for (const key of ['docs', 'style']) await grant(owner, resources[key], project, 409)
  const runtime = await grant(owner, resources[deviceId], project)
  expect((await owner.board(project)).devices[0]).toMatchObject({ id:runtime.bindingId, skills:[], mcp:[] })
  for (const key of ['docs', 'style']) {
    const duplicate = refreshed.items.find(i => i.deviceId === second.deviceId && i.id === key)
    expect(duplicate.resourceId).not.toBe(resources[key].resourceId)
    await grant(owner, duplicate, project, 409)
    const shared = await grant(owner, resources[key], project)
    expect(shared.bindingId).toBe(runtime.bindingId)
  }
  await grant(owner, resources[skill.id], project)
  await command(owner, 'skills', { id:skill.id, revision:1, name:skill.name, text:'更新的版本' })
  const board = await owner.board(project)
  expect(board.projectSkills[0].text).toBe(skill.text)
  expect(board.devices[0].mcp.map(s => s.id)).toEqual(['docs'])
  expect(board.devices[0].skills.map(s => s.id)).toEqual(['style'])
  expect(board.bots).toEqual([])
  expect(JSON.stringify(board)).not.toContain(registration.workspace)
})

test('one workspace agent serves two projects with distinct native threads, pinned tools and independent revocation', async () => {
  await using f = await setup()
  const { site, owner, restart } = f
  const { deviceId, client, poll } = await pair(site, owner)
  const { item } = await editor(owner, deviceId)
  const a = await owner.request('projects', { name:'产品文档' })
  const b = await owner.request('projects', { name:'客户支持' })
  await grant(owner, { ...item, revision:item.revision + 1 }, a, 409)
  const input = { operationId:uid(), resourceId:item.resourceId, revision:item.revision, targetId:a.id }
  const left = await command(owner, 'grant', input)
  expect(await command(owner, 'grant', input)).toEqual(left)
  await grant(owner, item, a, 409)
  const right = await grant(owner, item, b)
  expect(left.id).not.toBe(right.id)
  expect(left.bindingId).not.toBe(right.bindingId)
  expect(left.projectSkills[0].id).not.toBe(right.projectSkills[0].id)
  const ref = g => ({ botId:g.id, botRevision:item.revision })
  const send = (p, g, message, extra) => post(owner, p, 'chats/send', { ...ref(g), message, ...extra })
  const key = job => ({ id:job.id, generation:job.generation, bindingId:job.bindingId, claimId:uid() })
  async function finish(job, sessionId, summary, wrongSession) {
    const claim = key(job)
    await client('start', { ...native, ...claim })
    const binding = { ...claim, sessionId, status:'running', resumable:true, sessionMode:job.thread.previousId ? 'loaded' : 'new' }
    if (wrongSession) await client('report', { ...binding, sessionId:wrongSession }, 409)
    await client('report', binding)
    await client('report', { ...claim, sessionId, status:'completed', summary })
  }
  const one = await send(a, left, '为产品文档写授权步骤')
  const first = (await poll()).job
  expect(first).toMatchObject({ projectId:a.id, bindingId:left.bindingId, skills, mcp, nativeSessions:true })
  expect(first.prompt).toContain('使用第二人称')
  expect(first.prompt).toContain('为产品文档写授权步骤')
  await client('start', { ...native, ...key(first), bindingId:undefined }, 403)
  await client('start', { ...native, ...key(first), bindingId:right.bindingId }, 404)
  const sidA = uid(), sidB = uid()
  await finish(first, sidA, '产品文档初稿')
  await post(owner, b, 'chats/' + one.id + '/read', {}, 404)
  await send(b, right, '为客户写回复')
  const second = (await poll()).job
  expect(second).toMatchObject({ projectId:b.id, bindingId:right.bindingId, thread:{ previousId:null } })
  expect(second.thread.id).not.toBe(first.thread.id)
  expect(second.prompt).not.toContain('产品文档')
  await finish(second, sidB, '客服提示')
  await restart()
  const [chat] = (await owner.board(a)).chats
  await send(a, left, '补上第二步', { chatId:one.id, revision:chat.revision })
  const next = (await poll()).job
  expect(next.thread).toMatchObject({ id:first.id, previousId:first.id })
  expect(next.prompt).toBe('补上第二步')
  await finish(next, sidA, '补充完毕', sidB)
  const { turns } = await post(owner, a, 'chats/' + one.id + '/read')
  expect(turns.map(turn => turn.sessionMode)).toEqual(['new','loaded'])
  expect(JSON.stringify(turns)).not.toContain(sidA)
  await revoke(owner, left.id)
  expect((await owner.board(a)).chats[0].canSend).toBe(false)
  expect((await owner.board(a)).bots).toEqual([])
  await post(owner, b, 'tickets', { title:'验证仍可派工', acceptance:'核对', dispatch:ref(right) })
  expect((await poll()).job.projectId).toBe(b.id)
  await command(owner, 'devices/' + deviceId + '/revoke')
  await poll({}, 403)
  const after = await owner.board(b)
  expect(after.bots.some(bot => bot.canInvoke)).toBe(false)
  expect(after.tickets[0].status).toBe('backlog')
})

test('being a project manager does not confer ownership of a member’s private workspace resources', async () => {
  await using f = await setup()
  const { site, owner } = f
  const credentials = { name:'编辑', password:uid() }
  const person = await owner.request('users', credentials)
  const member = connection(site)
  await member.request('login', credentials)
  const { deviceId } = await pair(site, member)
  const { item, bot, skill } = await editor(member, deviceId, { mode:'private' })
  const project = await owner.request('projects', { name:'工作组' })
  const role = role => post(owner, project, 'grants', { subjectType:'user', subjectId:person.id, role })
  await role('dispatcher')
  await grant(member, item, project, 403)
  const directory = await library(owner)
  expect(directory.items).toEqual([])
  await grant(owner, item, project, 404)
  await command(owner, 'devices/' + deviceId + '/revoke', {}, 404)
  await command(owner, 'skills', { id:skill.id, revision:1, name:'更新', text:'另一版本' }, 404)
  await command(owner, 'bots', { deviceId, name:'第二位编辑', instructions:'校对' }, 404)
  await role('owner')
  const authorized = await grant(member, item, project)
  const board = await owner.board(project)
  expect(board.bots[0]).toMatchObject({ canInvoke:false, instructions:'', mcp:[], projectSkills:[] })
  expect((await member.board(project)).bots[0].canInvoke).toBe(true)
  await post(owner, project, 'chats/send', { botId:authorized.id, botRevision:1, message:'未获授权' }, 403)
  const peer = await library(owner)
  expect(peer.items.find(i => i.id === authorized.id)).toMatchObject({ canEdit:false, canShare:false })
  for (const hidden of [registration.workspace, bot.instructions, skill.text, deviceId, item.resourceId])
    expect(JSON.stringify(peer)).not.toContain(hidden)
  const other = connection(site)
  await revoke(other, authorized.id, 401)
  const third = { name:'旁观者', password:uid() }
  await owner.request('users', third)
  await other.request('login', third)
  await revoke(other, authorized.id, 403)
  const { code } = await command(member, 'pair')
  await owner.request('users/' + person.id + '/disable', {})
  await connection(site).client('register', { code, ...registration }, 403)
  expect((await owner.board(project)).bots).toEqual([])
})

test('workspace membership allowlists intersect with current dispatch rights in each project', async () => {
  await using f = await setup()
  const { site, owner } = f
  const { deviceId, poll } = await pair(site, owner)
  async function account(name) {
    const credentials = { name, password:uid() }
    const person = await owner.request('users', credentials)
    const user = connection(site)
    await user.request('login', credentials)
    return { ...user, id:person.id }
  }
  const allowed = await account('获准编辑')
  const manager = await account('项目管理员')
  const { item, bot, skill } = await editor(owner, deviceId, { mode:'members', memberIds:[allowed.id] })
  const a = await owner.request('projects', { name:'发布' })
  const b = await owner.request('projects', { name:'审核' })
  const role = (p, user, role) => post(owner, p, 'grants', { subjectType:'user', subjectId:user.id, role })
  await role(a, allowed, 'dispatcher')
  await role(a, manager, 'owner')
  await role(b, allowed, 'viewer')
  const left = await grant(owner, item, a)
  const right = await grant(owner, item, b)
  const send = (user, project, g, status) => post(user, project, 'chats/send',
    { botId:g.id, botRevision:1, message:'文案校对' }, status)
  for (const [user, p, g] of [[manager, a, left], [allowed, b, right]]) {
    await send(user, p, g, 403)
    const board = await user.board(p)
    expect(board.bots[0]).toMatchObject({ canInvoke:false, instructions:'', skills:[], mcp:[] })
    expect(board.projectSkills).toEqual([])
    expect(board.devices[0]).toMatchObject({ skills:[], mcp:[] })
    expect(JSON.stringify(board)).not.toContain(skill.text)
  }
  await send(allowed, a, left)
  expect((await poll()).job.projectId).toBe(a.id)
  await role(a, allowed, 'viewer')
  await role(a, allowed, 'dispatcher')
  expect((await poll()).job).toBeNull()
  await role(b, allowed, 'dispatcher')
  await send(allowed, b, right)
  expect((await poll()).job.projectId).toBe(b.id)
  await command(owner, 'bots', { ...bot, access:{mode:'private'} })
  expect((await poll()).job).toBeNull()
  for (const p of [a, b]) expect((await allowed.board(p)).bots).toEqual([])
})

// Minimal on-disk schema from f1d4fd9. Seed the pre-workspace tables directly:
// starting the current server to create these rows would already run the migration.
function legacy(path, credentials) {
  const db = new Database(path, { create:true })
  try {
    db.exec(`
      CREATE TABLE access_users(id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        passwordHash TEXT NOT NULL, admin INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0,
        authRevision INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE access_projects(id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
      CREATE TABLE access_grants(projectId TEXT NOT NULL REFERENCES access_projects,
        subjectType TEXT NOT NULL, subjectId TEXT NOT NULL, role TEXT NOT NULL,
        PRIMARY KEY(projectId,subjectType,subjectId)) STRICT;
      CREATE TABLE entities(project TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY(project,kind,id), CHECK(json_extract(body,'$.id')=id)) STRICT;
      CREATE TABLE devices(fingerprint TEXT PRIMARY KEY, project TEXT NOT NULL, device TEXT NOT NULL UNIQUE, seen INTEGER) STRICT;
      CREATE TABLE project_skill_versions(project TEXT NOT NULL REFERENCES access_projects, id TEXT NOT NULL,
        revision INTEGER NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL,
        files TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(project,id,revision)) STRICT;
      CREATE TABLE resource_grants(id TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, actor TEXT NOT NULL,
        kind TEXT NOT NULL, resource TEXT NOT NULL, revision INTEGER NOT NULL, device TEXT NOT NULL,
        binding TEXT, refs TEXT NOT NULL, createdAt TEXT NOT NULL, revokedAt TEXT) STRICT;
    `)
    const actor = uid(), project = { id:uid() }, target = { id:uid() }
    const deviceId = uid(), skillId = uid(), botId = uid(), ticketId = uid(), assignmentId = uid()
    const at = new Date().toISOString(), token = randomBytes(32).toString('base64url')
    db.query('INSERT INTO access_users(id,name,passwordHash,admin) VALUES(?,?,?,1)')
      .run(actor, credentials.name, Bun.password.hashSync(credentials.password))
    for (const p of [project,target]) {
      db.query('INSERT INTO access_projects VALUES(?,?)').run(p.id, p === project ? '原项目' : '曾获授权')
      db.query("INSERT INTO access_grants VALUES(?,'user',?,'owner')").run(p.id, actor)
    }
    const put = (p, kind, body) => db.query('INSERT INTO entities VALUES(?,?,?,?)').run(p.id, kind, body.id, JSON.stringify(body))
    db.query('INSERT INTO devices VALUES(?,?,?,NULL)').run(createHash('sha256').update(token).digest('hex'), project.id, deviceId)
    const device = { ...registration, id:deviceId, createdAt:at, supportsMcp:true, sharedProjects:true, revoked:false }
    put(project, 'device', device)
    const version = db.query("INSERT INTO project_skill_versions VALUES(?,?,?,'用词','',?,?,'[]')")
    version.run(project.id, skillId, 1, '初版规范', at)
    version.run(project.id, skillId, 2, '新版规范', at)
    const bot = { id:botId, deviceId, ownerId:actor, name:'旧版编辑', instructions:'校对', updatedAt:at,
      revision:3, access:{ mode:'project', memberIds:[] }, harnessId:'codex', mcp, skills,
      projectSkills:[{ id:skillId, revision:1 }] }
    put(project, 'bot', bot)
    put(project, 'ticket', { id:ticketId, title:'已交付文档', status:'accepted', version:4, number:1,
      columnId:'accepted', assignmentId, dependencyIds:[], createdAt:at, updatedAt:at })
    put(project, 'assignment', { id:assignmentId, ticketId, botId, botRevision:3, deviceId, actor,
      status:'accepted', summary:'验收记录', generation:1, createdAt:at, completedAt:at })
    // An existing imported Skill must remain a projection, not a second editable document.
    const priorGrant = uid(), pin = { id:uid(), revision:1 }
    version.run(target.id, pin.id, 1, '初版规范', at)
    db.query("INSERT INTO resource_grants VALUES(?,?,?,?,'skill',?,1,'',NULL,?,?,NULL)")
      .run(priorGrant, project.id, target.id, actor, skillId, JSON.stringify([pin]), at)
    // Until this release, a standalone MCP grant could supply the only runtime binding.
    const binding = uid()
    put(target, 'device', { ...device, id:binding, workspace:'独立项目工作区', shared:true, skills:[], mcp:[device.mcp[0]] })
    db.query("INSERT INTO resource_grants VALUES(?,?,?,?,'mcp','docs',1,?,?,'[]',?,NULL)")
      .run(uid(), project.id, target.id, actor, deviceId, binding, at)
    return { project, target, token, deviceId, skillId, botId, ticketId, assignmentId, priorGrant, pin, binding }
  } finally { db.close() }
}

test('upgrade keeps old IDs, pins, assignments and device credentials; revoking the original project survives restart', async () => {
  await using f = await setup(legacy)
  const { site, owner, restart, old } = f
  const { project, target, token, deviceId, botId, skillId, ticketId, assignmentId, pin, priorGrant } = old
  const { client } = connection(site, token)
  expect(await client('identity')).toMatchObject({ projectId:project.id, deviceId })
  const board = await owner.board(project)
  expect(board.bots[0]).toMatchObject({ id:botId, revision:3, deviceId, projectSkills:[{ id:skillId, revision:1 }] })
  expect(board.devices[0].id).toBe(deviceId)
  expect(board.projectSkills[0].versions.map(v => v.text)).toEqual(['初版规范','新版规范'])
  expect((await owner.board(target)).projectSkills[0]).toMatchObject({ ...pin, text:'初版规范' })
  const before = await library(owner)
  expect(before.projectSkills.map(s => s.id)).toEqual([skillId])
  const runtime = before.items.find(i => i.id === deviceId)
  expect(runtime.grants.find(g => g.projectId === target.id).targetDeviceId).toBe(old.binding)
  const skill = before.items.find(i => i.id === skillId)
  expect(skill.grants.find(g => g.projectId === target.id).id).toBe(priorGrant)
  const item = before.items.find(i => i.id === botId)
  expect(item).toMatchObject({ projectId:null, revision:3 })
  await revoke(owner, item.grants.find(g => g.projectId === project.id).id)
  await revoke(owner, priorGrant)
  await revoke(owner, runtime.grants.find(g => g.projectId === project.id).id)
  await restart()
  const history = await owner.board(project)
  expect(history.bots).toEqual([])
  expect(history.tickets[0]).toMatchObject({ id:ticketId, assignmentId, status:'accepted' })
  expect(history.assignments[0]).toMatchObject({ id:assignmentId, ticketId, botId, deviceId, summary:'验收记录' })
  const remaining = await owner.board(target)
  expect(remaining.projectSkills).toEqual([])
  expect(remaining.devices[0]).toMatchObject({ id:old.binding, revoked:false, skills:[], mcp:[registration.mcp[0]] })
  const after = await library(owner)
  expect(after.items.find(i => i.id === deviceId).grants.map(g => g.projectId)).toEqual([target.id])
  const restored = after.items.filter(i => i.id === botId)
  expect(restored).toHaveLength(1)
  expect(restored[0]).toMatchObject({ resourceId:item.resourceId, revision:3, grants:[] })
  // Re-granting the original project must not revive the old unscoped device queue.
  const next = await grant(owner, restored[0], project)
  expect(next.bindingId).not.toBe(deviceId)
  expect(next.id).not.toBe(botId)
  await post(owner, project, 'chats/send', { botId:next.id, botRevision:3, message:'继续校对' })
  expect((await client('poll', native)).job).toBeNull()
  const { job } = await client('poll', { ...native, sameProjectBindings:true })
  expect(job).toMatchObject({ projectId:project.id, bindingId:next.bindingId })
  expect(job.prompt).toContain('初版规范')
  expect(job.prompt).not.toContain('新版规范')
})

test('a legacy runtime only authorizes its direct project, even after workspace edits',async()=>{
  await using f=await setup()
  const {site,owner}=f
  const a=await owner.request('projects',{name:'已配对'})
  const b=await owner.request('projects',{name:'其他项目'})
  const {code}=await post(owner,a,'pair',{})
  const {token,deviceId}=await connection(site).client('register',{...registration,code})
  const {client}=connection(site,token)
  const original=await post(owner,a,'bots',{name:'旧助手',deviceId,instructions:'初版'})
  const updated=await command(owner,'bots',{...original,instructions:'新版'})
  expect((await owner.board(a)).bots).toEqual([])
  const item=(await library(owner)).items.find(i=>i.id===updated.id)
  expect(item.allowedProjects).toEqual([a.id])
  await grant(owner,item,b,409)
  const handle=await grant(owner,item,a)
  await post(owner,a,'tickets',{title:'原协议继续可用',acceptance:'核实',
    dispatch:{botId:handle.id,botRevision:updated.revision}})
  const {job}=await client('poll',{})
  expect(job.projectId).toBe(a.id)
  expect(job.bindingId).toBeUndefined()
  expect(job.prompt).toContain('新版')
  await revoke(owner,handle.id)
  expect((await client('poll',{})).job).toBeNull()
  expect((await owner.board(a)).devices[0].revoked).toBe(false)
})
