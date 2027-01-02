import { expect, setSystemTime, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournal } from '../apps/cli/journal.js'
import { execute, setup } from '../apps/cli/service.js'
import { createServer } from '../apps/server/index.js'
import { progressReader } from '../apps/server/storage/assignment-index.js'
import { connection } from './http.js'

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'dubhive-progress-'))
  const home = join(root, 'server')
  let server = createServer({ home, port: 0 })
  return {
    root,
    get url() { return server.url },
    running(project) {
      using db = new Database(join(home, 'space.sqlite'), { readonly: true })
      return progressReader(db)(project.id)
    },
    async restart() {
      await server.stop()
      server = createServer({ home, port: 0 })
    },
    async [Symbol.asyncDispose]() {
      setSystemTime()
      await server.stop()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

const user = name => ({ name, password: 'live-progress-only' })

async function fixture(server) {
  const owner = connection(server)
  const member = connection(server)
  await owner.request('setup', user('管理员'))
  const person = await owner.request('users', user('执行人'))
  await member.request('login', user(person.name))
  const project = await owner.request('projects', { name: '项目' })
  const other = await owner.request('projects', { name: '其他' })
  const grant = role => owner.project(project, 'grants', { subjectType: 'user', subjectId: person.id, role })
  await grant('dispatcher')
  const pair = async (p = project) => (await owner.project(p, 'pair', {})).code
  async function register(p) {
    const { token, deviceId } = await connection(server).client('register', {
      code: await pair(p), name: '设备', workspace: '目录', harness: 'ACP',
    })
    return { deviceId, client: connection(server, token).client }
  }
  async function dispatch(deviceId) {
    const bot = await owner.project(project, 'bots', { deviceId, name: '执行员', instructions: '内部指引' })
    const ticket = await member.project(project, 'tickets', { operationId: 'add', title: '核对', acceptance: '清单' })
    return member.project(project, 'tickets/' + ticket.id + '/dispatch', {
      operationId: 'send', version: ticket.version, botId: bot.id, botRevision: bot.revision,
    })
  }
  const assignment = async () => (await owner.board(project)).assignments[0]
  return { owner, member, project, other, grant, pair, register, dispatch, assignment }
}

test('only the bound run publishes progress, snapshots are ordered across restart and never change ticket versions', async () => {
  await using server = workspace()
  const { owner, member, project, other, grant, register, dispatch, assignment } = await fixture(server)
  const { client, deviceId } = await register()
  const { id, generation, ticketId } = await dispatch(deviceId)
  const binding = { id, generation, claimId: 'claim', sessionId: 'session' }
  const events = [{ type: 'message', at: new Date().toISOString() }]
  const first = { ...binding, seq: 1, preview: '正在检查', events }
  await client('progress', first, 409)
  await client('start', binding)
  await client('progress', first, 409)
  await client('report', { ...binding, status: 'running' })
  const before = await owner.board(project)
  await connection(server).client('progress', first, 401)
  await (await register()).client('progress', first, 404)
  await (await register(other)).client('progress', first, 404)
  for (const change of [{ generation: 2 }, { claimId: 'other' }, { sessionId: 'other' }]) {
    await client('progress', { ...first, ...change }, 409)
  }
  for (const change of [
    { seq: 0 }, { preview: '文'.repeat(2001) }, { events: Array(13).fill(events[0]) },
    { events: [{ ...events[0], type: 'thought' }] }, { events: [{ ...events[0], rawInput: '输入' }] },
    { events: [{ ...events[0], type: 'tool', name: 'read secrets', status: 'completed' }] },
    { events: [{ ...events[0], at: '私人信息' }] }, { prompt: '不能传输' }, { status: 'not_started' },
  ]) await client('progress', { ...first, ...change }, 400)
  expect((await assignment()).progress).toBeUndefined()
  await client('progress', first)
  const saved = await assignment()
  expect(saved.progress).toEqual({ seq: 1, preview: first.preview, events, updatedAt: expect.any(String) })
  expect(saved.updatedAt).toBe(before.assignments[0].updatedAt)
  expect(server.running(project)).toEqual([{ id, ticketId, status: 'running', startedAt: saved.startedAt, progress: saved.progress }])
  expect(server.running(other)).toEqual([])
  expect(JSON.stringify(await owner.board(other))).not.toContain(first.preview)
  expect((await member.board(project)).assignments[0].progress).toEqual(saved.progress)
  await server.restart()
  await client('progress', first)
  expect(await assignment()).toEqual(saved)
  await client('progress', { ...first, preview: '替换' }, 409)
  const latest = { ...first, seq: 3, preview: '即将结束' }
  setSystemTime(Date.parse(saved.progress.updatedAt) + 1)
  await client('progress', latest, 429)
  setSystemTime(Date.parse(saved.progress.updatedAt) + 500)
  await client('progress', latest)
  await client('progress', { ...first, seq: 2 }, 409)
  expect((await owner.board(project)).tickets).toEqual(before.tickets)
  expect((await assignment()).progress.preview).toBe(latest.preview)
  await grant(null)
  await member.board(project, 404)
  await grant('viewer')
  await client('progress', { ...latest, seq: 4 }, 403)
  expect(server.running(project)).toEqual([])
  expect(await assignment()).toMatchObject({ status: 'unknown', progress: { seq: 3 } })
  await owner.project(project, 'devices/' + deviceId + '/revoke', {})
  await client('progress', { ...latest, seq: 5 }, 403)
  await client('report', { ...binding, status: 'completed', summary: '最终核对通过' })
  const done = await assignment()
  expect(done.status).toBe('review')
  expect(done.summary).toBe('最终核对通过')
  expect(done.progress.events).toEqual(events)
  expect(done.progress).not.toHaveProperty('preview')
})

async function waitForProgress(assignment, match) {
  const until = Date.now() + 5000
  while (Date.now() < until) {
    const item = await assignment()
    if (item.progress && match(item.progress)) return item.progress
    await Bun.sleep(50)
  }
  throw new Error('No live progress before delivery')
}

test('a scripted ACP agent streams visible activity through the CLI before the final receipt', async () => {
  await using server = workspace()
  const { pair, dispatch, assignment } = await fixture(server)
  const dir = join(server.root, 'workspace')
  const config = join(server.root, 'local.json')
  mkdirSync(dir)
  const mark = (file, value = '') => writeFileSync(join(dir, file), value)
  mark('mode', 'progress')
  mark('pause')
  writeFileSync(config, JSON.stringify({
    harness: { name: 'ACP', command: process.execPath, args: [join(import.meta.dir, 'client-peer.js')] },
  }))
  const journal = openJournal(join(server.root, 'client'))
  const controller = new AbortController()
  let run
  try {
    await setup(journal, { server: server.url, workspace: dir, code: await pair(), config })
    const profile = journal.profile()
    await dispatch(profile.deviceId)
    const { client } = connection(server, profile.token)
    const { job } = await client('poll')
    run = execute(journal, profile, job, controller.signal)
    const first = await waitForProgress(assignment, progress => progress.preview === '第一段公开文字')
    expect(first.events).toEqual([
      { type: 'tool', name: 'execute', status: 'in_progress', at: expect.any(String) },
      { type: 'tool', name: 'execute', status: 'completed', at: expect.any(String) },
      { type: 'message', at: expect.any(String) },
    ])
    expect((await assignment()).status).toBe('running')
    mark('resume')
    const latest = await waitForProgress(assignment, progress => progress.preview.endsWith('第299条内容'))
    expect(latest.seq).toBeGreaterThan(first.seq)
    expect(latest.seq - first.seq).toBeLessThan(5)
    expect([...latest.preview]).toHaveLength(2000)
    expect(latest.preview.isWellFormed()).toBe(true)
    expect(latest.events).toHaveLength(12)
    expect(latest.events.at(-1).type).toBe('message')
    mark('finish')
    await run
    const done = await assignment()
    expect(done.status).toBe('review')
    expect(done.progress).not.toHaveProperty('preview')
    expect(done.summary).toStartWith('第一段公开文字')
    expect(done.summary).toContain('第二行 ' + done.sessionId)
    expect(JSON.stringify(done)).not.toMatch(/private|other session/)
    const { id, generation, claimId, sessionId } = journal.claim(job)
    await client('progress', { id, generation, claimId, sessionId, ...latest }, 409)
  } finally {
    controller.abort()
    await run
    journal.close()
  }
}, 15000)
