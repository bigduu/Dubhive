import { expect, setSystemTime, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const operation = () => crypto.randomUUID()
const credential = name => ({ name, password: 'triage-integration' })
async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'routing-test-'))
  let app = createServer({ home, port: 0 })
  const server = { get url() { return app.url } }
  const owner = connection(server)
  const admin = await owner.request('setup', credential('管理员'))
  const person = await owner.request('users', credential('产品'))
  const member = connection(server)
  await member.request('login', credential(person.name))
  const project = await owner.request('projects', { name: '发布' })
  const as = account => (path, data, status) =>
    account.project(project, path, { operationId: operation(), ...data }, status)
  const post = as(owner)
  const grant = role => post('grants', { subjectType: 'user', subjectId: person.id, role })
  await grant('dispatcher')
  const { code } = await post('pair', {})
  const { token, deviceId } = await connection(server).client('register', {
    code, name: '试验机', workspace: '工作区', harness: 'ACP',
  })
  const client = connection(server, token).client
  const bot = name => post('bots', { name, deviceId, instructions: name + '指引' })
  const router = await bot('分配员')
  const author = await bot('编辑')
  const steps = ['撰稿', '复核'].map(name => ({ name, botId: author.id, botRevision: 1 }))
  const workflow = await post('workflows', { name: '文档发布', steps })
  const targets = [{ kind: 'member', id: person.id, hint: '线下验收' }, { kind: 'bot', id: author.id, revision: 1 },
    { kind: 'workflow', id: workflow.id, revision: 1 }]
  const cfg = { revision: 0, mode: 'auto', instructions: '内部规则', botId: router.id, botRevision: 1, targets }
  const configure = (data, status) => post('tickets/triage-settings', { ...cfg, ...data }, status)
  const board = () => owner.board(project)
  const ticket = async t => (await board()).tickets.find(x => x.id === t.id)
  const state = async t => (await board()).routing[t.id]
  const create = data => post('tickets', { title: '通知', acceptance: '完整', ...data })
  const action = (t, path, data, status) => post('tickets/' + t.id + '/' + path, { version: t.version, ...data }, status)
  const poll = async (data = {}) => (await client('poll', data)).job
  const claim = async (job, sessions = false) => {
    const key = { id: job.id, generation: job.generation, claimId: operation() }
    await client('start', { ...key, sessions })
    const binding = { ...key, sessionId: operation() }
    await client('report', { ...binding, status: 'running', ...(sessions && { sessionMode: 'new' }) })
    return {
      binding, key,
      finish: (choice, status) => client('report', { ...binding, status: 'completed',
        summary: choice.startsWith('T') ? JSON.stringify({ choice, reason: '符合职责' }) : choice }, status),
    }
  }
  return { server, admin, person, owner, member, request: as(member), project, configure, cfg, grant, client, deviceId,
    workflow, router, author, board, ticket, state, create, action, poll, claim, post,
    async restart() { await app.stop(); app = createServer({ home, port: 0 }) },
    async [Symbol.asyncDispose]() {
      setSystemTime()
      await app.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

test('opt in per project, explicitly retry an old ticket, confirm or override a persisted suggestion', async () => {
  await using f = await fixture()
  const old = await f.create({ acceptance: '' })
  await f.request('tickets/triage-settings', f.cfg, 403)
  await f.configure({ mode: 'suggest' })
  await f.post('tickets', { title: '旧页面的草稿', routingRevision: 0 }, 409)
  const assigned = await f.create({ assigneeId: f.person.id })
  expect((await f.board()).routing).toEqual({})
  const other = await f.owner.request('projects', { name: '其他' })
  await f.owner.project(other, 'tickets', { title: '其他工单', operationId: operation() })
  expect((await f.owner.board(other)).triageSettings.mode).toBe('off')
  const limited = await f.member.board(f.project)
  expect(limited.triageSettings.mode).toBe('suggest')
  expect(limited.triageOptions).toBeUndefined()
  expect(JSON.stringify(limited)).not.toContain('内部规则')
  await f.action(assigned, 'routing', { runId: null, decision: 'retry' }, 409)
  const initial = { runId: null, decision: 'retry', settingsRevision: 1, runStatus: null }
  const run = await f.action(old, 'routing', initial)
  await f.action(old, 'routing', initial, 409)
  const job = await f.poll({ sessions: true, nativeSessions: true })
  expect(job).toMatchObject({ id: run.id, skills: [], mcp: [], retainSession: false, thread: { previousId: null } })
  for (const value of ['其他工单', '编辑指引', f.person.id, f.workflow.id]) expect(job.prompt).not.toContain(value)
  const session = await f.claim(job, true)
  await f.restart()
  await f.client('report', { ...session.binding, status: 'completed', sessionMode: 'resumed',
    summary: '{"choice":"T1","reason":"建议"}' }, 409)
  await session.finish('T1')
  await session.finish('T1')
  await session.finish('T2', 409)
  expect((await f.ticket(old)).assigneeId).toBeNull()
  expect(await f.state(old)).toMatchObject({ status: 'suggested', canApply: true })
  const next = await f.action(old, 'routing', { ...initial, runId: run.id, runStatus: 'suggested' })
  expect(next.id).not.toBe(run.id)
  await f.action(old, 'routing', { runId: run.id, decision: 'apply' }, 409)
  await (await f.claim(await f.poll())).finish('T1')
  const input = { operationId: operation(), runId: next.id, decision: 'apply' }
  await f.action(old, 'routing', input)
  await f.action(old, 'routing', input)
  expect((await f.ticket(old)).assigneeId).toBe(f.person.id)
  expect((await f.board()).assignments).toEqual([])
  expect(await f.poll()).toBeNull()
})

test('auto mode routes to a person, an agent and a full workflow without counting classification as delivery', async () => {
  await using f = await fixture()
  await f.configure()
  for (const choice of ['T1', 'T2', 'T3']) {
    const t = await f.create({ title: '通知 ' + choice })
    const agent = await f.claim(await f.poll())
    await agent.finish(choice)
    await agent.finish(choice)
    expect((await f.state(t)).status).toBe('applied')
    if (choice === 'T1') {
      expect((await f.ticket(t)).assigneeId).toBe(f.person.id)
      expect(await f.poll()).toBeNull()
      continue
    }
    const steps = choice === 'T3' ? 2 : 1
    for (let i = 0; i < steps; i++) {
      const work = await f.poll()
      expect(work.generation).toBe(i + 1)
      expect(work.prompt).toContain('编辑指引')
      expect(work.prompt).not.toContain('内部规则')
      expect(work.prompt).not.toContain('符合职责')
      await (await f.claim(work)).finish('实际交付')
    }
    const delivered = await f.ticket(t)
    expect(delivered.status).toBe('review')
    expect((await f.board()).assignments.filter(x => x.ticketId === t.id)).toHaveLength(steps)
    await f.action(delivered, 'review', { decision: 'rework', note: '需要人工复核' })
    expect(await f.poll()).toBeNull()
    expect((await f.board()).triage.some(row => row.id === t.id)).toBe(true)
    expect((await f.state(t)).status).toBe('manual')
  }
})

test('retry is fenced by both the observed suggestion state and the confirmed project mode', async () => {
  await using f = await fixture()
  await f.configure({ mode: 'suggest' })
  const t = await f.create()
  const job = await f.poll()
  await (await f.claim(job)).finish('T2')
  const retry = { decision: 'retry', runId: job.id, settingsRevision: 1, runStatus: 'suggested' }
  await f.action(t, 'routing', { decision: 'takeover', runId: job.id })
  await f.action(t, 'routing', retry, 409)
  await f.configure({ revision: 1, mode: 'auto' })
  await f.action(t, 'routing', { ...retry, runStatus: 'manual' }, 409)
  expect(await f.poll()).toBeNull()
  expect((await f.state(t)).status).toBe('manual')
})

test('manual takeover, editing, deferral and reconfiguration fence an active turn and its late receipt', async () => {
  await using f = await fixture()
  await f.configure()
  for (const action of ['takeover', 'edit', 'defer', 'off']) {
    const t = await f.create()
    const job = await f.poll()
    const agent = await f.claim(job)
    if (action === 'takeover') await f.action(t, 'routing', { runId: job.id, decision: 'takeover' })
    if (action === 'edit') await f.action(t, 'edit', { title: '人工改写' })
    if (action === 'defer') await f.action(t, 'triage', { decision: 'defer' })
    if (action === 'off') await f.post('tickets/triage-settings', { revision: 1, mode: 'off' })
    const stopped = await f.poll({ executing: { id: job.id, generation: 1 } })
    expect(stopped).toMatchObject({ stopRequested: true, revoked: true, prompt: '' })
    await agent.finish('T1')
    expect((await f.state(t)).status).toBe('manual')
    expect((await f.ticket(t)).assigneeId).toBeNull()
    expect(await f.poll()).toBeNull()
  }
})

test('dependency, acceptance and intake gates hold agent suggestions until an explicit human action', async () => {
  await using f = await fixture()
  const previous = await f.create({ assigneeId: f.admin.id })
  await f.configure()
  const t = await f.create({ dependencyIds: [previous.id] })
  await (await f.claim(await f.poll())).finish('T3')
  const proposal = await f.state(t)
  expect(proposal).toMatchObject({ status: 'suggested', canApply: false })
  await f.action(t, 'routing', { decision: 'apply', runId: proposal.id }, 409)
  await f.action(previous, 'submit', { summary: '交付' })
  await f.action(await f.ticket(previous), 'review', { decision: 'accept', note: '' })
  expect((await f.state(t)).canApply).toBe(true)
  expect(await f.poll()).toBeNull()
  await f.action(t, 'routing', { decision: 'apply', runId: proposal.id })
  await f.action(await f.ticket(t), 'cancel', {})
  const blank = await f.create({ acceptance: '' })
  await (await f.claim(await f.poll())).finish('T2')
  expect(await f.state(blank)).toMatchObject({ status: 'suggested', canApply: false })
  const waiting = await f.create()
  const pause = (paused, revision) => f.post('tickets/intake', { paused, revision, reason: '维护' })
  await pause(true, 0)
  expect(await f.poll()).toBeNull()
  await pause(false, 1)
  const run = await f.claim(await f.poll())
  await pause(true, 2)
  await run.finish('T3')
  expect(await f.state(waiting)).toMatchObject({ status: 'suggested', canApply: false })
})

test('malformed output, timeouts, unavailable devices and revoked target grants never select a fallback', async () => {
  await using f = await fixture()
  await f.configure()
  for (const bad of ['not-json', '{"choice":"T8","reason":"越界"}', '{"choice":"manual","reason":"不确定"}']) {
    const t = await f.create()
    await (await f.claim(await f.poll())).finish(bad)
    expect((await f.ticket(t)).assigneeId).toBeNull()
    expect((await f.state(t)).status).toBe(bad.includes('manual') ? 'manual' : 'failed')
  }
  const stale = await f.create()
  setSystemTime(Date.now() + 31 * 60000)
  expect(await f.poll()).toBeNull()
  expect((await f.state(stale)).status).toBe('manual')
  setSystemTime()
  const lost = await f.create()
  const job = await f.poll()
  await f.client('report', { id: job.id, generation: 1, claimId: operation(), status: 'not_started' })
  expect((await f.state(lost)).status).toBe('failed')
  const target = await f.create()
  const running = await f.claim(await f.poll())
  await f.grant(null)
  await f.grant('dispatcher')
  await running.finish('T1')
  expect((await f.state(target)).status).toBe('manual')
  expect((await f.ticket(target)).assigneeId).toBeNull()
  expect((await f.board()).triageSettings.problem).toBeTruthy()
})

test('one device cannot start a regular task and an analysis concurrently, including after restart', async () => {
  await using f = await fixture()
  const manual = await f.create({ assigneeId: f.admin.id })
  await f.configure()
  const t = await f.create()
  const first = await f.poll()
  const work = await f.action(manual, 'dispatch', { botId: f.author.id, botRevision: 1 })
  await f.client('start', { id: first.id, generation: 1, claimId: operation() }, 409)
  expect((await f.poll()).id).toBe(work.id)
  await f.action(await f.ticket(manual), 'cancel', {})
  const classifier = await f.claim(await f.poll())
  const queued = await f.action(await f.ticket(manual), 'dispatch', { botId: f.author.id, botRevision: 1 })
  await f.restart()
  await f.client('start', { id: queued.id, generation: queued.generation, claimId: operation() }, 409)
  expect((await f.poll()).id).toBe(first.id)
  await classifier.finish('T2')
  expect((await f.ticket(t)).status).toBe('queued')
  expect((await f.poll()).id).toBe(queued.id)
})

test('a dispatcher can override the analysis and the reviewer cannot see its rationale or operate it', async () => {
  await using f = await fixture()
  const reviewer = connection(f.server)
  await f.configure({ mode: 'suggest' })
  const t = await f.create()
  const job = await f.poll()
  await (await f.claim(job)).finish('T1')
  const input = { version: t.version, decision: 'apply', runId: job.id }
  const reviewAccount = await f.owner.request('users', credential('质检'))
  await f.post('grants', { subjectType: 'user', subjectId: reviewAccount.id, role: 'reviewer' })
  await reviewer.request('login', credential('质检'))
  const snapshot = await reviewer.board(f.project)
  expect(snapshot.routing).toEqual({})
  expect(JSON.stringify(snapshot)).not.toContain('符合职责')
  await reviewer.project(f.project, 'tickets/' + t.id + '/routing', { ...input, operationId: operation() }, 403)
  await f.request('tickets/' + t.id + '/dispatch', { version: t.version, botId: f.author.id, botRevision: 1 })
  await f.action(t, 'routing', input, 409)
  expect((await f.state(t)).status).toBe('manual')
  expect((await f.ticket(t)).status).toBe('queued')
})
