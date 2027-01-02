import { expect, setSystemTime, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function localServer() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-stream-'))
  const app = createServer({ home, port: 0 })
  return {
    url: app.url,
    async [Symbol.asyncDispose]() {
      setSystemTime()
      await app.stop()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

async function subscribe(server, project, cookie, status = 200, query = '') {
  const cancel = new AbortController()
  const res = await fetch(server.url + '/api/events?project=' + project.id + query, {
    headers: { cookie, accept: 'text/event-stream' },
    signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(18000)]),
  })
  expect(res.status).toBe(status)
  if (status !== 200) {
    expect(Object.keys(await res.json())).toEqual(['error'])
    return
  }
  expect(res.headers.get('content-type')).toStartWith('text/event-stream')
  expect(res.headers.get('cache-control')).toBe('no-store')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  async function next() {
    while (!buffer.includes('\n\n')) {
      const { done, value } = await reader.read()
      if (done) return null
      buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n')
    }
    const end = buffer.indexOf('\n\n')
    const raw = buffer.slice(0, end)
    buffer = buffer.slice(end + 2)
    if (raw.startsWith(':')) return { event: 'heartbeat' }
    const [event, data] = raw.split('\n')
    return { event: event.slice(7), data: JSON.parse(data.slice(6)) }
  }
  return { next, [Symbol.dispose]: () => cancel.abort() }
}

async function accounts(server) {
  const owner = connection(server)
  await owner.request('setup', { name: '管理员', password: 'stream-test-only' })
  const login = { name: '成员', password: 'stream-test-only' }
  const person = await owner.request('users', login)
  async function session(action, cookie = '') {
    const res = await fetch(server.url + '/api/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(login),
    })
    expect(res.status).toBe(200)
    await res.json()
    return res.headers.get('set-cookie').split(';')[0]
  }
  const project = await owner.request('projects', { name: '研发' })
  const grant = role => owner.project(project, 'grants', { subjectType: 'user', subjectId: person.id, role })
  return { owner, person, grant, project, session, cookie: await session('login') }
}

async function dispatch(server, owner, project) {
  const { code } = await owner.project(project, 'pair', {})
  const { token, deviceId } = await connection(server).client('register', {
    code, name: '设备', workspace: '目录', harness: 'ACP',
  })
  const bot = await owner.project(project, 'bots', { deviceId, name: '助手', instructions: '内部指引' })
  const ticket = await owner.project(project, 'tickets', { operationId: 'add', title: '检查', acceptance: '验收清单' })
  const job = await owner.project(project, 'tickets/' + ticket.id + '/dispatch', {
    operationId: 'send', version: ticket.version, botId: bot.id, botRevision: bot.revision,
  })
  const { client } = connection(server, token)
  const binding = { id: job.id, generation: job.generation, claimId: 'private-claim', sessionId: 'private-session' }
  const events = [{ type: 'tool', name: 'read', status: 'in_progress', at: new Date().toISOString() }]
  return {
    async start() {
      await client('start', binding)
      await client('report', { ...binding, status: 'running' })
    },
    progress: (seq, preview, status) => client('progress', { ...binding, seq, events, preview }, status),
    complete: () => client('report', { ...binding, status: 'completed', summary: '交付正文' }),
    frame: (seq, preview) => ({ event: 'progress', data: [{
      id: job.id, ticketId: ticket.id, status: 'running', startedAt: expect.any(String),
      progress: { seq, events, preview, updatedAt: expect.any(String) },
    }] }),
  }
}

const empty = { event: 'progress', data: [] }
const change = { event: 'change', data: {} }
const revoked = { event: 'revoked', data: {} }

test('navigation streams get changes and revocations without receiving progress previews', async () => {
  await using server = localServer()
  const { owner, grant, project, cookie } = await accounts(server)
  await grant('viewer')
  const job = await dispatch(server, owner, project)
  await job.start()
  await job.progress(1, '仅供执行面板显示')
  await subscribe(server, project, cookie, 400, '&view=invalid')
  using stream = await subscribe(server, project, cookie, 200, '&view=changes')
  expect(await stream.next()).toEqual({ event:'heartbeat' })
  setSystemTime(Date.now() + 500)
  await job.progress(2, '仍然仅供执行面板显示')
  await owner.project(project, 'profile-field', { revision:1, field:'priority', value:'urgent' })
  expect(await stream.next()).toEqual(change)
  await grant(null)
  expect(await stream.next()).toEqual(revoked)
})

test('each stream projects only its running jobs and reconnects at the latest committed snapshot', async () => {
  await using server = localServer()
  const { owner, grant, project, cookie } = await accounts(server)
  const hidden = await owner.request('projects', { name: '未授权' })
  await grant('viewer')
  await subscribe(server, project, '', 401)
  await subscribe(server, hidden, cookie, 404)
  const mine = await dispatch(server, owner, project)
  const other = await dispatch(server, owner, hidden)
  {
    using stream = await subscribe(server, project, cookie)
    expect(await stream.next()).toEqual(empty)
    const edit = { revision: 1, field: 'priority', value: 'urgent' }
    await owner.project(hidden, 'profile-field', edit)
    await owner.project(project, 'profile-field', edit)
    expect(await stream.next()).toEqual(change)
    await owner.project(project, 'profile-field', edit, 409)
    await other.start()
    await other.progress(1, '另一个项目的内容')
    await mine.start()
    expect(await stream.next()).toEqual(change)
    expect(await stream.next()).toEqual(change)
    // A personal follow or read must not emit a project change ahead of the live progress frame.
    const [ticket] = (await owner.board(project)).tickets
    await owner.project(project, 'tickets/' + ticket.id + '/follow', { subscribed: true })
    await owner.project(project, 'tickets/' + ticket.id + '/read', { version: ticket.version })
    await mine.progress(1, '第一条')
    expect(await stream.next()).toEqual(mine.frame(1, '第一条'))
  }
  setSystemTime(Date.now() + 500)
  await mine.progress(2, '断开期间的进度')
  using resumed = await subscribe(server, project, cookie)
  expect(await resumed.next()).toEqual(mine.frame(2, '断开期间的进度'))
  await mine.progress(1, '过期的进度', 409)
  await mine.complete()
  expect(await resumed.next()).toEqual(change)
  await mine.progress(3, '迟到的进度', 409)
  using terminal = await subscribe(server, project, cookie)
  expect(await terminal.next()).toEqual(empty)
  const board = await owner.board(project)
  expect(board.ticketActions[board.tickets[0].id]).toMatchObject({ subscribed: true, unread: true })
  const [done] = board.assignments
  expect(done.status).toBe('review')
  expect(done.summary).toBe('交付正文')
  expect(done.progress).not.toHaveProperty('preview')
}, 12000)

test('loss of the final view grant closes the old stream even if access returns before the next event', async () => {
  await using server = localServer()
  const { owner, person, project, grant, cookie, session } = await accounts(server)
  const team = await owner.request('teams', { name: '开发组', memberIds: [person.id] })
  await owner.project(project, 'grants', { subjectType: 'team', subjectId: team.id, role: 'viewer' })
  await grant('reviewer')
  const job = await dispatch(server, owner, project)
  await job.start()
  await job.progress(1, '已完成一项')
  using stream = await subscribe(server, project, cookie)
  expect(await stream.next()).toEqual(job.frame(1, '已完成一项'))
  await grant(null)
  expect(await stream.next()).toEqual(change)
  await owner.request('teams', { ...team, memberIds: [] })
  await subscribe(server, project, cookie, 404)
  await grant('viewer')
  expect(await stream.next()).toEqual(revoked)
  expect(await stream.next()).toBeNull()

  using restored = await subscribe(server, project, cookie)
  expect(await restored.next()).toEqual(job.frame(1, '已完成一项'))
  await session('logout', cookie)
  expect(await restored.next()).toEqual(revoked)
  expect(await restored.next()).toBeNull()
  await subscribe(server, project, cookie, 401)
}, 12000)

test('an expired browser session cannot receive the next live update', async () => {
  await using server = localServer()
  const { owner, project, cookie, grant } = await accounts(server)
  await grant('viewer')
  const job = await dispatch(server, owner, project)
  using stream = await subscribe(server, project, cookie)
  expect(await stream.next()).toEqual(empty)
  await job.start()
  expect(await stream.next()).toEqual(change)
  expect(await stream.next()).toEqual(change)
  setSystemTime(Date.now() + 13 * 60 * 60 * 1000)
  await job.progress(1, '会话过期后的消息')
  expect(await stream.next()).toEqual(revoked)
  expect(await stream.next()).toBeNull()
  await subscribe(server, project, cookie, 401)
}, 12000)

test('idle subscriptions stay connected through a heartbeat and receive the next start', async () => {
  await using server = localServer()
  const { owner, project, cookie, grant } = await accounts(server)
  await grant('viewer')
  const job = await dispatch(server, owner, project)
  using stream = await subscribe(server, project, cookie)
  expect(await stream.next()).toEqual(empty)
  expect(await stream.next()).toEqual({ event: 'heartbeat' })
  await job.start()
  expect(await stream.next()).toEqual(change)
}, 20000)

test('a project guest receives delivery changes without the Client session or live tool trace', async () => {
  await using server = localServer()
  const { owner, project } = await accounts(server)
  const credentials = { name:'项目访客', password:'stream-test-only' }
  await owner.request('users',{...credentials,guest:true,projectId:project.id})
  const session = await fetch(server.url+'/api/login',{
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(credentials),
  })
  const cookie = session.headers.get('set-cookie').split(';')[0]
  const board = async () => (await fetch(server.url+'/api/board',{headers:{cookie}})).json()
  const run = await dispatch(server,owner,project)
  await run.start()
  await run.progress(1,'执行中隐藏资料')
  using stream = await subscribe(server,project,cookie)
  expect(await stream.next()).toEqual(empty)
  setSystemTime(Date.now() + 500)
  await run.progress(2,'更新隐藏资料')
  expect(JSON.stringify(await board())).not.toMatch(/隐藏资料|private-session|private-claim/)
  await run.complete()
  expect(await stream.next()).toEqual(change)
  const visible = await board()
  expect(visible.assignments[0].summary).toBe('交付正文')
  expect(JSON.stringify(visible)).not.toMatch(/隐藏资料|private-session|private-claim/)
})
