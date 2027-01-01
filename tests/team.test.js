import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from '../apps/server/index.js'
import { clientEndpoint } from '../apps/server/client-endpoint.js'
import { connection } from './http.js'

const password = 'a temporary password'
const cleanup = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-team-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const teamUrl = 'https://127.0.0.1:0', teamBind = '127.0.0.1'
  const { tls } = clientEndpoint(home, teamUrl, teamBind)
  const options = { home, port: 0, teamUrl, teamBind, teamCert: join(home, 'test.crt'), teamKey: join(home, 'test.key') }
  writeFileSync(options.teamCert, tls.cert)
  writeFileSync(options.teamKey, tls.key, { mode: 0o600 })
  const server = createServer({ ...options, clientPort: 0 })
  cleanup.push(() => server.stop())
  const local = connection(server)
  const send = (path, data, cookie = '', headers = {}) => fetch(server.teamUrl + path, {
    method: data ? 'POST' : 'GET', body: data && JSON.stringify(data), tls: { ca: tls.cert },
    headers: { cookie, 'content-type': 'application/json', ...(data && { origin: server.teamUrl }), ...headers },
    signal: AbortSignal.timeout(8000),
  })
  async function api(path, data, cookie, status = 200) {
    const reply = await send('/api/' + path, data, cookie)
    const body = await reply.json()
    expect(reply.status, path + ' ' + (body.error || '')).toBe(status)
    const header = reply.headers.get('set-cookie')
    return { body, header, cookie: header?.split(';')[0] }
  }
  return { server, send, api, options, local }
}

test('opt-in team HTTPS enforces the exact origin, local bootstrap and separate device routes', async () => {
  const { server, options, api, local, send } = fixture()
  expect(server.teamUrl).toStartWith('https://127.0.0.1:')
  for (const bad of ['http://host', 'https://user@host', 'https://127.0.0.1/#test', 'https://other.host:0']) {
    expect(() => createServer({ ...options, teamUrl: bad })).toThrow()
  }
  expect(() => createServer({ ...options, teamKey: '' })).toThrow()
  const credentials = { name: '空间管理员', password }
  expect((await send('/')).status).toBe(200)
  expect((await send('/api/board', null, '', { host: 'host.invalid' })).status).toBe(403)
  expect((await send('/api/login', credentials, '', { origin: 'https://other.invalid' })).status).toBe(403)
  expect((await send('/api/login', credentials, '', { origin: '' })).status).toBe(403)
  expect((await api('board')).body).toMatchObject({ setup: false, localSetupRequired: true })
  await api('setup', credentials, null, 403)
  await api('client/register', {}, null, 404)
  expect((await fetch(server.clientUrl + '/api/board')).status).toBe(404)
  await local.request('setup', credentials)
  const auth = await api('login', credentials)
  expect(auth.header).toMatch(/^__Host-.*; Secure/)
  expect(auth.header).toContain('HttpOnly')
  expect((await api('board', null, auth.cookie)).body.user.admin).toBe(true)
  const localCopy = await fetch(server.url + '/api/board', { headers: { cookie: auth.cookie } })
  expect((await localCopy.json()).user).toBeNull()
  const project = await local.request('projects', { name: '私有项目' })
  const { body } = await api('projects/' + project.id + '/pair', {}, auth.cookie)
  expect(body.localConnectCommand).toContain(server.url)
  expect(body.localConnectCommand).not.toContain(server.teamUrl)
}, 15000)

test('failed team sign-ins are bounded separately from local administration', async () => {
  const { local, api } = fixture()
  const account = { name: '空间管理员', password }
  await local.request('setup', account)
  for (let i = 0; i < 12; i++) await api('login', { ...account, password: 'bad' }, null, 400)
  await api('login', account, null, 429)
  expect((await local.request('login', account)).admin).toBe(true)
}, 15000)

test('invitations are scoped, expiring, revocable and single-use even across parallel redemption', async () => {
  const { api, local, server, options, send } = fixture()
  const admin = await local.request('setup', { name: '管理员', password })
  const project = await local.request('projects', { name: '产品' })
  const team = await local.request('teams', { name: '审阅组', memberIds: [] })
  await local.project(project, 'grants', { subjectType: 'team', subjectId: team.id, role: 'reviewer' })
  const scope = { projectId: project.id, role: 'dispatcher', teamId: team.id }
  await local.request('invitations', { ...scope, role: 'owner' }, 400)
  const invite = await local.request('invitations', scope)
  expect(invite.url).toBe(server.teamUrl + '/#invite=' + invite.code)
  expect(JSON.stringify(await local.board())).not.toContain(invite.code)
  const responses = await Promise.all(['甲', '乙'].map(name =>
    send('/api/invitations/accept', { name, password, code: invite.code })))
  expect(responses.map(r => r.status).sort()).toEqual([200, 409])
  const accepted = responses.find(r => r.ok)
  const joined = { body: await accepted.json(), cookie: accepted.headers.get('set-cookie').split(';')[0] }
  expect(joined.body.admin).toBe(false)
  const { body } = await api('board', null, joined.cookie)
  expect(body.permissions).toEqual(['view', 'dispatch', 'review'])
  expect(body.invitations).toBeUndefined()
  await api('invitations', {}, joined.cookie, 403)
  await api('invitations/accept', { code: invite.code, name: '重复', password }, null, 409)
  const pending = await local.request('invitations', {})
  await local.request('invitations/' + pending.id + '/revoke', {})
  await api('invitations/accept', { code: pending.code, name: '过期', password }, null, 409)
  const expired = await local.request('invitations', {})
  const db = new Database(join(options.home, 'space.sqlite'))
  db.run('UPDATE access_codes SET expiresAt=0')
  db.close()
  await api('invitations/accept', { code: expired.code, name: '过期', password }, null, 409)
  const ownerGrant = { subjectType: 'user', subjectId: joined.body.id, role: 'owner' }
  await local.project(project, 'grants', ownerGrant)
  const lost = await local.request('invitations', scope)
  const authority = { subjectType: 'user', subjectId: admin.id, role: null }
  await local.project(project, 'grants', authority)
  await local.request('invitations', scope, 403)
  await api('projects/' + project.id + '/grants', { ...authority, role: 'owner' }, joined.cookie)
  await api('invitations/accept', { code: lost.code, name: '撤回', password }, null, 409)
}, 15000)

test('disabled members immediately lose direct and Team grants, outstanding jobs and open team streams', async () => {
  const { local, api, send, server } = fixture()
  const admin = await local.request('setup', { name: '管理员', password })
  const person = await local.request('users', { name: '成员', password })
  const team = await local.request('teams', { name: '执行', memberIds: [person.id] })
  const project = await local.request('projects', { name: '桌面' })
  await local.project(project, 'grants', { subjectType: 'team', subjectId: team.id, role: 'dispatcher' })
  await local.project(project, 'grants', { subjectType: 'user', subjectId: person.id, role: 'reviewer' })
  const { code } = await local.project(project, 'pair', {})
  const device = await local.client('register', { code, name: '测试端', workspace: '桌面', harness: 'ACP' })
  const bot = await local.project(project, 'bots', { deviceId: device.deviceId, name: '编写', instructions: '完成' })
  const cookie = (await api('login', { name: person.name, password })).cookie
  const base = 'projects/' + project.id + '/'
  const { body: task } = await api(base + 'tickets', { title: '任务', acceptance: '核验', operationId: 'a' }, cookie)
  await api(base + 'tickets/' + task.id + '/dispatch',
    { botId: bot.id, botRevision: bot.revision, version: task.version, operationId: 'b' }, cookie)
  const other = connection(server)
  await other.request('login', { name: person.name, password })
  const action = 'users/' + person.id + '/'
  await other.request(action + 'disable', {}, 403)
  await local.request('users/' + admin.id + '/disable', {}, 403)
  const stream = await send('/api/events?project=' + project.id, null, cookie)
  expect(stream.status).toBe(200)
  await local.request(action + 'disable', {})
  expect(await stream.text()).toContain('event: revoked')
  expect((await api('board', null, cookie)).body.user).toBeNull()
  expect((await other.board()).user).toBeNull()
  await api('login', { name: person.name, password }, null, 401)
  const paused = await local.board(project)
  expect(paused.users.find(x => x.id === person.id).disabled).toBe(true)
  expect(paused.leadCandidates.map(x => x.id)).not.toContain(person.id)
  expect(paused.assignments[0].status).toBe('failed')
  await local.request(action + 'enable', {})
  expect((await other.board()).user).toBeNull()
  const fresh = await api('login', { name: person.name, password })
  expect((await api('board', null, fresh.cookie)).body.permissions).toEqual(['view', 'dispatch', 'review'])
  expect((await connection(server, device.token).client('poll')).job).toBeNull()
  await local.request(action + 'revoke', {})
  expect((await api('board', null, fresh.cookie)).body.user).toBeNull()
}, 15000)

test('password change and one-use reset rotate all sessions and never expose cleartext codes', async () => {
  const { local, api } = fixture()
  await local.request('setup', { name: '管理员', password })
  const person = await local.request('users', { name: '成员', password })
  const credentials = { name: person.name, password }
  const first = await api('login', credentials), second = await api('login', credentials)
  const change = { currentPassword: password, password: password + '2' }
  await api('account/password', { ...change, currentPassword: 'invalid password' }, first.cookie, 403)
  const { cookie } = await api('account/password', change, first.cookie)
  for (const old of [first.cookie, second.cookie]) expect((await api('board', null, old)).body.user).toBeNull()
  await api('login', credentials, null, 401)
  const path = 'users/' + person.id + '/reset'
  await api(path, {}, cookie, 403)
  const prior = await local.request(path, {})
  expect((await api('board', null, cookie)).body.user).toBeNull()
  await api('login', { ...credentials, password: change.password }, null, 401)
  const current = await local.request(path, {})
  expect(JSON.stringify(await local.board())).not.toContain(current.code)
  await api('account/reset', { code: prior.code, password }, null, 409)
  await api('invitations/accept', { code: current.code, name: '误用', password }, null, 409)
  const recovered = await api('account/reset', { code: current.code, password })
  expect(recovered.body.id).toBe(person.id)
  await api('account/reset', { code: current.code, password }, null, 409)
  expect((await api('account/revoke', {}, recovered.cookie)).header).toContain('Max-Age=0')
  expect((await api('board', null, recovered.cookie)).body.user).toBeNull()
}, 15000)
