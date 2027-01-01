import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const native = { sessions: true, nativeSessions: true }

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
  const poll = async (sessions = true) => (await client('poll', sessions ? native : {})).job
  async function begin(job, sessionId, sessionMode = 'new', resumable = true) {
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    const sessions = !!job.nativeSessions
    if (job.thread?.previousId) {
      expect(await poll(false)).toBeNull()
      expect((await client('poll', { sessions: true })).job).toBeNull()
      await client('start', claim, 409)
      await client('start', { ...claim, sessions: true }, 409)
      await client('start', { ...claim, nativeSessions: true }, 409)
    }
    await client('start', { ...claim, ...(sessions && native) })
    const running = (mode, sid = sessionId, status) =>
      client('report', { ...claim, status: 'running', sessionMode: mode, sessionId: sid, ...(sessions && { resumable }) }, status)
    if (sessions) {
      await client('start', claim, 409)
      await client('start', { ...claim, sessions: true }, 409)
      expect((await client('poll', { sessions: true })).job).toBeNull()
      await client('report', { ...claim, status: 'running', sessionMode, sessionId }, 409)
      await running(undefined, sessionId, 409)
      await running('restored', sessionId, 409)
      await running(job.thread.previousId ? 'new' : 'loaded', sessionId, 409)
      if (job.thread.previousId) {
        await running('resumed', 'wrong-session', 409)
        await running('loaded', 'wrong-session', 409)
        if (!resumable) await running('loaded', sessionId, 409)
      }
    }
    await running(sessions ? sessionMode : undefined)
    await running(sessions ? sessionMode : undefined)
    if (sessions) {
      await running(sessionMode === 'loaded' ? 'resumed' : 'loaded', sessionId, 409)
      await client('report', { ...claim, status: 'running', sessionMode, sessionId, resumable: !resumable }, 409)
    }
    return (summary, git) => client('report', { ...claim, sessionId, status: 'completed', summary, git })
  }
  return {
    server, owner, project, bot, ref, ticket, route, send, post, poll, board, begin, client,
    async restart(seed) {
      await app.stop()
      if (seed) {
        const db = new Database(join(home, 'space.sqlite'))
        try { seed(db) } finally { db.close() }
      }
      app = start()
    },
    async [Symbol.asyncDispose]() {
      await app.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

test('only a dispatcher can continue a native session, with new input and no prior brief or knowledge replay', async () => {
  await using f = await fixture()
  const { post, send, ref, board, ticket, begin, poll, owner, project } = f
  const doc = await post('knowledge', { title: '规范', content: '保留表头' })
  const first = await send('dispatch', { ...ref, knowledgeIds: [doc.id] })
  const root = { id: first.id, previousId: null, ticketId: ticket.id, ...ref, runId: null, step: null }
  expect(first.thread).toEqual(root)
  const origin = await poll()
  expect(origin).toMatchObject({ thread: root, retainSession: true, nativeSessions: true })
  expect(origin.prompt).toContain('保留表头')
  await (await begin(origin, 'native-first'))('完成初稿')
  await post('knowledge', { ...doc, content: '无关的新版本' })
  const { assignments, tickets } = await board()
  expect(assignments[0]).toMatchObject({ sessionMode: 'new', resumable: true, canContinue: true })
  for (const key of ['sessionId', 'claimId', 'prompt', 'sessions', 'nativeSessions']) expect(assignments[0]).not.toHaveProperty(key)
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
  for (const text of [ticket.title, ticket.description, ticket.acceptance, doc.content, '完成初稿', '按步骤执行']) {
    expect(update.prompt).not.toContain(text)
  }
  expect(update.prompt).toContain(input.instruction)
  expect(update.prompt).not.toContain('无关的新版本')
  await (await begin(update, 'native-first', 'loaded'))('已添加示例')
  await send('review', { decision: 'rework', note: '处理空表' })
  await send('continue', { assignmentId: first.id, instruction: '旧交付' }, 409)
  await send('continue', { assignmentId: next.id, instruction: '再补测试' })
  const retry = await poll()
  expect(retry.thread).toEqual({ ...root, previousId: next.id })
  expect(retry.prompt).toContain('处理空表')
  expect(retry.prompt).not.toContain(input.instruction)
  await (await begin(retry, 'native-first', 'resumed'))('测试通过')
  await send('review', { decision: 'accept' })
  await send('continue', { assignmentId: retry.id, instruction: '重复请求' }, 409)
  const history = (await board()).assignments
  expect(history[1]).toMatchObject({ status: 'rework', note: '处理空表', instruction: input.instruction, sessionMode: 'loaded' })
  expect(history.some(a => a.canContinue)).toBe(false)
})

test('live-only sessions allow the same process, never native load, new sessions, or an old client retry', async () => {
  await using f = await fixture()
  const { send, ref, poll, board, begin, client } = f
  const first = await send('dispatch', ref)
  await (await begin(await poll(), 'live', 'new', false))('第一轮')
  expect((await board()).assignments[0]).toMatchObject({ resumable: false, canContinue: true })
  const second = await send('continue', { assignmentId: first.id, instruction: '修订' })
  await (await begin(await poll(), 'live', 'resumed', false))('第二轮')
  const third = await send('continue', { assignmentId: second.id, instruction: '再改一处' })
  const refusal = { id: third.id, generation: third.generation, claimId: crypto.randomUUID(), status: 'not_started',
    notice: '原会话进程已退出，请重新派工。' }
  await client('report', { ...refusal, sessions: true }, 409)
  await client('report', { ...refusal, ...native })
  expect((await board()).assignments.at(-1)).toMatchObject({ status: 'failed', notice: refusal.notice })
  expect((await board()).tickets[0].status).toBe('backlog')
})

test('a session-aware legacy first turn stays readable but its return path stops for human review', async () => {
  await using f = await fixture()
  const { post, send, ref, poll, board, begin, client } = f
  const flow = await post('workflows', { name: '校对流程', steps: [
    { ...ref, name: '撰写' }, { ...ref, name: '复核', onFailure: 0 },
  ] })
  await send('dispatch', { workflowId: flow.id, workflowRevision: flow.revision })
  const { job } = await client('poll', { sessions: true })
  expect(job.nativeSessions).toBeUndefined()
  const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
  await client('start', { ...claim, sessions: true })
  const running = { ...claim, sessionId: 'legacy-v1', sessionMode: 'new', status: 'running' }
  await client('report', { ...running, resumable: true }, 409)
  await client('report', running)
  await client('report', { ...running, status: 'completed', summary: '历史记录' })
  await (await begin(await poll(), 'reviewer'))('DUBHIVE_REWORK\n请修订')
  expect(await poll()).toBeNull()
  expect(await poll(false)).toBeNull()
  const { assignments } = await board()
  expect(assignments[0]).toMatchObject({ summary: '历史记录', sessionMode: 'new' })
  expect(assignments[0].resumable).toBeUndefined()
  expect(assignments.some(a => a.canContinue)).toBe(false)
  expect(assignments[1]).toMatchObject({ status: 'review', handoffStopped: true })
  expect(assignments[1].notice).toContain('旧版')
  await send('continue', { assignmentId: job.id, instruction: '请修订' }, 409)
})

test('upgrading preserves historical replays but retires any queued replay before a client can see it', async () => {
  await using f = await fixture()
  const { send, ref, poll, board, begin, client } = f
  const first = await send('dispatch', ref)
  await (await begin(await poll(), 'old'))('原交付')
  const second = await send('continue', { assignmentId: first.id, instruction: '修正' })
  await (await begin(await poll(), 'old', 'resumed'))('旧版修正')
  await send('continue', { assignmentId: second.id, instruction: '补充' })
  await f.restart(db => {
    db.exec(`UPDATE entities SET body=json_remove(body,'$.nativeSessions','$.resumable') WHERE kind='assignment';
      UPDATE entities SET body=json_set(body,'$.sessionMode','restored','$.sessionId','replayed')
      WHERE kind='assignment' AND json_extract(body,'$.sessionMode')='resumed'`)
  })
  expect(await poll()).toBeNull()
  expect((await client('poll', { sessions: true })).job).toBeNull()
  const { assignments, tickets } = await board()
  expect(assignments[1]).toMatchObject({ sessionMode: 'restored', summary: '旧版修正' })
  expect(assignments[1]).not.toHaveProperty('sessionId')
  expect(assignments[2]).toMatchObject({ status: 'failed' })
  expect(tickets[0].status).toBe('backlog')
  expect(assignments.some(a => a.canContinue)).toBe(false)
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
    if (reason) {
      expect(job.prompt).toContain(reason)
      expect(job.prompt).toContain(head)
      expect(job.prompt).not.toContain('开发交付')
      expect(job.prompt).not.toContain('按日期导出')
      if (char !== 'c') expect(job.prompt).not.toContain('修订格式')
    }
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
    await client('start', { ...claim, ...native })
    await post('bots', { ...bot, instructions: '新指引' })
    const stale = await poll()
    expect(stale).toMatchObject({ started: true, revoked: true, prompt: '' })
    expect(stale.thread).toBeUndefined()
    await client('report', { ...claim, status: 'running', sessionId: 'author', sessionMode: 'resumed', resumable: true }, 409)
    await client('report', { ...claim, status: 'not_started', notice: '绑定变化' })
    expect(await poll()).toBeNull()
  }
})

test('one ticket can move from a person to an agent and back without revealing prior deliveries or revising history', async () => {
  await using f = await fixture()
  const { send, ref, poll, begin, board } = f
  await send('submit', { summary: '首轮内部交付', source: '受限报告路径' })
  await send('review', { decision: 'rework', note: '补充边界情况' })
  const work = await send('dispatch', ref)
  const job = await poll()
  expect(job.prompt).toContain('补充边界情况')
  expect(job.prompt).not.toContain('首轮内部交付')
  expect(job.prompt).not.toContain('受限报告路径')
  await (await begin(job, 'mixed-native'))('已验证空文件')
  await send('review', { decision: 'rework', note: '需补充说明' })
  expect((await board()).assignments[1].canContinue).toBe(true)
  await send('edit', { acceptance: '包含大文件复现步骤' })
  await send('continue', { assignmentId: work.id, instruction: '补充' }, 409)
  const later = await send('submit', { summary: '人工补交完成' })
  expect(later).toMatchObject({ kind: 'human', generation: 3, requirements: { acceptance: '包含大文件复现步骤' } })
  await send('review', { decision: 'accept' })
  const history = (await board()).assignments
  expect(history[1].requirements.acceptance).toBe('支持空文件')
  expect(history.map(r => r.decision)).toEqual(['rework', 'rework', 'accept'])
  expect(history.some(r => r.canContinue)).toBe(false)
  expect(await poll()).toBeNull()
})
