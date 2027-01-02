import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-server-routing-'))
  const app = createServer({ home, port: 0, clientPort: 0, clientUrl: null })
  return { app, async [Symbol.asyncDispose]() {
    await app.stop()
    rmSync(home, { recursive: true, force: true })
  }}
}

const account = name => ({ name, password: crypto.randomUUID() })

test('the same command ID is scoped by project and actor, and a retry checks current permissions first', async () => {
  await using f = fixture()
  const owner = connection(f.app), member = connection(f.app), guest = connection(f.app)
  await owner.request('setup', account('负责人'))
  const project = await owner.request('projects', { name: '客户端' })
  const staff = account('执行人'), visitor = account('外部协作者')
  const { id } = await owner.request('users', staff)
  await owner.request('users', { ...visitor, guest: true, projectId: project.id })
  await member.request('login', staff)
  await guest.request('login', visitor)
  const grant = role => owner.project(project, 'grants', { subjectType: 'user', subjectId: id, role })
  await grant('dispatcher')

  const input = { operationId: crypto.randomUUID(), title: '核对发布说明' }
  const local = await member.project(project, 'tickets', input)
  const shared = await member.request('workspace/tickets', input)
  const other = await owner.project(project, 'tickets', input)
  expect(new Set([local.id, shared.id, other.id]).size).toBe(3)
  expect(await member.project(project, 'tickets', input)).toEqual(local)
  await member.project(project, 'tickets', { ...input, title: '内容已更新' }, 409)

  await grant('viewer')
  await member.project(project, 'tickets', input, 403)
  expect(await member.request('workspace/tickets', input)).toEqual(shared)
  const path = 'tickets/' + local.id + '/'
  for (const reader of [member, guest]) {
    await reader.project(project, path + 'read', { version: local.version })
    await reader.project(project, path + 'comment', { version: local.version, body: '反馈', operationId: crypto.randomUUID() }, 403)
  }
  await member.project(project, path + 'pin', { pinned: true })
  await guest.project(project, path + 'pin', { pinned: true }, 403)
  await guest.request('workspace/tickets', input, 403)
  await grant(null)
  await member.project(project, 'tickets', input, 404)
  await member.project(project, path + 'read', { version: local.version }, 404)
  expect((await member.request('board?scope=workspace')).workIndex.map(t => t.id)).toEqual([shared.id])
  expect((await owner.board(project)).tickets).toHaveLength(2)
})

test('the device listener handles registration and identity but never project or workspace commands', async () => {
  await using f = fixture()
  const owner = connection(f.app), endpoint = { url: f.app.clientUrl }
  await owner.request('setup', account('项目管理员'))
  const project = await owner.request('projects', { name: '文档' })
  const { code } = await owner.project(project, 'pair', {})
  const device = await connection(endpoint).client('register', { code, name: '本机', workspace: '文档', harness: 'ACP' })
  const client = connection(endpoint, device.token)
  expect(await client.client('identity')).toMatchObject({ deviceId: device.deviceId, projectId: project.id })
  await owner.client('identity', {}, 401)

  const pause = { operationId: crypto.randomUUID(), revision: 0, paused: true, reason: '维护' }
  await client.project(project, 'tickets/intake', pause, 404)
  await client.request('workspace/tickets', { operationId: crypto.randomUUID(), title: '待整理' }, 404)
  await client.request('library/pair', {}, 404)
  await owner.request('workspace/tickets/intake', pause, 404)
  expect((await owner.board(project)).intake.paused).toBe(false)
  await owner.project(project, 'tickets/intake', pause)
  expect((await owner.board(project)).intake.paused).toBe(true)
  expect((await owner.request('board?scope=workspace')).tickets).toEqual([])
})
