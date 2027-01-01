import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

async function fixture(git) {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-threads-'))
  const start = () => createServer({ home, port: 0 })
  let app = start()
  const server = { get url() { return app.url } }
  const owner = connection(server)
  await owner.request('setup', { name: '负责人', password: 'session-test-only' })
  const project = await owner.request('projects', { name: '导出' })
  const post = (path, data, status) => owner.project(project, path, { operationId: crypto.randomUUID(), ...data }, status)
  const board = () => owner.board(project)
  const { code } = await post('pair')
  const { token, deviceId } = await connection(server).client('register', {
    code, name: '本机', workspace: '工作区', harness: 'ACP', git,
  })
  const bot = await post('bots', { deviceId, name: '助手', instructions: '按步骤执行' })
  const ref = { botId: bot.id, botRevision: bot.revision }
  const { client } = connection(server, token)
  const ticket = await post('tickets', { title: '报表', description: '按日期导出', acceptance: '支持空文件' })
  const route = 'tickets/' + ticket.id + '/'
  const send = async (operation, data, status) =>
    post(route + operation, { version: (await board()).tickets[0].version, ...data }, status)
  const poll = async (sessions = true) => (await client('poll', { sessions })).job
  async function begin(job, sessionId, sessionMode = 'new') {
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    const sessions = !!job.thread
    if (job.thread?.previousId) {
      expect(await poll(false)).toBeNull()
      await client('start', claim, 409)
    }
    await client('start', { ...claim, sessions })
    const running = (mode, sid = sessionId, status) =>
      client('report', { ...claim, status: 'running', sessionMode: mode, sessionId: sid }, status)
    if (sessions) {
      await client('start', claim, 409)
      await running(undefined, sessionId, 409)
      await running(job.thread.previousId ? 'new' : 'restored', sessionId, 409)
      if (job.thread.previousId) await running('resumed', 'wrong-session', 409)
    }
    await running(sessions ? sessionMode : undefined)
    await running(sessions ? sessionMode : undefined)
    if (sessions) await running(sessionMode === 'restored' ? 'resumed' : 'restored', sessionId, 409)
    return (summary, git) => client('report', { ...claim, sessionId, status: 'completed', summary, git })
  }
  return {
    server, owner, project, bot, ref, ticket, route, send, post, poll, board, begin, client,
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

test('only a dispatcher can continue a delivered session with the original brief and pinned knowledge', async () => {
  await using f = await fixture()
  const { post, send, ref, board, ticket, begin, poll, owner, project } = f
  const doc = await post('knowledge', { title: '规范', content: '保留表头' })
  const first = await send('dispatch', { ...ref, knowledgeIds: [doc.id] })
  const root = { id: first.id, previousId: null, ticketId: ticket.id, ...ref, runId: null, step: null }
  expect(first.thread).toEqual(root)
  const origin = await poll()
  expect(origin).toMatchObject({ thread: root, retainSession: true })
  await (await begin(origin, 'native-first'))('完成初稿')
  await post('knowledge', { ...doc, content: '无关的新版本' })
  const { assignments, tickets } = await board()
  expect(assignments[0]).toMatchObject({ sessionMode: 'new', canContinue: true })
  for (const key of ['sessionId', 'claimId', 'prompt', 'sessions']) expect(assignments[0]).not.toHaveProperty(key)
  const input = { operationId: crypto.randomUUID(), version: tickets[0].version, assignmentId: first.id, instruction: '添加示例' }
  const login = { name: '验收人', password: 'review-test-only' }
  const user = await owner.request('users', login)
  const reviewer = connection(f.server)
  await reviewer.request('login', login)
  await post('grants', { subjectType: 'user', subjectId: user.id, role: 'reviewer' })
  expect((await reviewer.board(project)).assignments[0].canContinue).toBeUndefined()
  await reviewer.project(project, f.route + 'continue', input, 403)
  await send('continue', { ...input, version: 1 }, 409)
  await send('continue', { ...input, sessionId: 'invalid' }, 400)
  await send('continue', { ...input, instruction: ' ' }, 400)
  const next = await send('continue', input)
  await f.restart()
  expect(await send('continue', input)).toEqual(next)
  await send('continue', { ...input, instruction: '改写回执' }, 409)
  expect((await board()).assignments[0]).toMatchObject({ status: 'continued', summary: '完成初稿' })
  const update = await poll()
  expect(update).toMatchObject({ thread: { ...root, previousId: first.id }, instruction: input.instruction })
  expect(JSON.stringify(update)).not.toContain('native-first')
  expect(update.prompt).toContain(origin.prompt)
  expect(update.prompt).toContain(input.instruction)
  expect(update.prompt).not.toContain('无关的新版本')
  await (await begin(update, 'native-second', 'restored'))('已添加示例')
  await send('review', { decision: 'rework', note: '处理空表' })
  await send('continue', { assignmentId: first.id, instruction: '旧交付' }, 409)
  await send('continue', { assignmentId: next.id, instruction: '再补测试' })
  const retry = await poll()
  expect(retry.thread).toEqual({ ...root, previousId: next.id })
  expect(retry.prompt).toContain('处理空表')
  expect(retry.prompt).not.toContain(input.instruction)
  await (await begin(retry, 'native-second', 'resumed'))('测试通过')
  await send('review', { decision: 'accept' })
  await send('continue', { assignmentId: retry.id, instruction: '重复请求' }, 409)
  const history = (await board()).assignments
  expect(history[1]).toMatchObject({ status: 'rework', note: '处理空表', instruction: input.instruction, sessionMode: 'restored' })
  expect(history.some(a => a.canContinue)).toBe(false)
})

test('review and QA return to the last write of the exact run, preserving Git evidence and rework budget', async () => {
  await using f = await fixture({ repository: 'repo', base: 'a'.repeat(40), check: 'bun test' })
  const { post, send, ref, begin, poll, board } = f
  // All steps deliberately use one Bot and one device.
  const flow = await post('workflows', { name: '流程', maxReworks: 2, steps: ['write', 'read', 'test']
    .map((mode, i) => ({ name: mode, mode, ...ref, onFailure: i ? 0 : null })) })
  const plan = { workflowId: flow.id, workflowRevision: flow.revision }
  const first = await send('dispatch', plan)
  const run = first.workflow.runId
  let previousId = null
  let head = 'a'.repeat(40)
  async function write(char, reason) {
    const job = await poll()
    expect(job.thread).toEqual({ ...first.thread, previousId })
    expect(job.retainSession).toBe(true)
    expect(job.git).toMatchObject({ input: head, sourceId: previousId, mode: 'write', runId: run })
    if (reason) expect(job.prompt).toContain(reason)
    const complete = await begin(job, 'dev', previousId ? 'resumed' : 'new')
    previousId = job.id
    head = char.repeat(40)
    await complete('开发交付', { head, ref: 'refs/heads/dubhive/' + run + '/' + job.id })
  }
  async function verify(step, failed) {
    const job = await poll()
    expect(job.thread).toEqual({ ...first.thread, id: job.id, step })
    expect(job.retainSession).toBe(false)
    expect(job.git).toMatchObject({ input: head, sourceId: previousId })
    const complete = await begin(job, 'verify-' + step)
    const check = step === 2 ? { name: 'bun test', exitCode: Number(failed), durationMs: 3, output: 'QA-结果' } : undefined
    const report = () => complete(step === 1 && failed ? 'DUBHIVE_REWORK\n修订格式' : '已核对', { head, ref: null, check })
    await Promise.all([report(), report()])
    return job.id
  }
  await write('b')
  await verify(1, true)
  await f.restart()
  await write('c', '修订格式')
  await verify(1, false)
  await verify(2, true)
  await write('d', 'QA-结果')
  await verify(1, false)
  const qa = await verify(2, true)
  expect(await poll()).toBeNull()
  const { assignments } = await board()
  expect(assignments.filter(a => a.canContinue).map(a => a.id)).toEqual([previousId])
  await send('continue', { assignmentId: qa, instruction: '不可继续 QA' }, 409)
  await send('review', { decision: 'rework', note: '请修复回归' })
  const followUp = await send('continue', { assignmentId: previousId, instruction: '补充用例' })
  expect(followUp.workflow).toMatchObject({ runId: run, reworks: 2, index: 0, sequence: 8 })
  await write('e', '请修复回归')
  await verify(1, false)
  await verify(2, false)
  await send('review', { decision: 'rework', note: '另开一轮' })
  const fresh = await send('dispatch', plan)
  expect(fresh.thread).toEqual({ ...first.thread, id: fresh.id, runId: fresh.workflow.runId })
  expect(fresh.thread.runId).not.toBe(run)
  expect(fresh.git.sourceId).toBeNull()
})

test('a legacy job cannot be resumed and a change of Bot revision retires queued follow-ups', async () => {
  await using f = await fixture()
  const { send, post, board, poll, begin, ref, bot } = f
  await send('dispatch', ref)
  const legacy = await poll(false)
  expect(legacy.thread).toBeUndefined()
  await (await begin(legacy, 'old-client'))('旧版交付')
  await send('continue', { assignmentId: legacy.id, instruction: '再来一次' }, 409)
  await send('review', { decision: 'rework', note: '改用新版' })
  await send('dispatch', ref)
  const job = await poll()
  await (await begin(job, 'new-client'))('新版交付')
  await send('continue', { assignmentId: job.id, instruction: '继续' })
  await post('bots', { ...bot, instructions: '角色已变化' })
  expect(await poll()).toBeNull()
  expect((await board()).assignments.at(-1).status).toBe('failed')
})

test('text workflows resume only the configured step of this run and recheck the binding after claim', async () => {
  await using f = await fixture()
  const { send, post, ref, poll, begin, bot, client } = f
  const flow = await post('workflows', { name: '撰稿', steps: [
    { ...ref, name: '选题' }, { ...ref, name: '撰写' }, { ...ref, name: '校对', onFailure: 1 },
  ] })
  let previous
  for (const fail of [false, true]) {
    const first = await send('dispatch', { workflowId: flow.id, workflowRevision: flow.revision })
    const topic = await poll()
    expect(topic.retainSession).toBe(true)
    await (await begin(topic, 'topic'))('选题')
    const author = await poll()
    expect(author.retainSession).toBe(true)
    await (await begin(author, 'author'))('初稿')
    const proof = await poll()
    expect(proof.retainSession).toBe(false)
    await (await begin(proof, 'proof'))(fail ? 'DUBHIVE_REWORK\n增加示例' : '校对结束')
    if (!fail) {
      previous = author
      await send('review', { decision: 'rework', note: '重新选题' })
      continue
    }
    const job = await poll()
    expect(job.thread).toEqual({ ...author.thread, previousId: author.id })
    expect(job.thread.runId).toBe(first.workflow.runId)
    expect(job.thread.id).not.toBe(previous.thread.id)
    expect(job.prompt).toContain('增加示例')
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await client('start', { ...claim, sessions: true })
    await post('bots', { ...bot, instructions: '新指引' })
    const stale = await poll()
    expect(stale).toMatchObject({ started: true, revoked: true, prompt: '' })
    expect(stale.thread).toBeUndefined()
    await client('report', { ...claim, status: 'running', sessionId: 'author', sessionMode: 'resumed' }, 409)
    await client('report', { ...claim, status: 'not_started', notice: '绑定变化' })
    expect(await poll()).toBeNull()
  }
})
