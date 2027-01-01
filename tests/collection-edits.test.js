import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

let server, home
afterEach(async () => {
  await server?.stop()
  rmSync(home, { recursive: true, force: true })
})

async function fixture() {
  home = mkdtempSync(join(tmpdir(), 'dubhive-collection-edits-'))
  const start = () => createServer({ home, port: 0 })
  server = start()
  const endpoint = { get url() { return server.url } }
  const owner = connection(endpoint), member = connection(endpoint)
  const password = 'collection-edits-test'
  await owner.request('setup', { name: '负责人', password })
  const user = await owner.request('users', { name: '执行人', password })
  await member.request('login', { name: user.name, password })
  const grant = (project, role) => owner.project(project, 'grants', { subjectType: 'user', subjectId: user.id, role })
  const projects = [], rows = []
  for (const name of ['桌面', '内核']) {
    const project = await owner.request('projects', { name })
    await grant(project, 'dispatcher')
    const { id, version } = await owner.project(project, 'tickets', { operationId: 'create', title: name })
    projects.push(project)
    rows.push({ projectId: project.id, id, version })
  }
  const read = () => Promise.all(projects.map(async project => {
    const { tickets, activity } = await owner.board(project)
    return { ticket: tickets[0], activity }
  }))
  const edit = (changes = {}, status) => member.request('tickets/edit', {
    operationId: 'bulk', rows, key: 'priority', value: 'high', ...changes,
  }, status)
  return { owner, user, projects, rows, grant, read, edit,
    async restart() { await server.stop(); server = start() } }
}

test('cross-project edits write one activity per ticket and replay only with current grants', async () => {
  const { user, projects, grant, read, edit, restart } = await fixture()
  expect(await edit()).toEqual({ count: 2 })
  const saved = await read()
  for (const { ticket, activity } of saved) {
    expect(ticket).toMatchObject({ version: 2, priority: 'high' })
    expect(activity.map(e => e.kind)).toEqual(['created', 'edited'])
    expect(activity[1]).toMatchObject({ ticketId: ticket.id, actorId: user.id, version: 2 })
  }
  await restart()
  expect(await edit()).toEqual({ count: 2 })
  await edit({ value: 'low' }, 409)
  await grant(projects[1], 'viewer')
  await edit({}, 403)
  await grant(projects[1], null)
  await edit({}, 404)
  expect(await read()).toEqual(saved)
})

test('the operation ID binds the entire selection per account, including rows not previously edited', async () => {
  const { owner, rows, read, edit } = await fixture()
  expect(await edit({ rows: [rows[0]] })).toEqual({ count: 1 })
  await edit({}, 409)
  await edit({ rows: [rows[1]] }, 409)
  const [a, b] = await read()
  expect(a.ticket).toMatchObject({ version: 2, priority: 'high' })
  expect(b.ticket).toMatchObject({ version: 1, priority: 'none' })
  expect(b.activity.map(e => e.kind)).toEqual(['created'])
  expect(await owner.request('tickets/edit', {
    operationId: 'bulk', rows: [rows[1]], key: 'priority', value: 'low',
  })).toEqual({ count: 1 })
})

test('a stale, invalid or unauthorized second row rolls back the first edit, activity and receipt', async () => {
  const { owner, projects, rows, grant, read, edit } = await fixture()
  await owner.project(projects[1], 'tickets/' + rows[1].id + '/edit',
    { operationId: 'concurrent', version: 1, dueDate: '2028-04-01' })
  const before = await read()
  await edit({}, 409)
  const current = [rows[0], { ...rows[1], version: 2 }]
  await edit({ rows: current, key: 'startDate', value: '2028-04-02' }, 400)
  await edit({ rows: [rows[0], rows[0]] }, 400)
  await grant(projects[1], 'viewer')
  await edit({ rows: current }, 403)
  await grant(projects[1], null)
  await edit({ rows: current }, 404)
  expect(await read()).toEqual(before)
  await grant(projects[1], 'dispatcher')
  expect(await edit({ rows: current, key: 'labels', value: ['联调'] })).toEqual({ count: 2 })
  const [a, b] = await read()
  expect(a.ticket).toMatchObject({ version: 2, labels: ['联调'], priority: 'none' })
  expect(b.ticket).toMatchObject({ version: 3, labels: ['联调'], priority: 'none', dueDate: '2028-04-01' })
})
