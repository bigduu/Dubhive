import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

async function fixture(git = true) {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-review-'))
  let app = createServer({ home, port: 0 })
  const server = { get url() { return app.url } }
  const owner = connection(server)
  await owner.request('setup', { name: '项目负责人', password: crypto.randomUUID() })
  const project = await owner.request('projects', { name: '审核' })
  const post = (path, data, status) => owner.project(project, path, { operationId: crypto.randomUUID(), ...data }, status)
  const { code } = await post('pair')
  const { token, deviceId } = await connection(server).client('register', {
    code, name: '本机', workspace: '工作区', harness: 'ACP',
    ...(git && { git: { repository: 'source', base: 'a'.repeat(40), check: 'bun test' } }),
  })
  const bot = await post('bots', { name: '执行端', instructions: '按验收标准交付', deviceId })
  const ref = { botId: bot.id, botRevision: bot.revision }
  const flow = await post('workflows', { name: '人审流程', steps: [
    { ...ref, name: '开发', reviewRequired: true, mode: git ? 'write' : 'text' },
    { ...ref, name: 'QA', onFailure: 0, mode: git ? 'test' : 'text' },
  ] })
  const ticket = await post('tickets', { title: '导出', acceptance: '保留标题' })
  const route = 'tickets/' + ticket.id + '/'
  const board = () => owner.board(project)
  async function grant(role) {
    const credentials = { name: role, password: crypto.randomUUID() }
    const { id } = await owner.request('users', credentials)
    const actor = connection(server)
    await actor.request('login', credentials)
    await post('grants', { subjectType: 'user', subjectId: id, role })
    return { id, send: (name, data, status) => actor.project(project, route + name, data, status) }
  }
  const reviewer = await grant('reviewer')
  const dispatcher = await grant('dispatcher')
  const plan = { workflowId: flow.id, workflowRevision: flow.revision, version: 1, operationId: 'dispatch' }
  await dispatcher.send('dispatch', plan)
  const { client } = connection(server, token)
  const native = { sessions: true, nativeSessions: true }
  const poll = async () => (await client('poll', native)).job
  async function complete(job, letter, exitCode = 0) {
    const key = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await client('start', { ...key, ...native })
    const writing = !git || job.git.mode === 'write'
    const sessionId = writing ? '原开发会话' : job.id
    await client('report', { ...key, sessionId, status: 'running', sessionMode: job.thread.previousId ? 'loaded' : 'new', resumable: true })
    const head = letter.repeat(40)
    const receipt = { ...key, sessionId, status: 'completed', summary: '交付完成', ...(git && {
      git: writing ? { head, ref: 'refs/heads/dubhive/' + job.git.runId + '/' + job.id } :
        { head, ref: null, check: { name: 'bun test', exitCode, durationMs: 245, output: '验收测试' } },
    }) }
    await client('report', receipt)
    await client('report', receipt)
  }
  async function vote(decision, note) {
    const [row] = (await board()).tickets
    return { assignmentId: row.assignmentId, version: row.version, operationId: crypto.randomUUID(), decision, note }
  }
  return { post, poll, board, complete, vote, reviewer, dispatcher, bot, flow,
    async restart() { await app.stop(); app = createServer({ home, port: 0 }) },
    async [Symbol.asyncDispose]() { await app.stop(); rmSync(home, { recursive: true, force: true }) } }
}

test('each commit requires a new human review before QA, including native-session repairs', async () => {
  await using f = await fixture()
  const { board, poll, complete, vote, reviewer, dispatcher } = f
  const first = await poll()
  await complete(first, 'b')
  await f.restart()
  expect(await poll()).toBeNull()
  const pending = await board()
  expect(pending.reviews[0].pendingReview).toBe(true)
  expect(pending.workIndex[0].pendingReview).toBe(true)
  expect(pending.assignments[0]).toMatchObject({ pendingReview: true, status: 'review', outcome: 'pass' })
  expect(pending.assignments[0].canContinue).toBeUndefined()
  const approve = await vote('approve', '检查边界')
  await dispatcher.send('review', approve, 403)
  await dispatcher.send('continue', { ...approve, decision: undefined, note: undefined, instruction: '直接继续' }, 409)
  await reviewer.send('review', { ...approve, decision: 'accept' }, 409)
  await reviewer.send('review', { ...approve, assignmentId: 'wrong' }, 409)
  await reviewer.send('review', approve)
  await reviewer.send('review', approve)
  const qa = await poll()
  expect(qa.git).toMatchObject({ mode: 'test', input: 'b'.repeat(40), sourceId: first.id })
  expect(qa.prompt).toContain('检查边界')
  await complete(qa, 'b', 1)
  const fix = await poll()
  expect(fix.thread.previousId).toBe(first.id)
  expect(fix.prompt).toContain('验收测试')
  await complete(fix, 'c')
  expect(await poll()).toBeNull()
  await reviewer.send('review', { ...approve, operationId: 'stale' }, 409)
  await reviewer.send('review', await vote('approve'))
  const secondQA = await poll()
  expect(secondQA.git).toMatchObject({ input: 'c'.repeat(40), sourceId: fix.id })
  await complete(secondQA, 'c')
  const ready = await board()
  expect(ready.reviews[0].pendingReview).toBeUndefined()
  expect(ready.assignments.map(a => a.status)).toEqual(['handed_off', 'returned', 'handed_off', 'review'])
  await reviewer.send('review', await vote('accept'))
  expect((await board()).tickets[0].status).toBe('accepted')
})

test('reviewers can request a correction only in the approved, pinned workflow', async () => {
  await using f = await fixture(false)
  const { complete, vote, poll, reviewer, board, post, dispatcher } = f
  const job = await poll()
  await complete(job, 'b')
  await reviewer.send('review', await vote('return', ''), 400)
  await reviewer.send('review', await vote('return', '请补一行说明'))
  const fix = await poll()
  expect(fix.thread.previousId).toBe(job.id)
  expect(fix.prompt).toContain('请补一行说明')
  expect(fix.prompt).not.toContain('交付完成')
  expect(fix.instruction).toBeUndefined()
  await complete(fix, 'c')
  expect((await board()).assignments[1].workflow.reworks).toBe(0)
  const grant = { subjectType: 'user', subjectId: dispatcher.id }
  await post('grants', { ...grant, role: 'viewer' })
  await post('grants', { ...grant, role: 'dispatcher' })
  await reviewer.send('review', await vote('approve'), 409)
  expect(await poll()).toBeNull()
  await reviewer.send('review', await vote('rework', '重新安排'))
  expect((await board()).tickets[0].status).toBe('backlog')
})

test('changed bindings do not release pending handoffs and invalid checkpoints cannot be saved', async () => {
  await using f = await fixture()
  const { post, flow, bot, vote, complete, poll, board, reviewer } = f
  const [dev, qa] = flow.steps
  await post('workflows', { name: '错放', steps: [dev] }, 400)
  await post('workflows', { name: '类型', steps: [{ ...dev, reviewRequired: 'true' }, qa] }, 400)
  await complete(await poll(), 'b')
  await post('bots', { ...bot, instructions: '修订工作指令' })
  await reviewer.send('review', await vote('approve'), 409)
  expect((await board()).assignments[0].pendingReview).toBe(true)
  expect(await poll()).toBeNull()
})

test('re-enabling a workflow does not grant a suspended review permission to launch QA', async () => {
  await using f = await fixture()
  const { post, flow, vote, complete, poll, board, reviewer } = f
  await complete(await poll(), 'b')
  const disabled = await post('workflows', { id: flow.id, revision: flow.revision, disabled: true })
  await post('workflows', { ...flow, revision: disabled.revision })
  await reviewer.send('review', await vote('approve'), 409)
  expect((await board()).assignments[0]).toMatchObject({ pendingReview: true, handoffStopped: true })
  expect(await poll()).toBeNull()
})
