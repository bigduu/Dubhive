import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const repo = { repository: 'release', base: 'a'.repeat(40) }
const servers = []
afterEach(async () => {
  for (const { app, home } of servers.splice(0)) {
    await app.stop()
    rmSync(home, { recursive: true, force: true })
  }
})

async function projectLab() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-machines-'))
  const app = createServer({ home, port: 0 })
  servers.push({ app, home })
  const owner = connection(app)
  await owner.request('setup', { name: '负责人', password: 'machines-test-only' })
  const project = await owner.request('projects', { name: '发布' })
  const post = (path, data, status) => owner.project(project, path, data, status)
  const board = () => owner.board(project)
  const register = (code, fields, status) => connection(app).client('register', {
    code, name: 'Client', workspace: 'checkout', harness: 'ACP', ...fields,
  }, status)
  async function bind(mode, machine, transport, overrides) {
    const { code } = await post('pair', {})
    const git = mode && { ...repo, transport, check: mode === 'test' ? 'bun test' : null, ...overrides }
    const { deviceId, token } = await register(code, { machine, git })
    const bot = await post('bots', { deviceId, name: mode ?? '普通', instructions: '按步骤交付' })
    const step = { name: bot.name, botId: bot.id, botRevision: bot.revision, mode, onFailure: mode === 'test' ? 0 : null }
    return { deviceId, machine, gitTransport: transport, step, client: connection(app, token).client }
  }
  const plan = (steps, status) => post('workflows', { name: '交接', steps, operationId: crypto.randomUUID() }, status)
  async function dispatch(steps, extra) {
    const flow = await plan(steps)
    const t = await post('tickets', { title: '导出', acceptance: '附测试报告', operationId: crypto.randomUUID() })
    return post('tickets/' + t.id + '/dispatch', { operationId: crypto.randomUUID(), version: t.version,
      workflowId: flow.id, workflowRevision: flow.revision, ...extra })
  }
  return { post, board, register, bind, plan, dispatch }
}

test('registration accepts a machine label and transport only, without retaining remote connection details', async () => {
  const { post, register, board } = await projectLab()
  const { code } = await post('pair', {})
  for (const machine of [null, '', '   ', 42, 'm'.repeat(65), 'host/dir', 'host\\dir', 'a\nb', 'a\x7fb', 'a\u0085b']) {
    await register(code, { machine }, 400)
  }
  const git = { ...repo, transport: 'ssh', check: null }
  for (const extra of [{ transport: 'https' }, { transport: '' }, { transport: null }, { transport: 42 },
    { remote: 'origin' }, { url: 'ssh://host.invalid/repo' }, { credentials: 'unused' }]) {
    await register(code, { git: { ...git, ...extra } }, 400)
  }
  expect((await board()).devices).toEqual([])
  const machine = '机'.repeat(64)
  const { deviceId } = await register(code, { machine, git })
  expect((await board()).devices).toMatchObject([{ id: deviceId, machine, git }])
})

test('mixed transports keep every client identity through QA failure, rework, second review and acceptance', async () => {
  const { bind, dispatch, post, board } = await projectLab()
  // These clients deliberately share a display name and workspace label.
  const agents = [
    await bind('write', '开发机-X31', 'ssh'),
    await bind('read', '审查机-X32', 'local'),
    await bind('test', '测试机-X33', 'ssh'),
  ]
  const identities = agents.map(({ deviceId, machine, gitTransport }) => ({ deviceId, machine, gitTransport }))
  const first = await dispatch(agents.map(a => a.step), { machine: '派工参数', gitTransport: 'local' })
  expect(first).toMatchObject(identities[0])
  expect(first.workflow.steps).toMatchObject(identities)
  const { runId } = first.workflow
  let input = repo.base, sourceId = null
  for (const [sequence, index] of [0, 1, 2, 0, 1, 2].entries()) {
    const { client, step: { mode } } = agents[index]
    const { job } = await client('poll')
    expect(job.git).toEqual({ ...repo, mode, runId, input, sourceId })
    expect(job).not.toHaveProperty('machine')
    expect(job).not.toHaveProperty('gitTransport')
    for (const { machine, deviceId } of agents) {
      expect(JSON.stringify(job)).not.toContain(machine)
      expect(JSON.stringify(job)).not.toContain(deviceId)
    }
    const claim = { id: job.id, generation: sequence + 1, claimId: crypto.randomUUID() }
    const other = agents[(index + 1) % agents.length].client
    expect((await other('poll')).job).toBeNull()
    await other('start', claim, 404)
    await client('start', claim)
    const session = { ...claim, sessionId: crypto.randomUUID() }
    await client('report', { ...session, status: 'running' })
    const git = { head: input, ref: null }
    if (mode === 'write') {
      input = git.head = (sequence === 0 ? 'b' : 'c').repeat(40)
      sourceId = job.id
      git.ref = 'refs/heads/dubhive/' + runId + '/' + sourceId
    }
    if (mode === 'test') {
      git.check = { name: 'bun test', durationMs: 20, exitCode: sequence === 2 ? 1 : 0, output: 'run-' + sequence }
    }
    const receipt = { ...session, status: 'completed', summary: '交付-' + sequence, git }
    await client('report', { ...receipt, git: { ...git, transport: 'local' } }, 400)
    await client('report', { ...receipt, machine: '回执参数', gitTransport: index === 1 ? 'ssh' : 'local' })
    const { assignments } = await board()
    expect(assignments[sequence]).toMatchObject({ ...identities[index], id: job.id, workflow: { runId, index } })
    expect(assignments[sequence].workflow.steps).toMatchObject(identities)
  }
  const [ticket] = (await board()).tickets
  expect(ticket.status).toBe('review')
  await post('tickets/' + ticket.id + '/review', { operationId: 'accept', version: ticket.version, decision: 'accept', note: '已核对' })
  const final = await board()
  expect(final.tickets[0].status).toBe('accepted')
  expect(final.assignments.map(a => a.status)).toEqual([
    'handed_off', 'handed_off', 'returned', 'handed_off', 'handed_off', 'accepted',
  ])
  expect(final.assignments.at(-1).git.head).toBe('c'.repeat(40))
  const writer = final.bots.find(bot => bot.id === agents[0].step.botId)
  await post('bots', { ...writer, deviceId: agents[1].deviceId })
  expect((await board()).assignments).toEqual(final.assignments)
})

test('the workflow author cannot supply a machine or transport, or mix incompatible sources', async () => {
  const { bind, plan } = await projectLab()
  const writer = await bind('write', 'A', 'ssh')
  for (const identity of [{ machine: 'B' }, { gitTransport: 'local' }]) {
    await plan([{ ...writer.step, ...identity }], 400)
  }
  for (const changes of [{ repository: 'other' }, { base: 'd'.repeat(40) }]) {
    const reader = await bind('read', 'B', 'local', changes)
    await plan([writer.step, reader.step], 409)
  }
})

test('older registrations omit machine labels and still use local Git or ordinary text jobs', async () => {
  const { bind, dispatch, board } = await projectLab()
  const old = await bind('write')
  const plain = await bind()
  const git = await dispatch([old.step])
  const text = await dispatch([plain.step])
  expect(git.gitTransport).toBe('local')
  expect(git.workflow.steps[0].gitTransport).toBe('local')
  for (const record of [...(await board()).devices, git, git.workflow.steps[0], text]) {
    expect(record).not.toHaveProperty('machine')
  }
  expect((await old.client('poll')).job.git).toEqual({
    ...repo, runId: git.workflow.runId, mode: 'write', input: repo.base, sourceId: null,
  })
  const { job } = await plain.client('poll')
  expect(job.id).toBe(text.id)
  expect(job).not.toHaveProperty('git')
})
