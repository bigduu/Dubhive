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
const ticket = (owner, project, title) => owner.project(project, 'tickets', {
  operationId: title, title, description: '内部说明', acceptance: '私有验收要求',
})

test('work and actions follow the union of current user and Team permissions without duplicate rows', async () => {
  await using server = workspace()
  const owner = connection(server)
  const member = connection(server)
  await owner.request('setup', credentials('项目管理员'))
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
    status: 'backlog', botName: null, updatedAt: item.updatedAt, runAt: null }])
  for (const text of ['保密内容', '内部说明', '私有验收要求']) expect(JSON.stringify(board)).not.toContain(text)

  await owner.request('teams', { ...team, memberIds: [] })
  const reviewer = await member.board(mine)
  expect(reviewer.projectActions[shared.id]).toEqual({ dispatch: false, manage: false })
  expect(reviewer.workIndex).toEqual(board.workIndex)
  await direct(null)
  const revoked = await member.board(mine)
  expect(revoked.projectActions).toEqual({ [mine.id]: { dispatch: true, manage: true } })
  expect(revoked.workIndex).toEqual([])
  await member.board(shared, 404)
})

test('the latest change orders work across projects and exposes only the current bot and schedule', async () => {
  await using server = workspace()
  const owner = connection(server)
  await owner.request('setup', credentials('项目管理员'))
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
    status: 'scheduled', botName: bot.name, updatedAt: job.updatedAt, runAt })
  for (const text of ['内部指引', '私有设备', '本地目录']) expect(JSON.stringify(board)).not.toContain(text)
})
