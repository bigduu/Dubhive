import { expect, setSystemTime, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-work-index-'))
  const app = createServer({ home, port: 0 })
  return {
    url: app.url,
    async [Symbol.asyncDispose]() {
      setSystemTime()
      await app.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

const credentials = name => ({ name, password: 'work-index-test' })
const planning = (user, item) => ({ creatorId: user.id, creatorName: user.name, createdAt: item.createdAt,
  parentId: null, parentTitle: null, childCount: 0, childAccepted: 0, version: item.version,
  goalId: null, goalTitle: null, priority: 'none', startDate: null, labels: [],
  subscribed: false, unread: true,
  dependencyCount: 0, workflowId: null, workflowName: null })
const ticket = (owner, project, title) => owner.project(project, 'tickets', {
  operationId: title, title, description: '内部说明', acceptance: '私有验收要求',
})

test('pins belong to the actor and only surface in currently readable scopes', async () => {
  await using server = workspace()
  const owner = connection(server), member = connection(server)
  await owner.request('setup', credentials('管理者'))
  const user = await owner.request('users', credentials('读者'))
  await member.request('login', credentials(user.name))
  const project = await owner.request('projects', { name:'网站' })
  const item = await ticket(owner, project, '私有计划')
  const grant = role => owner.project(project, 'grants', {subjectType:'user',subjectId:user.id,role})
  const pin = (data, status) => member.project(project, 'tickets/' + item.id + '/pin', data, status)
  await pin({pinned:true}, 404)
  await grant('viewer')
  await pin({pinned:true, actor:'other'}, 400)
  await pin({pinned:true})
  await pin({pinned:true})
  const reader = await member.board(project)
  expect(reader.workIndex[0]).toMatchObject({pinned:true, unread:true, subscribed:false, version:item.version})
  expect(reader.ticketActions[item.id].pinned).toBe(true)
  expect((await owner.board(project)).workIndex[0].pinned).toBeUndefined()
  await grant(null)
  expect((await member.board()).workIndex).toEqual([])
  await pin({pinned:false}, 404)
  await grant('viewer')
  await pin({pinned:false})
  expect((await member.board(project)).workIndex[0].pinned).toBeUndefined()
})

test('work and actions follow the union of current user and Team permissions without duplicate rows', async () => {
  await using server = workspace()
  const owner = connection(server)
  const member = connection(server)
  const admin = await owner.request('setup', credentials('项目管理员'))
  const user = await owner.request('users', credentials('开发者'))
  await member.request('login', credentials(user.name))
  const team = await owner.request('teams', { name: '开发组', memberIds: [user.id] })
  const shared = await owner.request('projects', { name: '共享' })
  const hidden = await owner.request('projects', { name: '未授权' })
  const item = await ticket(owner, shared, '实现列表')
  await ticket(owner, hidden, '保密内容')
  expect(await member.board()).toMatchObject({ projectActions: {}, workIndex: [] })

  const mine = await member.request('projects', { name: '个人项目' })
  const direct = role => owner.project(shared, 'grants', { subjectType: 'user', subjectId: user.id, role })
  await direct('reviewer')
  await owner.project(shared, 'grants', { subjectType: 'team', subjectId: team.id, role: 'dispatcher' })
  const board = await member.board(mine)
  expect(board.projectActions).toEqual({
    [mine.id]: { dispatch: true, manage: true }, [shared.id]: { dispatch: true, manage: false },
  })
  expect(board.workIndex).toEqual([{ projectId: shared.id, id: item.id, title: item.title, number: 1,
    ...planning(admin, item), columnId: 'backlog', columnName: '待办', needsTriage: true, botId: null,
    status: 'backlog', botName: null, updatedAt: item.updatedAt, runAt: null }])
  for (const text of ['保密内容', '内部说明', '私有验收要求']) expect(JSON.stringify(board)).not.toContain(text)

  await owner.request('teams', { ...team, memberIds: [] })
  const reviewer = await member.board(mine)
  expect(reviewer.projectActions[shared.id]).toEqual({ dispatch: false, manage: false })
  expect(reviewer.workIndex).toEqual([{ ...board.workIndex[0], needsTriage: false }])
  await direct(null)
  const revoked = await member.board(mine)
  expect(revoked.projectActions).toEqual({ [mine.id]: { dispatch: true, manage: true } })
  expect(revoked.workIndex).toEqual([])
  await member.board(shared, 404)
})

test('the latest change orders work across projects and exposes only the current bot and schedule', async () => {
  await using server = workspace()
  const owner = connection(server)
  const admin = await owner.request('setup', credentials('项目管理员'))
  const a = await owner.request('projects', { name: '桌面' })
  const b = await owner.request('projects', { name: '内核' })
  const { code } = await owner.project(a, 'pair', {})
  const { deviceId } = await connection(server).client('register', {
    code, name: '私有设备', workspace: '本地目录', harness: 'ACP',
  })
  const bot = await owner.project(a, 'bots', { deviceId, name: '测试员', instructions: '内部指引' })
  const start = Date.now()
  setSystemTime(start)
  const first = await ticket(owner, a, '界面测试')
  setSystemTime(start + 1000)
  const second = await ticket(owner, b, '内核测试')
  expect((await owner.board(b)).workIndex.map(row => row.id)).toEqual([second.id, first.id])
  setSystemTime(start + 2000)
  const runAt = new Date(start + 60000).toISOString()
  const job = await owner.project(a, 'tickets/' + first.id + '/dispatch', {
    operationId: 'schedule', version: first.version, botId: bot.id, botRevision: bot.revision, runAt,
  })
  const board = await owner.board(b)
  expect(board.workIndex.map(row => row.id)).toEqual([first.id, second.id])
  expect(board.workIndex[0]).toEqual({ projectId: a.id, id: first.id, title: first.title, number: 1,
    ...planning(admin, first), version: 2, columnId: 'queued', columnName: '待执行', needsTriage: false, botId: bot.id,
    status: 'scheduled', botName: bot.name, updatedAt: job.updatedAt, runAt })
  for (const text of ['内部指引', '私有设备', '本地目录']) expect(JSON.stringify(board)).not.toContain(text)
})

test('cross-project planning metadata follows edits, live column names and the original creator', async () => {
  await using server = workspace()
  const owner = connection(server), member = connection(server)
  const admin = await owner.request('setup', credentials('管理员'))
  const other = await owner.request('users', credentials('编辑'))
  await member.request('login', credentials(other.name))
  const p = await owner.request('projects', { name: '产品' })
  const q = await member.request('projects', { name: '其它' })
  await owner.project(p, 'grants', { subjectType: 'user', subjectId: other.id, role: 'dispatcher' })
  const goal = await owner.project(p, 'goals', { title: '发布正式版' })
  const dep = await ticket(owner, p, '确认里程碑')
  const t = await owner.project(p, 'tickets', { operationId: 'new', title: '打包', creatorId: other.id,
    goalId: goal.id, columnId: 'planning', dependencyIds: [dep.id], priority: 'urgent', labels: [' 发布 '] })
  const { boardColumns } = await owner.board(p)
  await owner.project(p, 'columns', { operationId: 'rename', revision: 0,
    columns: boardColumns.map(c => c.id === 'planning' ? { ...c, name: '准备中' } : c) })
  const dates = { startDate: '2028-01-01', dueDate: '2028-01-02' }
  await member.project(p, 'tickets/' + t.id + '/edit', { operationId: 'dates', version: 1, ...dates })
  const board = await member.board(q)
  expect(board.workIndex.find(row => row.id === t.id)).toMatchObject({ ...dates, priority: 'urgent', labels: ['发布'],
    creatorId: admin.id, creatorName: admin.name, createdAt: t.createdAt, dependencyCount: 1,
    goalId: goal.id, goalTitle: goal.title, columnId: 'planning', columnName: '准备中' })
})
