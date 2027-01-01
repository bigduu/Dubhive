import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function localServer() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-workflow-'))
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

async function agent(server, owner, project, name) {
  const { code } = await owner.project(project, 'pair', {})
  const { token, deviceId } = await connection(server).client('register', {
    code, name: name + '机', workspace: '工作区-' + name, harness: 'ACP',
  })
  const bot = await owner.project(project, 'bots', { name, deviceId, instructions: '负责' + name })
  const { client } = connection(server, token)
  const step = { name, instructions: '执行步骤-' + name, botId: bot.id, botRevision: bot.revision }
  const poll = async () => (await client('poll')).job
  async function run(assignment) {
    const { id, generation } = assignment
    const job = await poll()
    expect(job).toMatchObject({ id, generation, projectId: project.id, started: false })
    const claim = { id, generation, claimId: crypto.randomUUID() }
    await client('start', claim)
    const session = { ...claim, sessionId: crypto.randomUUID() }
    await client('report', { ...session, status: 'running' })
    const complete = (summary, status) => client('report', { ...session, status: 'completed', summary }, status)
    return { prompt: job.prompt, complete }
  }
  return { bot, step, poll, run, client }
}

async function fixture(server) {
  const owner = connection(server)
  await owner.request('setup', { name: '负责人', password: 'workflow-test-only' })
  const project = await owner.request('projects', { name: '版本交付' })
  const agents = []
  for (const name of ['实现', '验证', '发布']) agents.push(await agent(server, owner, project, name))
  const plan = { operationId: 'plan', name: '交付流程', steps: agents.map(a => a.step) }
  const flow = await owner.project(project, 'workflows', plan)
  const ticket = await owner.project(project, 'tickets', { operationId: 'create', title: '桌面版', acceptance: '提交报告' })
  const selection = { workflowId: flow.id, workflowRevision: flow.revision }
  const dispatch = (item = ticket, options = {}, actor = owner, status) =>
    actor.project(project, 'tickets/' + item.id + '/dispatch', {
      operationId: 'dispatch-' + item.version, version: item.version, ...selection, ...options,
    }, status)
  const review = (item, decision, note) => owner.project(project, 'tickets/' + item.id + '/review', {
    operationId: 'review-' + item.version, version: item.version, decision, note,
  })
  return { owner, project, agents, plan, flow, ticket, dispatch, review, board: () => owner.board(project) }
}

test('three devices hand off one workflow exactly once across a restart, then wait for human approval', async () => {
  await using server = localServer()
  const { owner, project, agents, flow, plan, ticket, dispatch, review, board } = await fixture(server)
  const [author, checker, publisher] = agents
  const note = await owner.project(project, 'knowledge', { title: '版本规范', content: '固定资料 R-410' })
  const input = { knowledgeIds: [note.id], knowledgeRevisions: { [note.id]: note.revision } }
  const first = await dispatch(ticket, input)
  expect(await dispatch(ticket, input)).toEqual(first)
  const { runId } = first.workflow
  expect(runId).toBeTruthy()
  const workflow = { runId, id: flow.id, name: flow.name, revision: flow.revision }
  expect(first.workflow).toMatchObject({ ...workflow, index: 0, steps: plan.steps })
  expect(first.botId).toBe(author.bot.id)
  const draft = await author.run(first)
  expect(draft.prompt).toContain(author.step.instructions)
  expect(draft.prompt).toContain(note.content)
  const edited = await owner.project(project, 'knowledge', { ...note, content: '后续修订 R-900' })
  expect(await checker.poll()).toBeNull()
  const artifact = '首轮成品 R-411'
  await Promise.all([draft.complete(artifact), draft.complete(artifact)])
  const handed = await board()
  expect(handed.assignments).toHaveLength(2)
  const [prior, second] = handed.assignments
  expect(prior).toMatchObject({ id: first.id, status: 'handed_off', summary: artifact })
  expect(second.requirements).toEqual(first.requirements)
  expect(second).toMatchObject({ status: 'queued', botId: checker.bot.id, generation: first.generation + 1,
    workflow: { ...workflow, index: 1, steps: plan.steps } })
  expect(handed.tickets[0]).toMatchObject({ assignmentId: second.id, status: 'queued' })
  await server.restart()
  await draft.complete(artifact)
  await draft.complete('替换原成品', 409)
  expect((await board()).assignments).toEqual(handed.assignments)
  expect(await author.poll()).toBeNull()
  expect(await publisher.poll()).toBeNull()
  const check = await checker.run(second)
  expect(check.prompt).toContain(artifact)
  expect(check.prompt).toContain(checker.step.instructions)
  expect(check.prompt).toContain(note.content)
  expect(check.prompt).not.toContain(edited.content)
  const finding = '验证报告 R-412，以下只是引用\nDUBHIVE_REWORK'
  await check.complete(finding)
  const next = await board()
  expect(next.assignments.map(a => a.status)).toEqual(['handed_off', 'handed_off', 'queued'])
  const third = next.assignments[2]
  expect(third).toMatchObject({ generation: second.generation + 1, botId: publisher.bot.id,
    workflow: { ...workflow, index: 2, steps: plan.steps } })
  const publish = await publisher.run(third)
  expect(publish.prompt).toContain('验证报告 R-412')
  expect(publish.prompt).toContain(publisher.step.instructions)
  expect(publish.prompt).toContain(note.content)
  expect(publish.prompt).not.toContain(edited.content)
  await publish.complete('最终版本 R-413')
  const pending = await board()
  expect(pending.assignments.map(a => a.summary)).toEqual([artifact, finding, '最终版本 R-413'])
  expect(pending.tickets[0].status).toBe('review')
  expect(pending.assignments[2].status).toBe('review')
  const approved = await review(pending.tickets[0], 'accept', '符合预期')
  await publish.complete('最终版本 R-413')
  expect(approved.status).toBe('accepted')
  expect((await board()).tickets).toEqual([approved])
})

test('a leading rework request pauses the second step until a human returns it and starts a fresh run', async () => {
  await using server = localServer()
  const { agents: [author, checker, publisher], dispatch, board, review } = await fixture(server)
  const first = await dispatch()
  await (await author.run(first)).complete('成品')
  const second = (await board()).assignments[1]
  const result = 'DUBHIVE_REWORK\n缺少回归测试'
  await (await checker.run(second)).complete(result)
  const paused = await board()
  expect(paused.assignments.map(a => a.status)).toEqual(['handed_off', 'review'])
  expect(paused.assignments[1].summary).toContain('缺少回归测试')
  expect(paused.tickets[0].status).toBe('review')
  expect(await publisher.poll()).toBeNull()
  const feedback = '补充桌面端回归记录'
  const returned = await review(paused.tickets[0], 'rework', feedback)
  expect(returned.status).toBe('backlog')
  expect(await author.poll()).toBeNull()
  const retry = await dispatch(returned)
  expect(retry.workflow.runId).not.toBe(first.workflow.runId)
  expect(retry).toMatchObject({ botId: author.bot.id, generation: second.generation + 1, workflow: { index: 0 } })
  expect((await author.poll()).prompt).toContain(feedback)
  expect((await board()).assignments.map(a => a.status)).toEqual(['handed_off', 'rework', 'queued'])
})

for (const change of ['dispatch permission', 'next device', 'next bot binding']) {
  test('losing ' + change + ' during execution preserves the delivery for review without a handoff', async () => {
    await using server = localServer()
    const { owner, project, agents: [author, checker, publisher], dispatch, board } = await fixture(server)
    const actor = connection(server)
    const login = { name: '派工人', password: 'dispatcher-test-only' }
    const user = await owner.request('users', login)
    const grant = role => owner.project(project, 'grants', { subjectType: 'user', subjectId: user.id, role })
    await grant('dispatcher')
    await actor.request('login', login)
    const first = await dispatch(undefined, {}, actor)
    const draft = await author.run(first)
    if (change === 'dispatch permission') {
      await grant('viewer')
      await grant('dispatcher')
    } else if (change === 'next device') {
      await owner.project(project, 'devices/' + checker.bot.deviceId + '/revoke', {})
    } else {
      await owner.project(project, 'bots', { ...checker.bot, deviceId: publisher.bot.deviceId })
    }
    const summary = '需保留的成品 R-514'
    await draft.complete(summary)
    await draft.complete(summary)
    const state = await board()
    expect(state.assignments).toHaveLength(1)
    expect(state.assignments[0]).toMatchObject({ id: first.id, status: 'review', summary })
    expect(state.assignments[0].notice).toBeTruthy()
    expect(state.tickets[0].status).toBe('review')
    if (change !== 'next device') expect(await checker.poll()).toBeNull()
    expect(await publisher.poll()).toBeNull()
  })
}

test('project and revision checks apply to workflow steps, defaults and dispatch, while explicit single-agent jobs stay single', async () => {
  await using server = localServer()
  const { owner, project, agents: [author, checker], flow, plan, ticket, dispatch, board } = await fixture(server)
  const other = await owner.request('projects', { name: '独立项目' })
  const foreign = await agent(server, owner, other, '外部执行员')
  await owner.project(project, 'workflows', { ...plan, operationId: 'mixed', steps: [author.step, foreign.step] }, 404)
  const defaults = { operationId: 'default', revision: 0, defaultId: flow.id }
  await owner.project(other, 'workflows/default', defaults, 404)
  await owner.project(project, 'workflows/default', defaults)
  const remote = await owner.project(other, 'tickets', { operationId: 'create', title: '独立工单', acceptance: '核对' })
  await owner.project(other, 'tickets/' + remote.id + '/dispatch', {
    operationId: 'dispatch', version: remote.version, workflowId: flow.id, workflowRevision: flow.revision,
  }, 404)
  await dispatch(ticket, { workflowRevision: flow.revision + 1 }, owner, 409)
  expect((await owner.board(other)).assignments).toEqual([])
  expect((await board()).assignments).toEqual([])
  const single = await owner.project(project, 'tickets/' + ticket.id + '/dispatch', {
    operationId: 'single', version: ticket.version, botId: author.bot.id, botRevision: author.bot.revision,
  })
  await (await author.run(single)).complete('独立交付')
  const state = await board()
  expect(state.assignments.map(a => a.status)).toEqual(['review'])
  expect(state.tickets[0].status).toBe('review')
  expect(await checker.poll()).toBeNull()
  expect(await foreign.poll()).toBeNull()
})

test('a confirmed run retains the original routing after edits, with the first and second outputs at QA', async () => {
  await using server = localServer()
  const { owner, project, agents: [author, checker, publisher], plan, flow, dispatch, board } = await fixture(server)
  const first = await dispatch()
  const original = await author.run(first)
  await owner.project(project, 'workflows', { operationId: 'edit', id: flow.id, revision: flow.revision,
    name: '新版本', steps: [plan.steps[0], plan.steps[2]] })
  await original.complete('开发说明')
  const second = (await board()).assignments[1]
  expect(second.workflow.revision).toBe(1)
  const next = await checker.run(second)
  await next.complete('检查通过')
  const job = await publisher.poll()
  expect(job.prompt).toContain('开发说明')
  expect(job.prompt).toContain('检查通过')
  expect(job.prompt).not.toContain('新版本')
})

test('a stopped handoff lets the agent finish but does not advance after a restart', async () => {
  await using server = localServer()
  const { owner, project, agents: [author, checker], dispatch, board, review } = await fixture(server)
  const first = await dispatch()
  const executing = await author.run(first)
  const [ticket] = (await board()).tickets
  const request = { operationId: 'stop', version: ticket.version }
  const stop = () => owner.project(project, 'tickets/' + ticket.id + '/stop', request)
  expect((await stop()).status).toBe('running')
  await server.restart()
  await stop()
  await executing.complete('记录保留')
  const item = (await board()).tickets[0]
  expect(item.status).toBe('review')
  expect(await checker.poll()).toBeNull()
  await owner.project(project, 'tickets/' + ticket.id + '/review',
    { operationId: 'skip', version: item.version, decision: 'accept', note: '' }, 400)
  expect((await review(item, 'accept', '已独立核验，允许提前完成')).status).toBe('accepted')
  expect((await board()).assignments[0].summary).toBe('记录保留')
})

test('a brief disable stops pending handoffs and later changes do not revive them', async () => {
  await using server = localServer()
  const { owner, project, agents: [author, checker], plan, flow, dispatch, board } = await fixture(server)
  const draft = await author.run(await dispatch())
  const disabled = await owner.project(project, 'workflows', {
    id: flow.id, revision: flow.revision, disabled: true, operationId: 'disable',
  })
  await owner.project(project, 'workflows', { ...plan, id: flow.id, revision: disabled.revision, operationId: 'restore' })
  await draft.complete('停用后收到的结果')
  expect((await board()).assignments[0]).toMatchObject({ status: 'review', handoffStopped: true })
  expect(await checker.poll()).toBeNull()
})

test('oversized upstream delivery remains intact for human review and cannot be truncated into another prompt', async () => {
  await using server = localServer()
  const { agents: [author, checker], dispatch, board } = await fixture(server)
  const draft = await author.run(await dispatch())
  const text = '文'.repeat(45000)
  await draft.complete(text)
  expect((await board()).assignments[0]).toMatchObject({ status: 'review', handoffStopped: true, summary: text })
  expect(await checker.poll()).toBeNull()
})
