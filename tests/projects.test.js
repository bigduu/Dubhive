import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const credentials = name => ({ name, password: 'local-project-tests' })

function workspace(seed) {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-projects-'))
  if (seed) {
    const db = new Database(join(home, 'space.sqlite'))
    try { seed(db) } finally { db.close() }
  }
  const start = () => createServer({ home, port: 0 })
  let app = start()
  return {
    get url() { return app.url },
    async restart() {
      await app.stop()
      app = start()
    },
    async [Symbol.asyncDispose]() {
      await app.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

const fields = {
  name: '桌面发布', overview: '交付中文输入支持', status: 'in_progress', priority: 'high',
  startDate: '2028-02-29', targetDate: '2028-03-12',
}

test('project lists expose scoped profiles and only the selected overview', async () => {
  await using server = workspace()
  const owner = connection(server)
  const admin = await owner.request('setup', credentials('组织者'))
  const person = await owner.request('users', credentials('开发者'))
  await owner.request('users', credentials('其他项目成员'))
  const member = connection(server)
  await member.request('login', credentials(person.name))
  const a = await owner.request('projects', fields)
  const b = await owner.request('projects', { name: '内核', overview: '另一份设计' })
  const hidden = await owner.request('projects', { name: '未开放', overview: '未开放资料' })
  expect(a).toEqual({ id: expect.any(String), name: fields.name })
  expect(await member.board()).toMatchObject({ profiles: {}, overview: '', leadCandidates: [] })
  for (const project of [a, b]) {
    await owner.project(project, 'grants', { subjectType: 'user', subjectId: person.id, role: 'viewer' })
  }
  const board = await member.board(a)
  expect(board.projects).toEqual([a, b])
  expect(Object.keys(board.profiles).sort()).toEqual([a.id, b.id].sort())
  const profile = board.profiles[a.id]
  expect(profile).toEqual({ revision: 1, status: 'in_progress', priority: 'high', leadId: admin.id,
    leadName: admin.name, startDate: fields.startDate, targetDate: fields.targetDate,
    createdAt: profile.updatedAt, updatedAt: expect.any(String) })
  expect(new Date(profile.updatedAt).toISOString()).toBe(profile.updatedAt)
  expect(board.profiles[b.id]).toMatchObject({ status: 'planned', priority: 'none', startDate: null, targetDate: null })
  expect(board.overview).toBe(fields.overview)
  expect(board.leadCandidates).toEqual([])
  expect(JSON.stringify(board)).not.toContain('另一份设计')
  expect(JSON.stringify(board)).not.toContain('未开放')
  expect((await member.board(b)).overview).toBe('另一份设计')
  const candidates = (await owner.board(a)).leadCandidates
  expect(candidates).toEqual([{ id: admin.id, name: admin.name }, { id: person.id, name: person.name }])
  await member.project(a, 'profile', { ...fields, revision: 1, leadId: person.id }, 403)
  await member.project(hidden, 'profile', { ...fields, revision: 1, leadId: person.id }, 404)
})

test('profile writes validate the whole document and share a revision with rename', async () => {
  await using server = workspace()
  const owner = connection(server)
  await owner.request('setup', credentials('负责人'))
  const other = await owner.request('users', credentials('局外人'))
  await owner.request('projects', { ...fields, startDate: '2027-02-29' }, 400)
  expect((await owner.board()).projects).toEqual([])
  const project = await owner.request('projects', { name: '原名' })
  const initial = await owner.board(project)
  const edit = { ...fields, revision: 1, leadId: null }
  for (const invalid of [
    { status: 'active' }, { priority: 'top' }, { leadId: other.id }, { startDate: '2027-02-29' },
    { startDate: '2028-03-13' }, { targetDate: '2028-03-01T00:00:00Z' }, { targetDate: undefined },
    { overview: '字'.repeat(4001) }, { overview: undefined }, { revision: '1' },
  ]) {
    await owner.project(project, 'profile', { ...edit, ...invalid }, 400)
  }
  expect(await owner.board(project)).toEqual(initial)
  const result = await owner.project(project, 'profile', edit)
  expect(result).toEqual({ id: project.id, name: fields.name, revision: 2 })
  await owner.project(project, 'profile', { ...edit, name: '旧页面' }, 409)
  const renamed = await owner.project(project, 'rename', { name: '发布改版' })
  expect(renamed).toEqual({ id: project.id, name: '发布改版' })
  await owner.project(project, 'profile', { ...edit, revision: 2 }, 409)
  const current = await owner.board(project)
  expect(current.projects).toEqual([renamed])
  expect(current.profiles[project.id]).toMatchObject({ revision: 3, leadId: null, leadName: null })
  expect(current.profiles[project.id].createdAt).toBe(initial.profiles[project.id].createdAt)
  expect(current.overview).toBe(fields.overview)
})

test('project card edits change one authorized field and share the full profile revision', async () => {
  await using server = workspace()
  const spaceAdmin = connection(server)
  const admin = await spaceAdmin.request('setup', credentials('空间管理员'))
  const member = await spaceAdmin.request('users', credentials('项目管理员'))
  const owner = connection(server)
  await owner.request('login', credentials(member.name))
  const project = await owner.request('projects', fields)
  const edit = (revision, field, value, status) =>
    owner.project(project, 'profile-field', { revision, field, value }, status)
  const change = { revision: 1, field: 'priority', value: 'urgent' }
  await spaceAdmin.project(project, 'profile-field', change, 404)
  await edit(1, 'leadId', admin.id, 400)
  await owner.project(project, 'grants', { subjectType: 'user', subjectId: admin.id, role: 'viewer' })
  await spaceAdmin.project(project, 'profile-field', change, 403)
  const before = await owner.board(project)
  for (const data of [
    { field: 'name' }, { field: 'overview' }, { field: 'startDate', value: null }, { field: 'leadName' },
    { overview: '额外字段' }, { value: undefined }, { value: 'top' }, { revision: '1' },
    { field: 'status', value: 'active' }, { field: 'targetDate', value: '2028-02-28' },
    { field: 'targetDate', value: '2028-02-30' },
  ]) await owner.project(project, 'profile-field', { ...change, ...data }, 400)
  expect(await owner.board(project)).toEqual(before)

  expect(await edit(1, 'leadId', admin.id)).toEqual({ id: project.id, revision: 2 })
  await edit(1, 'status', 'planned', 409)
  await owner.project(project, 'profile', { ...fields, name: '旧页面', revision: 1, leadId: null }, 409)
  await edit(2, 'status', 'completed')
  await edit(3, 'priority', 'urgent')
  await edit(4, 'targetDate', '2028-03-21')
  const board = await owner.board(project)
  expect(board.projects).toEqual([project])
  expect(board.overview).toBe(fields.overview)
  expect(board.profiles[project.id]).toMatchObject({ revision: 5, status: 'completed', priority: 'urgent',
    startDate: fields.startDate, targetDate: '2028-03-21', leadId: admin.id, leadName: admin.name })
  await edit(5, 'leadId', null)
  await edit(6, 'targetDate', null)
  expect((await owner.board(project)).profiles[project.id]).toMatchObject({
    revision: 7, leadId: null, leadName: null, targetDate: null,
  })
})

test('a project lead loses the assignment only when the final view grant disappears', async () => {
  await using server = workspace()
  const owner = connection(server)
  await owner.request('setup', credentials('负责人'))
  const person = await owner.request('users', credentials('执行人'))
  const team = await owner.request('teams', { name: '协作组', memberIds: [person.id] })
  const project = await owner.request('projects', fields)
  const direct = role => owner.project(project, 'grants', { subjectType: 'user', subjectId: person.id, role })
  await owner.project(project, 'grants', { subjectType: 'team', subjectId: team.id, role: 'viewer' })
  const update = revision => owner.project(project, 'profile', { ...fields, leadId: person.id, revision })
  const read = async () => (await owner.board(project)).profiles[project.id]
  await update(1)
  const lead = connection(server)
  await lead.request('login', credentials(person.name))
  expect((await lead.board(project)).permissions).toEqual(['view'])
  await lead.project(project, 'profile', { ...fields, revision: 2, leadId: null }, 403)
  await direct('reviewer')
  expect((await owner.board(project)).leadCandidates).toHaveLength(2)
  await direct(null)
  expect(await read()).toMatchObject({ revision: 2, leadId: person.id, leadName: person.name })
  await owner.request('teams', { ...team, memberIds: [] })
  await owner.request('teams', team)
  expect(await read()).toMatchObject({ revision: 3, leadId: null, leadName: null })
  await update(3)
  await owner.project(project, 'grants', { subjectType: 'team', subjectId: team.id, role: null })
  expect(await read()).toMatchObject({ revision: 5, leadId: null, leadName: null })
})

test('a paused project label does not suspend a device queue', async () => {
  await using server = workspace()
  const owner = connection(server)
  await owner.request('setup', credentials('管理员'))
  const project = await owner.request('projects', { name: '桌面', status: 'paused' })
  const { code } = await owner.project(project, 'pair', {})
  const { deviceId, token } = await connection(server).client('register', {
    code, name: '原设备', workspace: '桌面工作区', harness: 'ACP',
  })
  const bot = await owner.project(project, 'bots', { name: '验收员', instructions: '核对清单', deviceId })
  const ticket = await owner.project(project, 'tickets', {
    operationId: 'create', title: '检查项目设置', acceptance: '返回检查清单',
  })
  const assignment = await owner.project(project, 'tickets/' + ticket.id + '/dispatch', {
    operationId: 'send', version: ticket.version, botId: bot.id, botRevision: bot.revision,
  })
  expect((await connection(server, token).client('poll')).job.id).toBe(assignment.id)
  expect((await owner.board(project)).profiles[project.id]).toMatchObject({ status: 'paused', revision: 1 })
})

test('legacy SQLite projects acquire one editable profile that survives restart', async () => {
  const login = credentials('旧账户')
  await using server = workspace(db => {
    db.exec(`
      CREATE TABLE access_users(id TEXT PRIMARY KEY, name TEXT UNIQUE, passwordHash TEXT, admin INTEGER);
      CREATE TABLE access_projects(id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE access_grants(projectId TEXT, subjectType TEXT, subjectId TEXT, role TEXT,
        PRIMARY KEY(projectId,subjectType,subjectId));
      INSERT INTO access_projects VALUES('legacy','旧项目');
      INSERT INTO access_grants VALUES('legacy','user','person','owner');
    `)
    db.run("INSERT INTO access_users VALUES('person',?,?,1)", login.name, Bun.password.hashSync(login.password))
  })
  const owner = connection(server)
  await owner.request('login', login)
  const board = await owner.board()
  expect(board.profiles.legacy).toMatchObject({ revision: 1, status: 'planned', leadId: 'person' })
  expect(board.profiles.legacy.createdAt).toBe(board.profiles.legacy.updatedAt)
  expect(board.overview).toBe('')
  await owner.project(board.projects[0], 'profile', { ...fields, revision: 1, leadId: null, status: 'paused' })
  const edited = await owner.board()
  await server.restart()
  expect(await owner.board()).toEqual(edited)
})

test('existing profiles gain a stable creation time from the first grant without changing their revision', async () => {
  const login = credentials('原负责人')
  await using server = workspace(db => {
    db.exec(`
      CREATE TABLE access_users(id TEXT PRIMARY KEY, name TEXT UNIQUE, passwordHash TEXT, admin INTEGER);
      CREATE TABLE access_projects(id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE access_grants(projectId TEXT, subjectType TEXT, subjectId TEXT, role TEXT,
        PRIMARY KEY(projectId,subjectType,subjectId));
      CREATE TABLE project_profiles(projectId TEXT PRIMARY KEY,overview TEXT,status TEXT,priority TEXT,
        startDate TEXT,targetDate TEXT,leadId TEXT,revision INTEGER,updatedAt TEXT);
      CREATE TABLE access_changes(seq INTEGER PRIMARY KEY,at TEXT,actorId TEXT,action TEXT,targetId TEXT,details TEXT);
      INSERT INTO access_projects VALUES('legacy','旧项目');
      INSERT INTO access_grants VALUES('legacy','user','person','owner');
      INSERT INTO project_profiles VALUES('legacy','介绍','paused','high',NULL,NULL,NULL,3,'2026-07-30T00:00:00.000Z');
      INSERT INTO access_changes VALUES(1,'2026-07-01T00:00:00.000Z','person','project.grant','legacy','{}');
      INSERT INTO access_changes VALUES(2,'2026-07-11T00:00:00.000Z','person','project.grant','legacy','{}');
    `)
    db.run("INSERT INTO access_users VALUES('person',?,?,1)", login.name, Bun.password.hashSync(login.password))
  })
  const owner = connection(server)
  await owner.request('login', login)
  const board = await owner.board()
  expect(board.profiles.legacy).toMatchObject({ revision: 3, leadId: null,
    createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-30T00:00:00.000Z' })
  await server.restart()
  expect(await owner.board()).toEqual(board)
})
