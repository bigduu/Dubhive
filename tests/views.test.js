import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const credentials = name => ({ name, password: 'test-only-views' })
const definition = { query: { priorities: ['urgent', 'high'] }, display: { group: 'status', collapsed: false } }

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-views-'))
  const start = () => createServer({ home, port: 0, clientPort: 0 })
  let app = start()
  return {
    get url() { return app.url },
    get clientUrl() { return app.clientUrl },
    async restart() { await app.stop(); app = start() },
    async [Symbol.asyncDispose]() { await app.stop(); rmSync(home, { recursive: true, force: true }) },
  }
}

test('personal views work without projects and reject stale updates or deletes across sessions and restarts', async () => {
  await using server = workspace()
  const owner = connection(server), member = connection(server), tab = connection(server)
  const account = await owner.request('setup', credentials('空间管理员'))
  const user = await owner.request('users', credentials('成员'))
  const data = { scope: 'issues', name: '紧急事项', definition }
  await member.request('views', data, 401)
  await connection({ url: server.clientUrl }).request('views', data, 404)
  await member.request('login', credentials(user.name))
  await tab.request('login', credentials(user.name))
  const issues = await member.request('views', data)
  const projects = await member.request('views', { ...data, name: '项目', scope: 'projects', projectId: null })
  const path = 'views/' + issues.id
  const initial = await tab.board()
  expect(initial.projects).toEqual([])
  expect(initial.savedViews).toEqual([
    { ...data, ...issues, ownerId: user.id, revision: 1, projectId: null, visibility: 'private', canEdit: true },
    { ...data, ...projects, name: '项目', scope: 'projects', ownerId: user.id, revision: 1, projectId: null, visibility: 'private', canEdit: true },
  ])
  expect(initial.savedViews[0].ownerId).not.toBe(account.id)
  expect((await owner.board()).savedViews).toEqual([])
  await owner.request(path, { revision: 1, name: '改名' }, 404)
  await owner.request(path + '/delete', { revision: 1 }, 404)
  expect(await member.request(path, { revision: 1, name: '重要' })).toEqual({ id: issues.id, revision: 2 })
  await tab.request(path, { revision: initial.savedViews[0].revision, definition: {} }, 409)
  await server.restart()
  expect((await member.board()).savedViews[0]).toEqual({ ...initial.savedViews[0], name: '重要', revision: 2 })
  await tab.request(path + '/delete', { revision: 1 }, 409)
  expect(await tab.request(path + '/delete', { revision: 2 })).toEqual({ id: issues.id, revision: 3 })
  await member.request(path, { revision: 2, name: '旧页' }, 404)
  expect((await member.board()).savedViews).toEqual([initial.savedViews[1]])
})

test('shared board views are read-only to recipients and follow live project and team grants', async () => {
  await using server = workspace()
  const owner = connection(server), member = connection(server)
  const admin = await owner.request('setup', credentials('管理员'))
  const user = await owner.request('users', credentials('协作者'))
  await member.request('login', credentials(user.name))
  const project = await owner.request('projects', { name: '共享项目' })
  const personal = await member.request('projects', { name: '独立项目' })
  const data = { scope: 'board', projectId: project.id, name: '发布范围', visibility: 'shared', definition }
  const shared = await owner.request('views', data)
  const path = 'views/' + shared.id
  const visible = async () => (await member.board(personal)).savedViews
  expect(await visible()).toEqual([])
  await member.request('views', { ...data, visibility: 'private' }, 404)
  await member.request(path, { revision: 1, name: '无权访问' }, 404)
  const team = await owner.request('teams', { name: '项目组', memberIds: [user.id] })
  await owner.project(project, 'grants', { subjectType: 'team', subjectId: team.id, role: 'viewer' })
  expect(await visible()).toEqual([{ ...data, ...shared, ownerId: admin.id, canEdit: false }])
  await member.request(path, { revision: 1, name: '只读' }, 403)
  await member.request(path + '/delete', { revision: 1 }, 403)
  await member.request('views', data, 403)
  const own = await member.request('views', { ...data, name: '个人分类', visibility: 'private' })
  await member.request('views/' + own.id, { revision: 1, visibility: 'shared' }, 403)
  expect((await owner.board()).savedViews.map(v => v.id)).toEqual([shared.id])
  await owner.request(path, { revision: 1, visibility: 'private' })
  expect((await visible()).map(v => v.id)).toEqual([own.id])
  await owner.request(path, { revision: 2, visibility: 'shared', definition: { display: {} } })
  expect((await visible())[0]).toMatchObject({ revision: 3, definition: { display: {} }, canEdit: false })
  await owner.request('teams', { ...team, memberIds: [] })
  expect(await visible()).toEqual([])
  await member.request('views/' + own.id + '/delete', { revision: 1 }, 404)

  await owner.project(project, 'grants', { subjectType: 'user', subjectId: user.id, role: 'owner' })
  await member.request(path + '/delete', { revision: 3 }, 403)
  await member.project(project, 'grants', { subjectType: 'user', subjectId: admin.id, role: 'viewer' })
  expect((await visible()).map(v => v.id)).toEqual([own.id])
  expect((await owner.board()).savedViews[0]).toMatchObject({ id: shared.id, visibility: 'private', revision: 4 })
})

test('simultaneous view writers have exactly one winner at the same revision', async () => {
  await using server = workspace()
  const owner = connection(server)
  const login = credentials('管理员')
  await owner.request('setup', login)
  const view = await owner.request('views', { scope: 'projects', name: '初版', definition })
  const post = (path, data, headers = {}) => fetch(server.url + '/api/' + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data),
  })
  const cookie = (await post('login', login)).headers.get('set-cookie').split(';')[0]
  const names = ['时间线', '列表']
  const results = await Promise.all(names.map(name => post('views/' + view.id, { revision: 1, name }, { cookie })))
  expect(results.map(r => r.status).sort()).toEqual([200, 409])
  const winner = results.findIndex(r => r.status === 200)
  expect((await owner.board()).savedViews[0]).toMatchObject({ name: names[winner], revision: 2 })
})

test('view scopes and owners are immutable, cross-project filters stay private, definitions are bounded objects', async () => {
  await using server = workspace()
  const owner = connection(server)
  await owner.request('setup', credentials('管理员'))
  const project = await owner.request('projects', { name: '项目' })
  const data = { scope: 'projects', name: '使用中', definition }
  const deep = Array.from({ length: 1050 }).reduce(value => ({ value }), {})
  for (const change of [
    { scope: 'board' }, { scope: 'other' }, { projectId: project.id }, { ownerId: 'other' }, { name: '  ' },
    { name: '字'.repeat(81) }, { visibility: 'shared' }, { scope: 'issues', visibility: 'shared' },
    { visibility: 'other' }, { definition: null }, { definition: [] }, { definition: deep },
    { definition: { large: '字'.repeat(24000) } },
  ]) await owner.request('views', { ...data, ...change }, 400)
  const saved = await owner.request('views', data)
  const path = 'views/' + saved.id
  for (const change of [
    {}, { visibility: 'shared' }, { scope: 'board', projectId: project.id }, { ownerId: 'other' },
    { revision: '1', name: '另一个名字' }, { definition: [] },
  ]) await owner.request(path, { revision: 1, ...change }, 400)
  await owner.request(path + '/delete', { revision: 1, name: '新名称' }, 400)
  expect((await owner.board()).savedViews.map(v => v.id)).toEqual([saved.id])
})

test('cross-project shared views require a complete live audience and an owner of all selected projects',async()=>{
  await using server = workspace()
  const owner=connection(server), viewer=connection(server)
  const admin=await owner.request('setup',credentials('管理员'))
  const member=await owner.request('users',credentials('成员'))
  await viewer.request('login',credentials(member.name))
  const projects=await Promise.all(['甲','乙'].map(name=>owner.request('projects',{name})))
  const grant=(p,role)=>owner.project(p,'grants',{subjectType:'user',subjectId:member.id,role})
  const body={scope:'issues',name:'当周发布',definition,visibility:'shared',sharedProjects:projects.map(p=>p.id)}
  const saved=await owner.request('views',body)
  await grant(projects[0],'viewer')
  expect((await viewer.board()).savedViews).toEqual([])
  await grant(projects[1],'viewer')
  expect((await viewer.board()).savedViews[0]).toMatchObject({...saved,visibility:'shared',canEdit:false})
  await viewer.request('views',body,403)
  await viewer.request('views/'+saved.id,{name:'别人',revision:1},403)
  await server.restart()
  await grant(projects[1],null)
  expect((await viewer.board()).savedViews).toEqual([])
  await grant(projects[1],'owner')
  await viewer.project(projects[1],'grants',{subjectType:'user',subjectId:admin.id,role:'viewer'})
  expect((await viewer.board()).savedViews).toEqual([])
  expect((await owner.board()).savedViews[0]).toMatchObject({visibility:'private',revision:2})
})
