import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-portfolio-'))
  const server = createServer({ home, port: 0 })
  return {
    url: server.url,
    async [Symbol.asyncDispose]() {
      await server.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

const credentials = name => ({ name, password: 'portfolio-test-only' })

async function people(server) {
  const owner = connection(server)
  await owner.request('setup', credentials('管理人'))
  const user = await owner.request('users', credentials('成员'))
  const member = connection(server)
  await member.request('login', credentials(user.name))
  const grant = (project, role) => owner.project(project, 'grants', { subjectType: 'user', subjectId: user.id, role })
  return { owner, member, user, grant }
}

const register = (server, code) => connection(server).client('register', {
  code, name: '测试机', workspace: '桌面', harness: 'ACP',
})

async function queue(server, owner, project) {
  const { code } = await owner.project(project, 'pair', {})
  const { token, deviceId } = await register(server, code)
  const bot = await owner.project(project, 'bots', { deviceId, name: project.name + '助手', instructions: '返回检查结果' })
  const { client } = connection(server, token)
  const create = title => owner.project(project, 'tickets', { title, operationId: title, acceptance: '附检查清单' })
  const dispatch = (ticket, options = {}, status) => owner.project(project, 'tickets/' + ticket.id + '/dispatch', {
    operationId: ticket.id, version: ticket.version, botId: bot.id, botRevision: bot.revision, ...options,
  }, status)
  return { create, dispatch, client }
}

async function deliver(server, owner, project) {
  const { create, dispatch, client } = await queue(server, owner, project)
  const ticket = await create(project.name + '测试')
  const assignment = await dispatch(ticket)
  const run = { id: assignment.id, generation: assignment.generation, claimId: 'start', sessionId: 'local' }
  await client('start', run)
  await client('report', { ...run, status: 'running' })
  expect((await owner.board(project)).stats[project.id]).toEqual({ total: 1, running: 1, review: 0, accepted: 0 })
  await client('report', { ...run, status: 'completed', summary: project.name + '的交付正文' })
  return { projectId: project.id, id: ticket.id, title: ticket.title, number: ticket.number,
    botName: project.name + '助手', generation: 1, completedAt: expect.any(String) }
}

test('stats follow view access while the cross-project inbox follows current review access', async () => {
  await using server = workspace()
  const { owner, member, user, grant } = await people(server)
  const team = await owner.request('teams', { name: '验收组', memberIds: [user.id] })
  const a = await owner.request('projects', { name: '内核' })
  const b = await owner.request('projects', { name: '界面' })
  const c = await owner.request('projects', { name: '文档' })
  const hidden = await owner.request('projects', { name: '未公开' })
  await deliver(server, owner, hidden)
  expect(await member.board()).toMatchObject({ reviews: [], stats: {} })
  await grant(a, 'viewer')
  await owner.project(a, 'grants', { subjectType: 'team', subjectId: team.id, role: 'reviewer' })
  await grant(b, 'reviewer')
  await grant(c, 'dispatcher')
  const first = await deliver(server, owner, a)
  const second = await deliver(server, owner, b)
  await deliver(server, owner, c)
  const pending = { total: 1, running: 0, review: 1, accepted: 0 }
  const board = await member.board(c)
  expect(board.stats).toEqual({ [a.id]: pending, [b.id]: pending, [c.id]: pending })
  expect(board.reviews).toEqual([first, second])
  expect(JSON.stringify(board)).not.toContain('未公开')
  expect(JSON.stringify(board)).not.toContain('内核的交付正文')
  expect((await owner.board(c)).reviews).toHaveLength(4)

  await owner.request('teams', { ...team, memberIds: [] })
  const left = await member.board(c)
  expect(left.reviews).toEqual([second])
  expect(left.stats).toEqual(board.stats)
  expect(left.workIndex.find(row => row.id === first.id)?.title).toBe(first.title)
  expect(JSON.stringify(left)).not.toContain('内核的交付正文')
  await member.project(a, 'tickets/' + first.id + '/review', { operationId: 'accept', decision: 'accept' }, 403)
  await grant(a, null)
  await member.board(a, 404)
  const [ticket] = (await member.board(b)).tickets
  await member.project(b, 'tickets/' + ticket.id + '/review', {
    operationId: 'accept', version: ticket.version, decision: 'accept',
  })
  const finished = await member.board(c)
  expect(finished.reviews).toEqual([])
  expect(finished.stats).toEqual({ [b.id]: { ...pending, review: 0, accepted: 1 }, [c.id]: pending })
  expect(JSON.stringify(finished)).not.toContain(a.id)
})

test('only an explicitly selected current overview reaches the device, frozen at dispatch', async () => {
  await using server = workspace()
  const owner = connection(server)
  await owner.request('setup', credentials('项目管理员'))
  const project = await owner.request('projects', { name: '发布', overview: '初版范围' })
  await owner.request('projects', { name: '其他', overview: '无关范围' })
  const { create, dispatch, client } = await queue(server, owner, project)
  const initial = (await owner.board(project)).profiles[project.id]
  const edit = (revision, overview) => owner.project(project, 'profile', { ...initial, name: project.name, revision, overview })
  const skipped = await dispatch(await create('普通派工'))
  expect(skipped.overviewRevision).toBeNull()
  const { job } = await client('poll')
  expect(job.id).toBe(skipped.id)
  expect(job.prompt).not.toContain('初版范围')
  const [queued] = (await owner.board(project)).tickets
  await owner.project(project, 'tickets/' + queued.id + '/cancel', { operationId: 'cancel', version: queued.version })

  const ticket = await create('指定概述')
  const selected = await edit(initial.revision, '确认范围')
  await dispatch(ticket, { overviewRevision: initial.revision }, 409)
  expect((await client('poll')).job).toBeNull()
  const assignment = await dispatch(ticket, { overviewRevision: selected.revision })
  expect(assignment.overviewRevision).toBe(selected.revision)
  await edit(selected.revision, '后续修改')
  const frozen = (await client('poll')).job
  expect(frozen.id).toBe(assignment.id)
  expect(frozen.prompt).toContain('确认范围')
  for (const text of ['初版范围', '后续修改', '无关范围']) expect(frozen.prompt).not.toContain(text)
  expect(JSON.stringify(await owner.board(project))).not.toContain('确认范围')
})

test('owners can correlate identical devices with pairings but board responses never contain setup codes', async () => {
  await using server = workspace()
  const { owner, member, grant } = await people(server)
  const project = await owner.request('projects', { name: '桌面端' })
  const other = await member.request('projects', { name: '自己的项目' })
  await grant(project, 'owner')
  const first = await owner.project(project, 'pair', {})
  const second = await member.project(project, 'pair', {})
  expect(first.pairingId).toEqual(expect.any(String))
  expect(second.pairingId).toEqual(expect.any(String))
  expect(first.pairingId).not.toBe(second.pairingId)
  const read = async actor => {
    const board = await actor.board(project)
    for (const { code } of [first, second]) expect(JSON.stringify(board)).not.toContain(code)
    return board
  }
  expect((await read(owner)).devices).toEqual([])
  const two = await register(server, second.code)
  const one = await register(server, first.code)
  const devices = (await read(member)).devices
  expect(devices.find(d => d.id === one.deviceId).pairingId).toBe(first.pairingId)
  expect(devices.find(d => d.id === two.deviceId).pairingId).toBe(second.pairingId)
  await grant(project, 'viewer')
  expect((await member.board(other)).permissions).toContain('manage')
  await member.project(project, 'pair', {}, 403)
  const limited = await read(member)
  expect(limited.devices).toHaveLength(2)
  for (const device of limited.devices) expect(device).not.toHaveProperty('pairingId')
  for (const pair of [first, second]) expect(JSON.stringify(limited)).not.toContain(pair.pairingId)
  const own = (await read(owner)).devices
  expect(own.find(d=>d.id===two.deviceId).canEdit).toBe(false)
  expect(devices.find(d=>d.id===one.deviceId).canEdit).toBe(false)
  const registration = ({canEdit,...record})=>record
  expect(own.map(registration)).toEqual(devices.map(registration))
})
