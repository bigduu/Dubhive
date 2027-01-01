import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const instances = []
afterEach(async () => {
  for (const { app, home } of instances.splice(0)) {
    await app.stop()
    rmSync(home, { recursive: true, force: true })
  }
})

const identity = name => ({ name, password: 'isolation-test-only' })
const ticket = { operationId: 'ticket', title: '完成测试', acceptance: '报告检查结果' }
const grant = (actor, project, team, role) => actor.project(project, 'grants',
  { subjectType: 'team', subjectId: team.id, role })

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-isolation-'))
  const app = createServer({ home, port: 0 })
  instances.push({ app, home })
  const owner = connection(app)
  const member = connection(app)
  await owner.request('setup', identity('项目负责人'))
  const user = await owner.request('users', identity('开发者'))
  await member.request('login', identity('开发者'))
  const team = await owner.request('teams', { name: '开发组', memberIds: [user.id] })
  const a = await owner.request('projects', { name: '桌面' })
  const b = await owner.request('projects', { name: '内核' })
  await grant(owner, a, team, 'dispatcher')
  await grant(owner, b, team, 'viewer')
  return { owner, member, user, team, a, b, app }
}

function registration(code, label) {
  return {
    code, name: '机器-' + label, harness: 'ACP', workspace: '目录-' + label,
    skills: [{ id: 'check', name: '核对', version: '1' }],
    supportsMcp: true, mcp: [{ id: 'docs', name: '资料', tools: ['read', 'search'] }],
  }
}

async function device({ owner, app }, project, label = project.name, options = {}) {
  const { code } = await owner.project(project, 'pair', {})
  const input = { ...registration(code, label), ...options }
  const cli = connection(app)
  const saved = await cli.client('register', input)
  expect(saved.projectId).toBe(project.id)
  await cli.client('register', input, 403)
  return { ...connection(app, saved.token), id: saved.deviceId }
}

const botFor = device => ({
  deviceId: device.id, name: '检查助手', instructions: '阅读指定资料并返回检查结果',
  skills: [{ id: 'check', version: '1' }], mcp: [{ id: 'docs', tools: ['read', 'search'] }],
})

async function prepare(f) {
  const { a, owner } = f
  const cli = await device(f, a)
  const bot = await owner.project(a, 'bots', botFor(cli))
  const note = await owner.project(a, 'knowledge', { title: '旧版', content: '本次核对内容' })
  const input = { operationId: 'dispatch', version: 1, botId: bot.id, botRevision: bot.revision,
    knowledgeIds: [note.id], knowledgeRevisions: { [note.id]: note.revision } }
  return { cli, bot, note, input }
}

test('the same Team has independent roles and receipts across projects and browser identities', async () => {
  const { owner, member, team, user, a, b } = await fixture()
  const hidden = await owner.request('projects', { name: '未公开计划' })
  const view = await member.board(a)
  expect(view.projects).toEqual([a, b])
  expect(view.permissions).toEqual(['view', 'dispatch'])
  expect((await member.board(b)).permissions).toEqual(['view'])
  await member.board(hidden, 404)
  await member.project(hidden, 'tickets', ticket, 404)
  await member.project(b, 'tickets', ticket, 403)
  for (const route of ['pair', 'knowledge', 'bots']) await member.project(a, route, {}, 403)
  const first = await member.project(a, 'tickets', ticket)
  expect(await member.project(a, 'tickets', ticket)).toEqual(first)
  await member.project(a, 'tickets', { ...ticket, title: '变更' }, 409)
  await grant(owner, b, team, 'dispatcher')
  const second = await member.project(b, 'tickets', ticket)
  const independent = await owner.project(a, 'tickets', ticket)
  expect(new Set([first.id, second.id, independent.id]).size).toBe(3)
  expect((await member.board(b)).tickets).toEqual([second])
  await owner.project(a, 'grants', { subjectType: 'user', subjectId: user.id, role: 'reviewer' })
  expect((await member.board(a)).permissions).toEqual(['view', 'dispatch', 'review'])
  await owner.request('teams', { ...team, memberIds: [] })
  expect((await member.board(a)).permissions).toEqual(['view', 'review'])
  await member.project(a, 'tickets', ticket, 403)
  await member.project(b, 'tickets', ticket, 404)
  await owner.request('users', identity('新成员'))
  await member.request('login', identity('新成员'))
  await member.board(a, 404)
  const switched = await member.board()
  expect(switched.user.name).toBe('新成员')
  for (const key of ['projects', 'teams', 'devices', 'knowledge', 'bots', 'tickets', 'assignments']) {
    expect(switched[key]).toEqual([])
  }
  await member.request('logout', {})
  expect(await member.board()).toEqual({ setup: false, user: null })
})

test('shared Skill history stays in one project, with owner-only append and stable agent pins', async () => {
  const f = await fixture()
  const { owner, member, team, a, b } = f
  const create = { name: '排版', description: '排版约定', text: '    Markdown 代码块\n', operationId: 'publish' }
  await member.project(a, 'skills', create, 403)
  const first = await owner.project(a, 'skills', create)
  const pin = { id: first.id, revision: 1 }
  expect(first).toEqual({ ...pin, name: create.name, description: create.description, text: create.text,
    versions: [{ revision: 1, name: create.name, description: create.description, text: create.text, createdAt: expect.any(String) }] })
  const update = { ...pin, name: '新版排版', description: '', text: '新版正文' }
  await owner.project(b, 'skills', update, 404)
  const second = await owner.project(a, 'skills', update)
  expect(second.versions).toEqual([...first.versions,
    { name: update.name, text: update.text, description: '', revision: 2, createdAt: expect.any(String) }])
  await owner.project(a, 'skills', update, 409)
  expect(await owner.project(a, 'skills', create)).toEqual(first)
  await owner.project(a, 'skills', { ...create, text: '不同内容' }, 409)
  await grant(owner, a, team, 'viewer')
  expect((await member.board(a)).projectSkills).toEqual([second])
  await member.project(a, 'skills', { ...update, revision: 2 }, 403)
  const hidden = await member.board(b)
  expect(hidden.projectSkills).toEqual([])
  expect(JSON.stringify(hidden)).not.toContain(create.description)

  const input = { name: '撰稿', instructions: '完成撰写', projectSkills: [pin] }
  await owner.project(b, 'bots', input, 404)
  await owner.project(a, 'bots', { ...input, projectSkills: [{ ...pin, revision: 3 }] }, 409)
  for (const projectSkills of [null, [null], [pin, { ...pin, revision: 2 }], [{ ...pin, text: '伪造' }],
    [{ id: pin.id }], [{ ...pin, revision: '1' }], [{ ...pin, revision: 0 }]]) {
    await owner.project(a, 'bots', { ...input, projectSkills }, 400)
  }
  const draft = await owner.project(a, 'bots', input)
  const legacy = await owner.project(a, 'bots', { ...draft, name: '文案', projectSkills: undefined })
  expect(legacy.projectSkills).toEqual([pin])
  expect((await owner.project(a, 'bots', { ...legacy, projectSkills: [] })).projectSkills).toEqual([])
  await grant(owner, a, team, null)
  await member.board(a, 404)
  expect(JSON.stringify(await member.board())).not.toContain(create.description)
})

test('project Skills only store bounded Markdown and reject file, command and history fields', async () => {
  const { owner, a } = await fixture()
  const draft = { name: '格式', description: '', text: '模板' }
  for (const patch of [{ name: ' ' }, { name: 'a'.repeat(121) }, { description: '字'.repeat(501) },
    { text: ' ' }, { text: null }, { text: '字'.repeat(12001) }, { text: 'a\0b' }, { command: '不执行' },
    { url: 'https://example.invalid/SKILL.md' }, { versions: [] }, { revision: 1 }]) {
    await owner.project(a, 'skills', { ...draft, ...patch }, 400)
  }
  expect((await owner.board(a)).projectSkills).toEqual([])
  const pins = []
  for (let i = 0; i < 3; i++) {
    const { id, revision } = await owner.project(a, 'skills', { ...draft, name: '格式' + i, text: '字'.repeat(12000) })
    pins.push({ id, revision })
  }
  await owner.project(a, 'bots', { name: '助手', instructions: '核对', projectSkills: pins }, 400)
})

test('a standalone dispatch keeps the selected project revision without changing legacy client resources', async () => {
  const f = await fixture()
  const { owner, member, a, b } = f
  const cli = await device(f, a)
  const original = await owner.project(a, 'skills', { name: '格式校验', description: '内部说明', text: '校对引号。' })
  const pin = { id: original.id, revision: original.revision }
  const bot = await owner.project(a, 'bots', { ...botFor(cli), projectSkills: [pin] })
  const created = await member.project(a, 'tickets', ticket)
  const assignment = await member.project(a, 'tickets/' + created.id + '/dispatch', {
    version: 1, operationId: 'dispatch', botId: bot.id, botRevision: bot.revision,
  })
  expect(assignment.projectSkills).toEqual([{ ...pin, name: original.name }])
  const updated = await owner.project(a, 'skills', { ...pin, name: '内容校验', description: '', text: '检查事实。' })
  const board = await member.board(a)
  expect(board.bots[0].projectSkills).toEqual([pin])
  expect(board.assignments[0].projectSkills).toEqual(assignment.projectSkills)
  expect(JSON.stringify(await member.board(b))).not.toContain(original.name)
  const { job } = await cli.client('poll')
  expect(job).toMatchObject({ skills: bot.skills, mcp: bot.mcp })
  expect(job).not.toHaveProperty('projectSkills')
  expect(job.prompt).toContain(original.text)
  for (const hidden of [updated.name, updated.text, original.description]) expect(job.prompt).not.toContain(hidden)
})

test('only the selected project resources, versions and approved device capabilities reach a job', async () => {
  const f = await fixture()
  const { owner, member, a, b } = f
  const { cli, bot, note, input } = await prepare(f)
  const remote = await device(f, b, '内核机', { projectId: a.id })
  const foreign = await owner.project(b, 'bots', botFor(remote))
  const secret = await owner.project(b, 'knowledge', { title: '内部', content: '其他项目的资料' })
  await owner.project(a, 'knowledge', { title: '无关', content: '未选择的条目' })
  await owner.project(a, 'bots', botFor(remote), 404)
  await owner.project(a, 'knowledge', secret, 404)
  await owner.project(a, 'devices/' + remote.id + '/revoke', {}, 404)
  const noMcp = await device(f, a, '无 MCP', { supportsMcp: false })
  await owner.project(a, 'bots', botFor(noMcp), 409)
  await owner.project(a, 'bots', { ...botFor(cli), skills: [{ id: 'check', version: '2' }] }, 409)
  for (const tools of [['read'], ['read', 'search', 'write']]) {
    await owner.project(a, 'bots', { ...botFor(cli), mcp: [{ id: 'docs', tools }] }, 409)
  }
  const created = await member.project(a, 'tickets', ticket)
  const route = 'tickets/' + created.id + '/dispatch'
  await member.project(a, route, { ...input, botId: foreign.id }, 404)
  await member.project(a, route, { ...input, knowledgeIds: [secret.id] }, 404)
  await member.project(a, route, { ...input, botRevision: 0 }, 409)
  await member.project(a, route, { ...input, knowledgeRevisions: { [note.id]: 0 } }, 409)
  expect((await owner.board(a)).assignments).toEqual([])
  const assignment = await member.project(a, route, input)
  await owner.project(a, 'knowledge', { ...note, title: '新版', content: '后续编辑的内容' })
  expect(assignment).not.toHaveProperty('prompt')
  expect(assignment).not.toHaveProperty('claimId')
  expect((await remote.client('poll')).job).toBeNull()
  expect((await noMcp.client('poll')).job).toBeNull()
  expect(await cli.board(a)).toEqual({ setup: false, user: null })
  await member.client('poll', {}, 401)
  const { job } = await cli.client('poll')
  expect(job).toMatchObject({ id: assignment.id, projectId: a.id, skills: bot.skills, mcp: bot.mcp })
  expect(job.prompt).toContain(note.content)
  for (const hidden of [secret.content, '未选择的条目', '后续编辑的内容']) expect(job.prompt).not.toContain(hidden)
  expect((await owner.board(a)).assignments[0].knowledge).toEqual([{ id: note.id, title: note.title, revision: 1 }])
})

test('leaving a Team invalidates scheduled work and a polled job before start', async () => {
  const f = await fixture()
  const { a, team, member, owner } = f
  const { cli, input } = await prepare(f)
  const future = await member.project(a, 'tickets', ticket)
  const immediate = await member.project(a, 'tickets', { ...ticket, operationId: 'now' })
  await member.project(a, 'tickets/' + future.id + '/dispatch',
    { ...input, runAt: new Date(Date.now() + 3_600_000).toISOString() })
  const queued = await member.project(a, 'tickets/' + immediate.id + '/dispatch', { ...input, operationId: 'send-now' })
  expect((await cli.client('poll')).job.id).toBe(queued.id)
  await owner.request('teams', { ...team, memberIds: [] })
  await cli.client('start', { id: queued.id, generation: queued.generation, claimId: 'first' }, 403)
  expect((await cli.client('poll')).job).toBeNull()
  const state = await owner.board(a)
  expect(state.assignments.map(item => item.status)).toEqual(['failed', 'failed'])
  expect(state.tickets.map(item => item.status)).toEqual(['backlog', 'backlog'])
  await member.board(a, 404)
  await owner.request('teams', team)
  expect((await cli.client('poll')).job).toBeNull()
})

test('removing personal owner access permanently retires outstanding pairing codes', async () => {
  const { a, member, user, owner, app } = await fixture()
  const change = role => owner.project(a, 'grants', { subjectType: 'user', subjectId: user.id, role })
  const cli = connection(app)
  await change('owner')
  const { code } = await member.project(a, 'pair', {})
  await change(null)
  await cli.client('register', registration(code, '移除负责人'), 403)
  await change('owner')
  await cli.client('register', registration(code, '重新加入'), 403)
  expect((await owner.board(a)).devices).toEqual([])
  const fresh = await member.project(a, 'pair', {})
  const registered = await cli.client('register', registration(fresh.code, '重新批准'))
  expect(registered.projectId).toBe(a.id)
})

test('after start only the original device can finish a bound session when the member loses access', async () => {
  const f = await fixture()
  const { owner, member, team, a, b } = f
  const { cli, input } = await prepare(f)
  const remote = await device(f, b)
  const sibling = await device(f, a, '第二设备')
  const created = await member.project(a, 'tickets', ticket)
  const { id, generation } = await member.project(a, 'tickets/' + created.id + '/dispatch', input)
  const claim = { id, generation, claimId: 'local-claim' }
  const running = { ...claim, sessionId: 'original', status: 'running' }
  const result = { ...running, status: 'completed', summary: '仅原项目可见的最终交付' }
  for (const other of [remote, sibling]) await other.client('start', claim, 404)
  await cli.client('start', claim)
  await cli.client('report', running)
  await grant(owner, a, team, null)
  await member.board(a, 404)
  await cli.client('start', claim, 403)
  expect((await cli.client('poll')).job).toMatchObject({
    id, started: true, revoked: true, prompt: '', skills: [], mcp: [],
  })
  for (const other of [remote, sibling]) await other.client('report', result, 404)
  await cli.client('report', { ...result, claimId: 'other' }, 409)
  await cli.client('report', { ...result, sessionId: 'other' }, 409)
  await owner.project(a, 'devices/' + cli.id + '/revoke', {})
  await cli.client('poll', {}, 403)
  await cli.client('report', result)
  const delivered = await owner.board(a)
  expect(delivered.assignments[0]).toMatchObject({ status: 'review', summary: result.summary })
  expect(delivered.assignments[0]).not.toHaveProperty('claimId')
  await cli.client('report', result)
  expect((await owner.board(a)).tickets).toEqual(delivered.tickets)
  expect((await owner.board(b)).assignments).toEqual([])
  expect(JSON.stringify(await member.board())).not.toContain(result.summary)
})

for (const source of ['membership', 'grant']) {
  test('brief loss of Team ' + source + ' cannot revive a reservation before the next poll', async () => {
    const f = await fixture()
    const { owner, member, a, user, team } = f
    const { cli, input } = await prepare(f)
    const setTeamAccess = enabled => source === 'membership'
      ? owner.request('teams', { ...team, memberIds: enabled ? [user.id] : [] })
      : grant(owner, a, team, enabled ? 'dispatcher' : null)
    const direct = role => owner.project(a, 'grants', { subjectType: 'user', subjectId: user.id, role })
    const created = await member.project(a, 'tickets', ticket)
    const route = 'tickets/' + created.id + '/dispatch'
    const reservation = { ...input, runAt: new Date(Date.now() + 3_600_000).toISOString() }
    const { id } = await member.project(a, route, reservation)
    // A surviving direct permission keeps the reservation valid.
    await direct('dispatcher')
    await setTeamAccess(false)
    expect((await owner.board(a)).assignments[0].status).toBe('scheduled')
    await setTeamAccess(true)
    await direct(null)

    // No board read or device poll happens between removal and reinstatement.
    await setTeamAccess(false)
    await setTeamAccess(true)
    const after = await owner.board(a)
    expect(after.assignments).toHaveLength(1)
    expect(after.assignments[0].id).toBe(id)
    expect(after.assignments[0].status).toBe('failed')
    expect(after.tickets[0].status).toBe('backlog')
    expect((await cli.client('poll')).job).toBeNull()
  })
}
