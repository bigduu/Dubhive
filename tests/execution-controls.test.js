import { expect, setSystemTime, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openJournal } from '../apps/cli/journal.js'
import { daemon, execute, setup } from '../apps/cli/service.js'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const claim = ({ id, generation }) => ({ id, generation, claimId: crypto.randomUUID() })
const reason = '已核对本机进程、工作区和交付分支'

function qaDevice(root, workspace) {
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@localhost', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe',
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file' } }).trim()
  git('init', '--bare', '--initial-branch=main', 'origin.git')
  git('clone', join(root, 'origin.git'), workspace)
  git('-C', workspace, 'commit', '--allow-empty', '-m', 'base')
  const base = git('-C', workspace, 'rev-parse', 'HEAD')
  const script = join(root, 'qa.js')
  writeFileSync(script, "import {writeFileSync} from 'node:fs';writeFileSync(process.argv[2], String(process.pid));setInterval(()=>{},1000)")
  writeFileSync(join(root, 'reply'), '已开发')
  return {
    harness: { name: 'QA', command: process.execPath,
      args: [join(import.meta.dir, 'client-peer.js'), 'delivery', join(workspace, 'calls'), join(root, 'reply')] },
    git: { repository: 'qa', remote: 'origin', base,
      check: { name: 'QA', command: process.execPath, args: [script, join(workspace, 'qa.pid')] } },
  }
}

async function fixture(real = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-controls-')))
  const start = () => createServer({ home: join(root, 'server'), port: 0, clientPort: null, clientUrl: null })
  let app = start(), journal
  const server = { get url() { return app.url } }
  const owner = connection(server)
  await owner.request('setup', { name: '管理员', password: 'controls-test-only' })
  const project = await owner.request('projects', { name: '发布' })
  const board = () => owner.board(project)
  const post = (path, body, status) => owner.project(project, path, { operationId: crypto.randomUUID(), ...body }, status)
  const { code } = await post('pair')
  const workspace = join(root, 'workspace')
  if (real) {
    mkdirSync(workspace)
    const config = join(root, 'config.json')
    writeFileSync(config, JSON.stringify(real === 'qa' ? qaDevice(root, workspace) : { harness: {
      name: 'ACP', command: process.execPath, args: [join(import.meta.dir, 'client-peer.js'), 'resumable'],
    } }))
    journal = openJournal(join(root, 'client'))
    await setup(journal, { server: app.url, code, config, name: '本机', workspace })
  }
  const { token, deviceId } = journal?.profile() ?? await connection(server).client('register', {
    code, name: '本机', workspace: '测试', harness: 'ACP',
  })
  const { client } = connection(server, token)
  const bot = await post('bots', { deviceId, name: '执行员', instructions: '核对工作区' })
  const ref = { botId: bot.id, botRevision: bot.revision }
  const dispatch = (ticket, data = ref) => post('tickets/' + ticket.id + '/dispatch', { version: ticket.version, ...data })
  const enqueue = async data => dispatch(await post('tickets', { title: '测试', acceptance: '说明结果' }), data)
  const action = async (a, op, data, status) => {
    const t = (await board()).tickets.find(t => t.id === a.ticketId)
    return post('tickets/' + t.id + '/' + op, { version: t.version, assignmentId: a.id, reason, ...data }, status)
  }
  const begin = async job => {
    const key = claim(job)
    await client('start', key)
    const binding = { ...key, sessionId: crypto.randomUUID() }
    await client('report', { ...binding, status: 'running' })
    return binding
  }
  return {
    owner, project, post, client, deviceId, board, ref, action, enqueue, dispatch, begin, journal, workspace,
    async restart() { await app.stop(); app = start() },
    async dispatcher() {
      const credentials = { name: '调度员', password: 'dispatcher-test-only' }
      const member = connection(server)
      const user = await owner.request('users', credentials)
      await member.request('login', credentials)
      await post('grants', { role: 'dispatcher', subjectType: 'user', subjectId: user.id })
      return (path, data, status) => member.project(project, path, { operationId: crypto.randomUUID(), ...data }, status)
    },
    async [Symbol.asyncDispose]() {
      journal?.close()
      await app.stop()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

test('project intake fences stale pickups, permits active reports and preserves due work across restart', async () => {
  await using f = await fixture()
  const { post, client, board, ref } = f
  const other = await f.owner.request('projects', { name: '其他项目' })
  const immediate = await f.enqueue()
  const due = Date.now() + 60000
  const scheduled = await f.enqueue({ ...ref, runAt: new Date(due).toISOString() })
  expect((await client('poll')).job.id).toBe(immediate.id)
  const pause = { revision: 0, operationId: 'pause', paused: true, reason: '设备维护' }
  await (await f.dispatcher())('tickets/intake', pause, 403)
  await post('tickets/intake', { ...pause, reason: '' }, 400)
  const paused = await post('tickets/intake', pause)
  expect(paused).toMatchObject({ revision: 1, paused: true, by: '管理员', reason: pause.reason })
  await f.restart()
  expect(await post('tickets/intake', pause)).toEqual(paused)
  expect((await board()).intake).toEqual(paused)
  expect((await f.owner.board(other)).intake).toEqual({ paused: false, revision: 0 })
  await post('tickets/intake', { revision: 0, paused: false, reason }, 409)
  expect((await client('poll')).job).toBeNull()
  await client('start', claim(immediate), 409)
  await post('tickets/intake', { revision: 1, paused: false, reason })
  const running = await f.begin(immediate)
  await post('tickets/intake', { revision: 2, paused: true, reason })
  try {
    setSystemTime(due)
    expect((await client('poll')).job.id).toBe(immediate.id)
    await client('report', { ...running, status: 'completed', summary: '完成' })
    expect((await client('poll')).job).toBeNull()
    await client('start', claim(scheduled), 409)
    expect((await board()).tickets.map(t => t.status)).toEqual(['review', 'queued'])
    await post('tickets/intake', { revision: 3, paused: false, reason })
    expect((await client('poll')).job.id).toBe(scheduled.id)
  } finally { setSystemTime() }
})

test('a stop request holds the device until the same claim and session acknowledge termination', async () => {
  await using f = await fixture()
  const first = await f.enqueue(), next = await f.enqueue()
  const key = await f.begin(first)
  const receipt = { ...key, status: 'stopped' }
  await f.client('report', receipt, 409)
  await f.action(first, 'interrupt', { reason: ' ' }, 400)
  await f.action(first, 'interrupt', { assignmentId: next.id }, 409)
  const t = (await f.board()).tickets[0]
  const ask = await f.dispatcher()
  const interrupt = () => ask('tickets/' + t.id + '/interrupt',
    { version: t.version, operationId: 'stop', assignmentId: first.id, reason: '调整范围' })
  const held = await interrupt()
  expect(held.status).toBe('running')
  await f.restart()
  expect(await interrupt()).toEqual(held)
  expect((await f.board()).assignments[0].stopRequest).toMatchObject({ by: '调度员', reason: '调整范围' })
  expect((await f.client('poll')).job).toMatchObject({ id: first.id, stopRequested: true, revoked: true, prompt: '' })
  await f.client('start', key, 409)
  await f.client('start', claim(next), 409)
  await f.client('report', { ...receipt, claimId: 'wrong' }, 409)
  await f.client('report', { ...receipt, sessionId: 'wrong' }, 409)
  await f.client('report', receipt)
  await f.client('report', receipt)
  expect((await f.board()).assignments[0]).toMatchObject({ status: 'stopped', stoppedAt: expect.any(String) })
  expect((await f.board()).tickets[0].status).toBe('backlog')
  await f.client('report', { ...key, status: 'completed', summary: '迟到' }, 409)
  expect((await f.client('poll')).job.id).toBe(next.id)
})

test('a delivery racing the interruption is preserved for human review with no automatic successor', async () => {
  await using f = await fixture()
  const flow = await f.post('workflows', {
    name: '两步', steps: ['开发', '核对'].map(name => ({ name, ...f.ref })),
  })
  const a = await f.enqueue({ workflowId: flow.id, workflowRevision: flow.revision })
  const key = await f.begin(a)
  await f.action(a, 'interrupt')
  await f.client('report', { ...key, status: 'completed', summary: '已交付' })
  expect((await f.client('poll')).job).toBeNull()
  expect((await f.board()).assignments).toMatchObject([{ status: 'review', handoffStopped: true, summary: '已交付' }])
  await f.action(a, 'resolve', { confirmed: true }, 409)
})

test('a lost claim reply followed by a stop cannot launch on recovery or after revocation', async () => {
  await using f = await fixture(true)
  const first = await f.enqueue()
  const native = { sessions: true, nativeSessions: true }
  const { job } = await f.client('poll', native)
  const key = f.journal.claim(job)
  await f.client('start', { ...key, ...native })
  await f.action(first, 'interrupt')
  const stale = (await f.client('poll', native)).job
  await f.post('devices/' + f.deviceId + '/revoke')
  await f.client('poll', native, 403)
  await execute(f.journal, f.journal.profile(), stale)
  expect(f.journal.pending()).toEqual([])
  expect(f.journal.status().receipt.status).toBe('stopped')
  expect((await f.board()).assignments[0].status).toBe('stopped')
  await f.client('report', { ...key, status: 'running', sessionId: 'new' }, 409)
  const trace = readFileSync(join(f.workspace, 'calls'), 'utf8')
  expect(trace).not.toContain('session/prompt')
})

test('only a manager can close an unknown turn, with proof and a fence against late or revoked receipts', async () => {
  await using f = await fixture()
  const first = await f.enqueue(), next = await f.enqueue()
  const key = await f.begin(first)
  const resolve = extra => f.action(first, 'resolve', { confirmed: true, ...extra })
  await f.action(first, 'resolve', { confirmed: true }, 409)
  await f.client('report', { ...key, status: 'unknown', notice: '未确认' })
  const t = (await f.board()).tickets[0]
  const command = { version: t.version, assignmentId: first.id, confirmed: true, reason, operationId: 'resolve' }
  await (await f.dispatcher())('tickets/' + t.id + '/resolve', command, 403)
  await f.action(first, 'resolve', { reason }, 400)
  await f.action(first, 'resolve', { confirmed: true, reason: ' ' }, 400)
  await f.action(first, 'resolve', { confirmed: true, version: t.version - 1 }, 409)
  const returned = await resolve(command)
  expect(returned.status).toBe('backlog')
  expect((await f.client('poll')).job.id).toBe(next.id)
  const replacement = await f.dispatch(returned)
  expect(replacement.generation).toBe(first.generation + 1)
  await f.restart()
  expect(await resolve(command)).toEqual(returned)
  const active = await f.begin(next)
  const late = { ...key, status: 'completed', summary: '已过期回执' }
  await f.client('report', { ...late, claimId: 'wrong' }, 409)
  await f.client('report', { ...late, sessionId: 'wrong' }, 409)
  await f.client('report', { ...late, generation: first.generation + 1 }, 409)
  const executing = { id: first.id, generation: first.generation }
  expect((await f.client('poll', { executing })).job).toMatchObject({ ...executing, stopRequested: true, prompt: '' })
  const before = (await f.board()).tickets
  expect(await f.client('report', late)).toEqual({ ok: true, ignored: true })
  expect((await f.board()).tickets).toEqual(before)
  const closed = (await f.board()).assignments[0]
  expect(closed).toMatchObject({ status: 'resolved', resolution: { by: '管理员', reason }, lateReceipt: { status: 'completed' } })
  expect(closed.summary).toBeUndefined()
  await f.post('devices/' + f.deviceId + '/revoke')
  expect(await f.client('report', late)).toEqual({ ok: true, ignored: true })
  await f.client('report', { ...active, status: 'completed', summary: '已授权的执行' })
  expect((await f.board()).tickets[1].status).toBe('review')
})

test('an offline orphan stays reserved until explicitly resolved, even before session binding', async () => {
  await using f = await fixture()
  const a = await f.enqueue()
  const key = claim(a)
  await f.client('start', key)
  try {
    setSystemTime(Date.now() + 21000)
    expect((await f.board()).tickets[0].status).toBe('running')
    const t = await f.action(a, 'resolve', { confirmed: true })
    setSystemTime()
    const next = await f.dispatch(t)
    await f.client('start', key, 409)
    await f.client('report', { ...key, status: 'running', sessionId: 'old' }, 409)
    expect((await f.client('report', { ...key, status: 'not_started', notice: '未接单' })).ignored).toBe(true)
    expect((await f.client('poll')).job.id).toBe(next.id)
  } finally { setSystemTime() }
})

async function until(predicate) {
  const deadline = Date.now() + 8000
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the original Client')
    await Bun.sleep(20)
  }
}

function runDaemon(f) {
  const controller = new AbortController()
  const loop = daemon(f.journal, f.journal.profile(), controller.signal, {
    wait: (_, value, options) => delay(60, value, options),
  })
  const calls = join(f.workspace, 'calls')
  return {
    events: () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    async [Symbol.asyncDispose]() {
      controller.abort()
      await loop
    },
  }
}

test('a real daemon cancels native resume, waits for exit and accepts new work only after intake resumes', async () => {
  await using f = await fixture(true)
  const first = await f.enqueue()
  const { job } = await f.client('poll', { sessions: true, nativeSessions: true })
  await execute(f.journal, f.journal.profile(), job)
  const t = (await f.board()).tickets[0]
  const resumed = await f.post('tickets/' + t.id + '/continue', {
    version: t.version, assignmentId: first.id, instruction: '复核',
  })
  const next = await f.enqueue()
  const mode = join(f.workspace, 'mode')
  writeFileSync(mode, 'wait')
  await using worker = runDaemon(f)
  const calls = method => worker.events().filter(row => row.method === method)
  await until(() => calls('session/prompt').length === 2)
  const prompt = calls('session/prompt')[1]
  expect(calls('session/resume')).toMatchObject([{ sessionId: prompt.sessionId }])
  await f.post('tickets/intake', { paused: true, revision: 0, reason })
  await f.action(resumed, 'interrupt')
  await until(async () => (await f.board()).assignments[1].status === 'stopped')
  expect(calls('session/cancel')).toMatchObject([{ sessionId: prompt.sessionId }])
  expect(() => process.kill(prompt.pid, 0)).toThrow()
  expect(f.journal.status().receipt).toMatchObject({ id: resumed.id, status: 'stopped' })
  const held = await f.board()
  expect(held.tickets.map(t => t.status)).toEqual(['backlog', 'queued'])
  expect(held.assignments.some(a => a.canContinue)).toBe(false)
  writeFileSync(mode, 'ok')
  await f.post('tickets/intake', { paused: false, revision: 1, reason })
  await until(() => f.journal.status().last?.id === next.id && f.journal.status().last.acknowledged)
  expect(calls('session/prompt')).toHaveLength(3)
  expect((await f.board()).tickets.map(t => t.status)).toEqual(['backlog', 'review'])
}, 15000)

test('a stop during QA waits for the local test runner and never sends its prompt or triggers rework', async () => {
  await using f = await fixture('qa')
  const flow = await f.post('workflows', { name: '开发检查', steps: [
    { ...f.ref, mode: 'write', name: '开发' }, { ...f.ref, mode: 'test', name: 'QA', onFailure: 0 },
  ] })
  await f.enqueue({ workflowId: flow.id, workflowRevision: flow.revision })
  await using worker = runDaemon(f)
  const pidFile = join(f.workspace, 'qa.pid')
  await until(() => existsSync(pidFile))
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const check = (await f.board()).assignments[1]
  await f.action(check, 'interrupt')
  await until(async () => (await f.board()).assignments[1].status === 'stopped')
  expect(() => process.kill(pid, 0)).toThrow()
  expect(worker.events().filter(row => row.method === 'session/prompt')).toHaveLength(1)
  expect((await f.board()).assignments.map(a => a.status)).toEqual(['handed_off', 'stopped'])
}, 15000)
