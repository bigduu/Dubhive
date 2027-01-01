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

test('a dispatcher can create and dispatch once to a named agent or workflow without automatic triage', async () => {
  await using f = await fixture()
  await f.configure()
  const bot = { botId: f.author.id, botRevision: f.author.revision }
  const flow = { workflowId: f.workflow.id, workflowRevision: f.workflow.revision }
  const input = { operationId: operation(), title: '校对', acceptance: '无错别字', assigneeId: null, dispatch: bot }
  const send = () => f.request('tickets', input)
  const [ticket, retry] = await Promise.all([send(), send()])
  expect(ticket).toMatchObject({ version: 2, status: 'queued', assigneeId: null })
  expect(retry).toEqual(ticket)
  await f.request('tickets', { ...input, dispatch: flow }, 409)
  const second = await f.create({ dispatch: flow })
  const board = await f.board()
  expect(board.tickets).toEqual([ticket, second])
  expect(board.routing).toEqual({})
  expect(board.triage).toEqual([])
  expect(board.assignments).toHaveLength(2)
  expect(board.assignments[0]).toMatchObject({ id: ticket.assignmentId, ticketId: ticket.id, ...bot })
  expect(board.assignments[1]).toMatchObject({ id: second.assignmentId, ticketId: second.id, workflow: { id: flow.workflowId } })
  expect(board.activity.map(e => [e.kind, e.actorId])).toEqual([
    ['created', f.person.id], ['dispatched', f.person.id], ['created', f.admin.id], ['dispatched', f.admin.id],
  ])
  expect(board.activity[1].body).toContain(f.author.name)
  expect(board.activity[3].body).toContain(f.workflow.name)
  await f.action(ticket, 'cancel', {})
  await f.restart()
  expect(await send()).toEqual(ticket)
  expect((await f.ticket(ticket)).status).toBe('backlog')
  expect((await f.poll()).id).toBe(second.assignmentId)
  await f.grant('reviewer')
  await f.request('tickets', input, 403)
})

test('invalid or blocked create-and-dispatch requests leave no ticket, activity or receipt', async () => {
  await using f = await fixture()
  await f.configure()
  const previous = await f.create({ assigneeId: f.admin.id })
  const bot = { botId: f.author.id, botRevision: 1 }
  const flow = { workflowId: f.workflow.id, workflowRevision: 1 }
  const input = { operationId: operation(), title: '校对', acceptance: '无错别字', dispatch: bot }
  const reject = (patch, status = 400) => f.post('tickets', { ...input, ...patch }, status)
  for (const dispatch of [null, false, [], {}, { botId: bot.botId }, { workflowId: flow.workflowId },
    { ...bot, botId: '' }, { ...flow, workflowId: ' ' + flow.workflowId }, { botId: bot.botId, workflowRevision: 1 },
    { ...bot, botRevision: '1' }, { ...flow, workflowRevision: 0 }, { ...bot, ...flow },
    { ...bot, runAt: null }, { ...flow, knowledgeIds: [] }, { ...bot, actor: f.person.id }]) {
    await reject({ dispatch })
  }
  await reject({ assigneeId: f.admin.id })
  await reject({ runAt: '2031-01-01T00:00:00Z' })
  await reject({ dispatch: { ...bot, botRevision: 2 } }, 409)
  await reject({ dispatch: { ...flow, workflowRevision: 2 } }, 409)
  await reject({ acceptance: '' }, 409)
  await reject({ dependencyIds: [previous.id] }, 409)
  const other = await f.owner.request('projects', { name: '其他' })
  await f.owner.project(other, 'tickets', input, 404)
  expect((await f.owner.board(other)).tickets).toEqual([])
  const pause = (paused, revision) => f.post('tickets/intake', { paused, revision, reason: '维护' })
  await pause(true, 0)
  await reject({}, 409)
  const board = await f.board()
  expect(board.tickets).toEqual([previous])
  expect(board.assignments).toEqual([])
  expect(board.activity).toHaveLength(1)
  expect(board.routing).toEqual({})
  await pause(false, 1)
  expect(await f.post('tickets', input)).toMatchObject({ number: 2, status: 'queued' })
})

test('auto routing to a Git workflow returns failed QA to the original development session before acceptance', async () => {
  await using f = await fixture()
  const base = 'a'.repeat(40)
  const clients = {}
  const steps = []
  for (const mode of ['write', 'read', 'test']) {
    const { code } = await f.post('pair')
    const { token, deviceId } = await connection(f.server).client('register', {
      code, name: mode, workspace: mode, harness: 'ACP',
      git: { repository: 'math', base, ...(mode === 'test' && { check: 'bun test' }) },
    })
    clients[mode] = connection(f.server, token).client
    const bot = await f.post('bots', { name: mode, deviceId, instructions: mode })
    steps.push({ name: mode, mode, botId: bot.id, botRevision: bot.revision, onFailure: mode === 'write' ? null : 0 })
  }
  const flow = await f.post('workflows', { name: 'Git 研发', steps, maxReworks: 1 })
  await f.configure({ targets: [{ kind: 'workflow', id: flow.id, revision: flow.revision }] })
  const t = await f.create({ title: '修复加法', acceptance: '回归测试通过' })
  const native = { sessions: true, nativeSessions: true }
  await (await f.claim(await f.poll(native), true)).finish('T1')
  expect(await f.state(t)).toMatchObject({ status: 'applied', target: { kind: 'workflow', id: flow.id } })

  async function deliver(mode, input, sourceId, { head = input, resume, check } = {}) {
    const client = clients[mode]
    const { job } = await client('poll', native)
    expect(job).toMatchObject({ nativeSessions: true, git: { mode, input, sourceId } })
    const key = { id: job.id, generation: job.generation, claimId: operation() }
    await client('start', { ...key, ...native })
    const sessionId = resume?.sessionId ?? operation()
    const running = { ...key, status: 'running', sessionId, sessionMode: resume ? 'loaded' : 'new', resumable: true }
    if (resume) {
      expect(job.thread).toEqual({ ...resume.thread, previousId: resume.id })
      expect(job.prompt).toContain('addition regression R-07')
      await client('report', { ...running, sessionId: operation() }, 409)
    }
    await client('report', running)
    const ref = mode === 'write' ? 'refs/heads/dubhive/' + job.git.runId + '/' + job.id : null
    // A positive summary must never mask a non-zero exit code.
    await client('report', { ...key, sessionId, status: 'completed', git: { head, ref, check }, summary: '核对通过' })
    return { id: job.id, thread: job.thread, sessionId }
  }
  const qa = (exitCode, output) => ({ check: { name: 'bun test', durationMs: 9, exitCode, output } })
  const red = 'b'.repeat(40), green = 'c'.repeat(40)
  const first = await deliver('write', base, null, { head: red })
  await deliver('read', red, first.id)
  await deliver('test', red, first.id, qa(1, 'addition regression R-07'))
  await f.action(await f.ticket(t), 'review', { decision: 'accept' }, 409)
  await f.restart()

  const repair = await deliver('write', red, first.id, { head: green, resume: first })
  await deliver('read', green, repair.id)
  await deliver('test', green, repair.id, qa(0, '1 pass'))
  await f.action(await f.ticket(t), 'review', { decision: 'accept' })
  const { assignments, tickets } = await f.board()
  expect(assignments.map(a => a.status)).toEqual([
    'handed_off', 'handed_off', 'returned', 'handed_off', 'handed_off', 'accepted',
  ])
  expect(assignments[3]).toMatchObject({ sessionMode: 'loaded', resumable: true, workflow: { reworks: 1 } })
  expect(tickets[0].status).toBe('accepted')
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

const categorization = { labelOptions: ['故障', '客户端', '文档'], autoPriority: true }
function classified(choice, overrides) {
  return JSON.stringify({ choice, reason: '客户端异常', labels: ['故障', '客户端'], priority: 'high', ...overrides })
}

test('automatic classification merges tags and fills priority before assigning a person, agent or workflow', async () => {
  await using f = await fixture()
  await f.configure(categorization)
  for (const choice of ['T1', 'T2', 'T3']) {
    const ticket = await f.create({ labels: ['人工标注', '故障'], priority: choice === 'T1' ? 'low' : 'none' })
    const agent = await f.claim(await f.poll())
    const summary = classified(choice)
    await agent.finish(summary)
    const updated = await f.ticket(ticket)
    const classification = { labels: ['人工标注', '故障', '客户端'], priority: choice === 'T1' ? 'low' : 'high' }
    expect(updated).toMatchObject({ ...classification, version: ticket.version + 1 })
    expect(await f.state(ticket)).toMatchObject({ status: 'applied', classification })
    const snapshot = await f.board()
    await agent.finish(summary)
    expect(await f.ticket(ticket)).toEqual(updated)
    expect((await f.board()).activity).toEqual(snapshot.activity)
    const deliveries = snapshot.assignments.filter(a => a.ticketId === ticket.id)
    if (choice === 'T1') {
      expect(updated.assigneeId).toBe(f.person.id)
      expect(deliveries).toHaveLength(0)
    } else {
      expect(updated.status).toBe('queued')
      expect(deliveries).toHaveLength(1)
      expect(deliveries[0]).toMatchObject({ botId: f.author.id, requirements: { priority: 'high' } })
      if (choice === 'T3') expect(deliveries[0].workflow.id).toBe(f.workflow.id)
      else expect(deliveries[0].workflow).toBeUndefined()
      await f.action(updated, 'cancel', {})
    }
    expect(await f.poll()).toBeNull()
  }
})

test('a suggestion previews the entire classification until a dispatcher accepts it, including after restart', async () => {
  await using f = await fixture()
  await f.configure({ ...categorization, mode: 'suggest' })
  const t = await f.create({ labels: ['已核实'] })
  const job = await f.poll()
  await (await f.claim(job)).finish(classified('T1'))
  await f.restart()
  const before = await f.ticket(t)
  expect(before).toMatchObject({ version: t.version, labels: ['已核实'], priority: 'none', assigneeId: null })
  const classification = { labels: ['已核实', '故障', '客户端'], priority: 'high' }
  const preview = { status: 'suggested', canApply: true, classification, target: { id: f.person.id } }
  expect(await f.state(t)).toMatchObject(preview)
  expect((await f.board()).triage.find(item => item.id === t.id).routing).toMatchObject(preview)
  const path = 'tickets/' + t.id + '/routing'
  const request = { operationId: operation(), version: t.version, decision: 'apply', runId: job.id }
  await f.request(path, request)
  const accepted = await f.ticket(t)
  expect(accepted).toMatchObject({ ...classification, assigneeId: f.person.id })
  await f.request(path, request)
  expect(await f.ticket(t)).toEqual(accepted)
  await f.request(path, { ...request, decision: 'classify' }, 409)
})

test('a blocked workflow cannot run, but a dispatcher may keep just the classification in the backlog', async () => {
  await using f = await fixture()
  await f.configure(categorization)
  const t = await f.create({ acceptance: '' })
  const job = await f.poll()
  await (await f.claim(job)).finish(classified('T3'))
  const classification = { labels: ['故障', '客户端'], priority: 'high' }
  expect(await f.state(t)).toMatchObject({ status: 'suggested', canApply: false, classification })
  await f.action(t, 'routing', { runId: job.id, decision: 'apply' }, 409)
  expect(await f.ticket(t)).toMatchObject({ labels: [], priority: 'none', version: t.version })
  const data = { operationId: operation(), decision: 'classify', runId: job.id }
  await f.action(t, 'routing', data)
  await f.action(t, 'routing', data)
  const saved = await f.ticket(t)
  expect(saved).toMatchObject({ ...classification, version: t.version + 1, status: 'backlog', assigneeId: null })
  const b = await f.board()
  expect(b.triage.find(row => row.id === t.id)).toMatchObject(classification)
  expect(b.assignments).toEqual([])
  expect(await f.poll()).toBeNull()
  await f.action(saved, 'routing', { decision: 'apply', runId: job.id }, 409)
})

test('an automatic manual decision can classify an unassigned ticket without invoking any target', async () => {
  await using f = await fixture()
  await f.configure(categorization)
  const t = await f.create()
  await (await f.claim(await f.poll())).finish(classified('manual'))
  expect(await f.ticket(t)).toMatchObject({ labels: ['故障', '客户端'], priority: 'high', status: 'backlog', assigneeId: null })
  expect((await f.board()).triage.map(row => row.id)).toContain(t.id)
  expect(await f.poll()).toBeNull()
})

test('classification rejects out-of-project labels and invalid priorities without partial saves or dispatch', async () => {
  await using f = await fixture()
  const other = await f.owner.request('projects', { name: '财务' })
  await f.owner.project(other, 'tickets', { operationId: operation(), title: '核对到账', labels: ['财务专用'] })
  await f.configure(categorization)
  for (const diff of [{ labels: ['故障', '财务专用'] }, { priority: 'highest' }, { labels: ['故障', '故障'] }]) {
    const t = await f.create({ labels: ['已有工单私有标签'] })
    const job = await f.poll()
    expect(job.prompt).not.toContain('财务专用')
    expect(job.prompt).not.toContain('已有工单私有标签')
    await (await f.claim(job)).finish(classified('T2', diff))
    expect((await f.state(t)).status).toBe('failed')
    expect(await f.ticket(t)).toMatchObject({ version: t.version, labels: ['已有工单私有标签'], priority: 'none', assigneeId: null })
    expect(await f.poll()).toBeNull()
  }
  expect((await f.board()).assignments).toEqual([])
})

test('takeover, manual edits and policy changes prevent a late classifier from writing any field', async () => {
  await using f = await fixture()
  await f.configure(categorization)
  for (const action of ['takeover', 'edit', 'configure']) {
    const t = await f.create()
    const job = await f.poll()
    const agent = await f.claim(job)
    if (action === 'takeover') await f.action(t, 'routing', { decision: 'takeover', runId: job.id })
    if (action === 'edit') await f.action(t, 'edit', { priority: 'urgent', labels: ['手动确认'] })
    if (action === 'configure') await f.configure({ revision: 1, labelOptions: ['文档'], autoPriority: false })
    const previous = await f.ticket(t)
    await agent.finish(classified('T3'))
    expect(await f.ticket(t)).toEqual(previous)
    expect((await f.state(t)).status).toBe('manual')
    expect(await f.poll()).toBeNull()
  }
  expect((await f.board()).assignments).toEqual([])
})

test('a dispatcher can narrow proposed tags and adjust only an unset priority when approving', async () => {
  await using f = await fixture()
  await f.configure({ ...categorization, mode: 'suggest' })
  const t = await f.create({ labels: ['人工添加'] })
  const job = await f.poll()
  await (await f.claim(job)).finish(classified('T1'))
  const proposal = { runId: job.id, decision: 'apply' }
  for (const labels of [['文档'], ['人工添加'], ['故障', '故障']]) {
    await f.action(t, 'routing', { ...proposal, adjustment: { labels, priority: 'medium' } }, 400)
  }
  expect(await f.ticket(t)).toMatchObject({ labels: ['人工添加'], priority: 'none', version: t.version, assigneeId: null })
  const adjustment = { labels: ['故障'], priority: 'medium' }
  await f.action(t, 'routing', { ...proposal, adjustment })
  const applied = { labels: ['人工添加', '故障'], priority: 'medium' }
  expect(await f.ticket(t)).toMatchObject({ ...applied, assigneeId: f.person.id, version: t.version + 1 })
  expect(await f.state(t)).toMatchObject({ status: 'applied', addedLabels: ['故障'], classification: applied })

  const fixed = await f.create({ labels: ['故障'], priority: 'low' })
  const second = await f.poll()
  await (await f.claim(second)).finish(classified('T1'))
  const decision = { runId: second.id, decision: 'apply' }
  await f.action(fixed, 'routing', { ...decision, adjustment: { labels: [], priority: 'urgent' } }, 400)
  await f.action(fixed, 'routing', { ...decision, adjustment: { labels: [] } })
  expect(await f.ticket(fixed)).toMatchObject({ labels: ['故障'], priority: 'low', assigneeId: f.person.id })

  const unranked = await f.create()
  const third = await f.poll()
  await (await f.claim(third)).finish(classified('T2'))
  await f.action(unranked, 'routing', { runId: third.id, decision: 'apply', adjustment: { priority: 'none' } })
  expect(await f.ticket(unranked)).toMatchObject({ labels: ['故障', '客户端'], priority: 'none', status: 'queued' })
  expect((await f.board()).assignments[0].requirements.priority).toBe('none')
})

test('reviewers cannot inspect or apply proposed classifications, and manual recommendations never auto-dispatch', async () => {
  await using f = await fixture()
  await f.configure({ ...categorization, mode: 'suggest' })
  const t = await f.create()
  const job = await f.poll()
  await (await f.claim(job)).finish(classified('manual'))
  const run = await f.state(t)
  expect(run).toMatchObject({ canClassify: true, canApply: false, status: 'suggested' })
  expect(run.target).toBeUndefined()
  const reviewer = connection(f.server)
  const user = await f.owner.request('users', credential('验收人'))
  await f.post('grants', { subjectType: 'user', subjectId: user.id, role: 'reviewer' })
  await reviewer.request('login', credential(user.name))
  const view = await reviewer.board(f.project)
  expect(view.routing).toEqual({})
  expect(JSON.stringify(view)).not.toContain('故障')
  const data = { runId: job.id, decision: 'classify' }
  await reviewer.project(f.project, 'tickets/' + t.id + '/routing',
    { ...data, version: t.version, operationId: operation() }, 403)
  expect(await f.ticket(t)).toMatchObject({ labels: [], priority: 'none', version: t.version })
  await f.action(t, 'routing', data)
  expect(await f.ticket(t)).toMatchObject({ labels: ['故障', '客户端'], priority: 'high', assigneeId: null })
  expect(await f.poll()).toBeNull()
})

test('the merged tag cap is checked before a proposed workflow can start', async () => {
  await using f = await fixture()
  await f.configure(categorization)
  const labels = Array.from({ length: 11 }, (_, i) => '已确认' + i)
  const ticket = await f.create({ labels })
  await (await f.claim(await f.poll())).finish(classified('T3'))
  expect(await f.ticket(ticket)).toMatchObject({ version: ticket.version, labels, priority: 'none', status: 'backlog' })
  expect((await f.state(ticket)).status).toBe('failed')
  expect((await f.board()).assignments).toEqual([])
})
