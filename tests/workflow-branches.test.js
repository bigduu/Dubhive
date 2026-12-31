import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const repo = { repository: 'test-repo', base: 'a'.repeat(40) }
const initial = { sourceId: null, input: repo.base }
const check = (exitCode, output) => ({ name: 'bun test', exitCode, durationMs: 43, output })

function localServer() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-branches-'))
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

async function fixture(server) {
  const owner = connection(server)
  await owner.request('setup', { name: '负责人', password: 'branches-test-only' })
  const project = await owner.request('projects', { name: '发布' })
  const post = (path, data, status) => owner.project(project, path, data, status)
  const ticket = await post('tickets', { operationId: 'ticket', title: '导出', acceptance: '附检查结果' })
  const route = 'tickets/' + ticket.id + '/'
  const board = () => owner.board(project)
  async function agent(name, mode, onFailure, config = {}) {
    const { code } = await post('pair', {})
    const git = mode && { ...repo, check: mode === 'test' ? 'bun test' : null, ...config }
    const { deviceId, token } = await connection(server).client('register', {
      code, name, workspace: '目录-' + name, harness: 'ACP', git,
    })
    const bot = await post('bots', { name, deviceId, instructions: '执行' + name })
    const step = { name, botId: bot.id, botRevision: bot.revision, mode, onFailure }
    const { client } = connection(server, token)
    const poll = async () => (await client('poll')).job
    async function run(runId, source = initial) {
      const job = await poll()
      expect(job).toBeTruthy()
      if (mode) expect(job.git).toMatchObject({ ...repo, runId, mode, ...source })
      else expect(job.git == null).toBe(true)
      const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
      await client('start', claim)
      const session = { ...claim, sessionId: crypto.randomUUID() }
      await client('report', { ...session, status: 'running' })
      const complete = (summary, git, status) =>
        client('report', { ...session, status: 'completed', summary, git }, status)
      const ref = 'refs/heads/dubhive/' + runId + '/' + job.id
      return { job, complete, ref }
    }
    return { deviceId, step, poll, run }
  }
  const save = (steps, maxReworks, status) =>
    post('workflows', { operationId: crypto.randomUUID(), name: '交付流程', steps, maxReworks }, status)
  async function dispatch(agents, maxReworks, actor = owner) {
    const flow = await save(agents.map(agent => agent.step), maxReworks)
    const first = await actor.project(project, route + 'dispatch', {
      operationId: 'dispatch', version: ticket.version, workflowId: flow.id, workflowRevision: flow.revision,
    })
    return first.workflow.runId
  }
  return { owner, project, post, board, route, agent, save, dispatch }
}

async function write(author, runId, source, head, feedback) {
  const { job, ref, complete } = await author.run(runId, source)
  if (feedback) expect(job.prompt).toContain(feedback)
  await complete('提交 ' + head, { head, ref })
  return { input: head, sourceId: job.id }
}

test('review feedback and a failed check both return to development, preserving the latest write across restarts', async () => {
  await using server = localServer()
  const { agent, dispatch, board } = await fixture(server)
  const dev = await agent('开发', 'write')
  const review = await agent('审查', 'read', 0)
  const qa = await agent('验证', 'test', 0)
  const runId = await dispatch([dev, review, qa])
  const first = await write(dev, runId, initial, 'b'.repeat(40))
  const auditor = await review.run(runId, first)
  const request = () => auditor.complete('DUBHIVE_REWORK\n修复导出格式 E-21', { head: first.input, ref: null })
  await Promise.all([request(), request()])
  expect(await qa.poll()).toBeNull()
  await server.restart()
  await request()
  const second = await write(dev, runId, first, 'c'.repeat(40), '修复导出格式 E-21')
  await (await review.run(runId, second)).complete('审查通过', { head: second.input, ref: null })
  const failed = await qa.run(runId, second)
  const evidence = { head: second.input, ref: null, check: check(1, 'export.test.js E-22') }
  const report = () => failed.complete('测试执行结束', evidence)
  await report()
  await server.restart()
  await report()
  const third = await write(dev, runId, second, 'd'.repeat(40), evidence.check.output)
  await (await review.run(runId, third)).complete('核对通过', { head: third.input, ref: null })
  const passed = await qa.run(runId, third)
  await passed.complete('验证通过', { head: third.input, ref: null, check: check(0, 'ok') })
  const { tickets, assignments } = await board()
  expect(tickets[0].status).toBe('review')
  expect(assignments.map(a => a.generation)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(assignments.map(a => a.workflow.index)).toEqual([0, 1, 0, 1, 2, 0, 1, 2])
  expect(assignments.map(a => a.workflow.reworks)).toEqual([0, 0, 1, 1, 1, 2, 2, 2])
  expect(assignments.every(a => a.workflow.runId === runId)).toBe(true)
  expect(assignments.map(a => a.status)).toEqual([
    'handed_off', 'returned', 'handed_off', 'handed_off', 'returned', 'handed_off', 'handed_off', 'review',
  ])
  expect(assignments.at(-1).handoffStopped).not.toBe(true)
  expect(await dev.poll()).toBeNull()
})

test('a third unsuccessful QA check exhausts the default budget without queuing another write', async () => {
  await using server = localServer()
  const { agent, dispatch, board, post, route } = await fixture(server)
  const dev = await agent('开发', 'write')
  const qa = await agent('测试', 'test', 0)
  const runId = await dispatch([dev, qa])
  let source = initial
  for (const digit of ['b', 'c', 'd']) {
    source = await write(dev, runId, source, digit.repeat(40))
    const tester = await qa.run(runId, source)
    await tester.complete('测试结束', { head: source.input, ref: null, check: check(1, 'failure-' + digit) })
  }
  const { assignments, tickets } = await board()
  expect(assignments.map(a => a.status)).toEqual(['handed_off', 'returned', 'handed_off', 'returned', 'handed_off', 'review'])
  expect(assignments.at(-1)).toMatchObject({ handoffStopped: true, workflow: { runId, reworks: 2 } })
  const review = { operationId: 'decision', version: tickets[0].version, note: '需处理剩余失败用例' }
  await post(route + 'review', { ...review, decision: 'accept' }, 409)
  await post(route + 'review', { ...review, decision: 'rework' })
  expect((await board()).tickets[0].status).toBe('backlog')
  expect(tickets[0].status).toBe('review')
  expect(await dev.poll()).toBeNull()
})

test('a text-only workflow returns to the configured earlier step and stops at its rework budget', async () => {
  await using server = localServer()
  const { agent, dispatch, board } = await fixture(server)
  const plan = await agent('提纲')
  const draft = await agent('初稿')
  const proof = await agent('校对', undefined, 1)
  const runId = await dispatch([plan, draft, proof], 1)
  await (await plan.run(runId)).complete('提纲完成')
  for (const attempt of [1, 2]) {
    const writer = await draft.run(runId)
    if (attempt === 2) expect(writer.job.prompt).toContain('引文待核验')
    await writer.complete('第 ' + attempt + ' 版')
    const editor = await proof.run(runId)
    await editor.complete('DUBHIVE_REWORK\n引文待核验')
  }
  const { assignments, tickets } = await board()
  expect(assignments.map(a => a.workflow.index)).toEqual([0, 1, 2, 1, 2])
  expect(assignments.at(-1)).toMatchObject({ handoffStopped: true, status: 'review', workflow: { runId, reworks: 1 } })
  expect(tickets[0].status).toBe('review')
  expect(await draft.poll()).toBeNull()
  expect(await plan.poll()).toBeNull()
})

test('only the write step supplies a new head and QA must report its registered check on that same input', async () => {
  await using server = localServer()
  const { agent, dispatch, board } = await fixture(server)
  const dev = await agent('开发', 'write')
  const review = await agent('审查', 'read')
  const qa = await agent('验证', 'test')
  const runId = await dispatch([dev, review, qa])
  const writer = await dev.run(runId)
  const head = 'b'.repeat(40)
  const other = 'c'.repeat(40)
  const source = { input: head, sourceId: writer.job.id }
  await writer.complete('开发交付', undefined, 400)
  await writer.complete('开发交付', { head, ref: writer.ref })
  await writer.complete('开发交付', { head: other, ref: writer.ref }, 409)
  const reader = await review.run(runId, source)
  await reader.complete('已核对', { head: other, ref: null }, 409)
  expect(await qa.poll()).toBeNull()
  await reader.complete('已核对', { head, ref: null })
  const tester = await qa.run(runId, source)
  const proof = check(0, 'pass')
  await tester.complete('测试结果', { head, ref: null }, 400)
  await tester.complete('测试结果', { head: other, ref: null, check: proof }, 409)
  await tester.complete('测试结果', { head, ref: null, check: { ...proof, exitCode: 256 } }, 400)
  expect((await board()).tickets[0].status).toBe('running')
  await tester.complete('测试结果', { head, ref: null, check: proof })
  await tester.complete('测试结果', { head, ref: null, check: check(1, 'fail') }, 409)
  expect((await board()).tickets[0].status).toBe('review')
})

test('incompatible repositories, absent checks and invalid failure routes cannot be scheduled', async () => {
  await using server = localServer()
  const { agent, save, board, post, route } = await fixture(server)
  const dev = await agent('开发', 'write')
  const reader = await agent('复核', 'read')
  const plain = await agent('文档')
  const other = await agent('另一仓库', 'read', 0, { repository: 'another-repo' })
  const unconfigured = await agent('未注册检查', 'test', 0, { check: null })
  const qa = await agent('验证', 'test', 0)
  await post(route + 'dispatch', { operationId: 'direct', version: (await board()).tickets[0].version,
    botId: dev.step.botId, botRevision: dev.step.botRevision, mode: 'write' }, 409)
  const old = await agent('旧基准', 'read', 0, { base: 'f'.repeat(40) })
  await save([dev.step, old.step], 1, 409)
  await save([dev.step, other.step], 1, 409)
  await save([dev.step, unconfigured.step], 1, 409)
  await save([{ ...plain.step, mode: 'write' }], 1, 409)
  await save([{ ...dev.step, mode: 'text' }], 1, 409)
  await save([{ ...qa.step, onFailure: null }], 1, 400)
  await save([dev.step, plain.step], 1, 400)
  await save([dev.step, reader.step, { ...qa.step, onFailure: 1 }], 1, 400)
  for (const onFailure of [-1, 1, 2]) await save([dev.step, { ...qa.step, onFailure }], 1, 400)
  for (const count of [0, 6]) await save([dev.step, qa.step], count, 400)
  expect((await board()).assignments).toEqual([])
})

for (const reason of ['manual stop', 'dispatch permission loss']) {
  test(reason + ' prevents a failing QA step from automatically restarting development', async () => {
    await using server = localServer()
    const { owner, project, post, route, agent, dispatch, board } = await fixture(server)
    const login = { name: '派工人', password: 'dispatcher-test-only' }
    const user = await owner.request('users', login)
    const actor = connection(server)
    await actor.request('login', login)
    const grant = role => post('grants', { subjectType: 'user', subjectId: user.id, role })
    await grant('dispatcher')
    const dev = await agent('开发', 'write')
    const qa = await agent('验证', 'test', 0)
    const runId = await dispatch([dev, qa], 2, actor)
    const source = await write(dev, runId, initial, 'b'.repeat(40))
    const current = await qa.run(runId, source)
    if (reason === 'manual stop') {
      const [ticket] = (await board()).tickets
      await post(route + 'stop', { operationId: 'stop', version: ticket.version })
    } else {
      await grant('viewer')
      await grant('dispatcher')
    }
    await server.restart()
    await current.complete('测试失败', { head: source.input, ref: null, check: check(2, 'fail') })
    const { tickets, assignments } = await board()
    expect(tickets[0].status).toBe('review')
    expect(assignments).toHaveLength(2)
    expect(assignments[1]).toMatchObject({ handoffStopped: true, status: 'review', summary: '测试失败' })
    expect(await dev.poll()).toBeNull()
  })
}
