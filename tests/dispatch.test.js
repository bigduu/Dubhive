import { expect, setSystemTime, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function localServer() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-dispatch-'))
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
  await owner.request('setup', { name: '负责人', password: 'dispatch-test-only' })
  const project = await owner.request('projects', { name: '发布' })
  const { code } = await owner.project(project, 'pair', {})
  const { token, deviceId } = await connection(server).client('register', {
    code, name: '测试机', workspace: '桌面', harness: 'ACP',
  })
  const bot = await owner.project(project, 'bots', { name: '测试员', instructions: '核对版本', deviceId })
  const action = (ticket, verb, body, status) => owner.project(project,
    'tickets/' + ticket.id + '/' + verb, { version: ticket.version, ...body }, status)
  return {
    client: connection(server, token).client,
    board: () => owner.board(project),
    create: title => owner.project(project, 'tickets', { operationId: title, title, acceptance: '提供测试结果' }),
    dispatch: (ticket, operationId, options = {}, status) => action(ticket, 'dispatch',
      { operationId, botId: bot.id, botRevision: bot.revision, ...options }, status),
    action,
  }
}

const claim = ({ id, generation }) => ({ id, generation, claimId: crypto.randomUUID() })

test('cancelled reservations stay cancelled and only a new generation becomes due after restart', async () => {
  await using server = localServer()
  const { create, dispatch, action, board, client } = await fixture(server)
  const ticket = await create('检查发布包')
  const due = Date.now() + 60_000
  const schedule = { runAt: new Date(due).toISOString() }
  const first = await dispatch(ticket, 'reserve', schedule)
  const booked = (await board()).tickets[0]
  expect(booked.status).toBe('scheduled')
  await action(booked, 'triage', { operationId: 'scheduled-return', decision: 'return' }, 409)
  const cancel = () => action(booked, 'cancel', { operationId: 'cancel' })
  const returned = await cancel()
  expect(returned.status).toBe('backlog')
  const next = await dispatch(returned, 'reschedule', schedule)
  expect(next.generation).toBe(first.generation + 1)
  await server.restart()
  expect(await dispatch(ticket, 'reserve', schedule)).toEqual(first)
  expect(await cancel()).toEqual(returned)
  await dispatch(ticket, 'reserve', {}, 409)
  try {
    setSystemTime(due - 1)
    expect((await client('poll')).job).toBeNull()
    setSystemTime(due)
    const { job } = await client('poll')
    expect(job).toMatchObject({ id: next.id, generation: next.generation, started: false })
    expect((await client('poll')).job).toEqual(job)
    expect((await board()).assignments.map(a => a.status)).toEqual(['cancelled', 'queued'])
    setSystemTime(Date.parse(next.expiresAt))
    expect((await client('poll')).job).toBeNull()
    const expired = await board()
    expect(expired.assignments.map(a => a.status)).toEqual(['cancelled', 'failed'])
    expect(expired.tickets[0].status).toBe('backlog')
    expect(expired.triage.map(t => t.id)).toEqual([ticket.id])
  } finally {
    setSystemTime()
  }
})

test('one device holds the queue through an unknown run until its original session delivers', async () => {
  await using server = localServer()
  const { create, dispatch, action, board, client } = await fixture(server)
  const ticket = await create('第一项')
  const [first, replay] = await Promise.all([dispatch(ticket, 'first'), dispatch(ticket, 'first')])
  expect(replay).toEqual(first)
  const second = await dispatch(await create('第二项'), 'second')
  const key = claim(first)
  const later = claim(second)
  const poll = async () => (await client('poll')).job
  expect((await poll()).id).toBe(first.id)
  await client('start', later, 409)
  await client('start', { ...key, generation: key.generation + 1 }, 409)
  await client('start', key)
  const running = await board()
  expect(running.triage).toEqual([])
  await action(running.tickets[0], 'triage', { operationId: 'running-return', decision: 'return' }, 409)
  await server.restart()
  await client('start', key)
  await client('start', claim(first), 409)
  expect((await board()).tickets).toEqual(running.tickets)
  await action(running.tickets[0], 'cancel', { operationId: 'late-cancel' }, 409)
  const session = { ...key, status: 'running', sessionId: 'session-1' }
  await client('report', session)
  await client('report', session)
  await client('report', { ...session, sessionId: 'other' }, 409)
  const lost = { ...session, status: 'unknown', notice: '设备断开，原执行待核对' }
  await client('report', lost)
  const held = await board()
  expect(held.tickets.map(t => t.status)).toEqual(['unknown', 'queued'])
  await action(held.tickets[0], 'triage', { operationId: 'unknown-return', decision: 'return' }, 409)
  await server.restart()
  await client('report', lost)
  expect((await board()).tickets).toEqual(held.tickets)
  expect(await poll()).toMatchObject({ id: first.id, started: true })
  await client('start', key, 409)
  await client('start', later, 409)
  await client('report', { ...key, status: 'not_started', notice: '未执行' }, 409)
  const done = { ...session, status: 'completed', summary: '已完成首项检查' }
  await client('report', { ...done, sessionId: 'other' }, 409)
  await client('report', done)
  expect((await poll()).id).toBe(second.id)
  await client('start', later)
  const resumed = await board()
  expect(resumed.tickets.map(t => t.status)).toEqual(['review', 'running'])
  expect(resumed.assignments[0].summary).toBe(done.summary)
  await client('report', done)
  await client('report', { ...done, summary: '替换原交付' }, 409)
  expect((await board()).assignments).toEqual(resumed.assignments)
})

test('rework sends only feedback and a stale approval cannot accept the replacement delivery', async () => {
  await using server = localServer()
  const { create, dispatch, action, board, client } = await fixture(server)
  const review = (ticket, operationId, decision, note, status) =>
    action(ticket, 'review', { operationId, decision, note }, status)
  async function deliver(assignment, summary) {
    const key = claim(assignment)
    await client('start', key)
    const session = { ...key, sessionId: 'session-' + assignment.generation }
    await client('report', { ...session, status: 'running' })
    await client('report', { ...session, status: 'completed', summary })
    return (await board()).tickets[0]
  }
  const original = await dispatch(await create('发布核对'), 'draft')
  const privateText = '首轮私有交付 ABC-451'
  const prior = await deliver(original, privateText)
  const note = '补充 Windows 测试结果'
  const redo = () => review(prior, 'return', 'rework', note)
  const reopened = await redo()
  expect(reopened.status).toBe('backlog')
  expect((await board()).triage.map(t => t.id)).toEqual([reopened.id])
  const failed = await dispatch(reopened, 'second')
  await client('report', { ...claim(failed), status: 'not_started', notice: '执行端尚未登录' })
  const retry = await dispatch((await board()).tickets[0], 'retry')
  const { job } = await client('poll')
  expect(job).toMatchObject({ id: retry.id, generation: 3 })
  expect(job.prompt).toContain(note)
  expect(job.prompt).not.toContain(privateText)
  const latest = await deliver(retry, 'Windows 测试通过')
  await review(prior, 'stale', 'accept', '', 409)
  expect(await redo()).toEqual(reopened)
  expect((await board()).tickets[0]).toEqual(latest)
  const approve = () => review(latest, 'approve', 'accept', '核对通过')
  const accepted = await approve()
  expect(accepted.status).toBe('accepted')
  await server.restart()
  expect(await approve()).toEqual(accepted)
  await review(latest, 'approve', 'rework', '另一意见', 409)
  await review(latest, 'duplicate', 'accept', '核对通过', 409)
  const history = await board()
  expect(history.tickets).toEqual([accepted])
  expect(history.assignments.map(a => a.status)).toEqual(['rework', 'failed', 'accepted'])
  expect(history.assignments[0]).toMatchObject({ summary: privateText, note })
  expect(history.assignments[2]).toMatchObject({ summary: 'Windows 测试通过', reviewer: '负责人' })
  expect((await client('poll')).job).toBeNull()
})
