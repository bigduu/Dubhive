import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { enableOfficial } from './official-plugins.js'
import { connection } from './http.js'

const bamboo = { id: 'bamboo', name: 'Bamboo', status: 'ready', supportsMcp: false }
const codex = { id: 'codex', name: 'Codex', status: 'ready', supportsMcp: true, version: '1.0' }
const kimi = { id: 'kimi', name: 'Kimi', status: 'ready', supportsMcp: false }
const inventory = (...harnesses) => ({ defaultHarnessId: harnesses[0].id, harnesses })
const local = inventory(bamboo, codex)
const mcp = [{ id: 'doc', name: '文档', tools: ['lookup'] }]
const profile = { name: '本机', workspace: '项目目录', harness: bamboo.name, supportsMcp: false, mcp }
const ref = bot => ({ botId: bot.id, botRevision: bot.revision })

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-harness-'))
  const start = () => createServer({ home, port: 0, clientPort: 0, clientUrl: null })
  let app = start()
  const owner = connection({ get url() { return app.url } })
  const endpoint = { get url() { return app.clientUrl } }
  await owner.request('setup', { name: '负责人', password: 'harness-test-only' })
  await enableOfficial(owner,'codex','kimi','claude','qoder','zcode')
  const p = await owner.request('projects', { name: '项目' })
  const post = (path, data, status) => owner.project(p, path, { operationId: crypto.randomUUID(), ...data }, status)

  async function register(advert = local, project = p) {
    const { code } = await owner.project(project, 'pair', {})
    const { token, deviceId } = await connection(endpoint).client('register', { ...profile, ...advert, code })
    const { client } = connection(endpoint, token)
    const poll = async (body = advert) => (await client('poll', body)).job
    const bind = (harnessId, fields = {}, status) => post('bots', {
      name: '助手', instructions: '核对交付', deviceId, harnessId, ...fields,
    }, status)
    return { client, deviceId, bind, poll }
  }

  async function dispatch(selection, status) {
    const ticket = await post('tickets', { title: '交付', acceptance: '有报告' })
    return post('tickets/' + ticket.id + '/dispatch', { version: ticket.version, ...selection }, status)
  }
  const plan = (bots, status) => post('workflows', {
    name: '交接', steps: bots.map((bot, i) => ({ ...ref(bot), name: '步骤' + i })),
  }, status)
  return {
    owner, p, post, endpoint, home, register, dispatch, plan, board: () => owner.board(p),
    async restart() { await app.stop(); app = start() },
    async [Symbol.asyncDispose]() { await app.stop(); rmSync(home, { recursive: true, force: true }) },
  }
}

async function run({ client }, { id, generation }) {
  const claim = { id, generation, claimId: crypto.randomUUID() }
  await client('start', claim)
  const session = { ...claim, sessionId: crypto.randomUUID() }
  await client('report', { ...session, status: 'running' })
  return () => client('report', { ...session, status: 'completed', summary: '已核对', harnessId: 'custom' })
}

test('registration validates the entire manifest and keeps launch settings local', async () => {
  await using f = await fixture()
  const { code } = await f.post('pair', {})
  const { client } = connection(f.endpoint)
  for (const invalid of [
    { defaultHarnessId: 'bamboo' }, { harnesses: [bamboo] }, { ...local, defaultHarnessId: 'kimi' },
    inventory(bamboo, bamboo), inventory({ ...bamboo, name: '不同名称' }),
    ...[{ id: 'unrecognized' }, { status: 'ok' }, { supportsMcp: 1 }, { version: {} },
      { command: '/local/agent' }, { path: '/local' }, { args: [] }].map(fields => inventory(bamboo, { ...codex, ...fields })),
  ]) await client('register', { ...profile, code, ...invalid }, 400)
  const unavailable = ['missing', 'login_required', 'missing_adapter', 'unavailable']
    .map((status, i) => ({ ...bamboo, id: ['bamboo', 'qoder', 'zcode', 'claude'][i], status }))
  const manifest = inventory(...unavailable, codex)
  await client('register', { ...profile, code, ...manifest })
  const [device] = (await f.board()).devices
  expect(device.harnesses).toMatchObject(manifest.harnesses)
  const input = { deviceId: device.id, name: '助手', instructions: '测试' }
  for (const item of unavailable) await f.post('bots', { ...input, harnessId: item.id }, 409)
  await f.post('bots', input, 409)
  expect((await f.post('bots', { ...input, harnessId: codex.id })).harnessId).toBe(codex.id)
})

test('agent edits honor the selected capability, old polls cannot take non-default jobs, invalidation retires queued work', async () => {
  await using f = await fixture()
  const d = await f.register()
  const other = await f.register(inventory(bamboo, kimi))
  await d.bind('kimi', {}, 409)
  await d.bind('bamboo', { mcp }, 409)
  const initial = await d.bind('codex', { mcp })
  const edited = await d.bind(undefined, { ...initial, harnessId: undefined, name: '新名称' })
  expect(edited.harnessId).toBe('codex')
  const task = await f.dispatch({ ...ref(edited), harnessId: 'bamboo', deviceId: other.deviceId })
  expect(task).toMatchObject({ harness: codex.name, harnessId: codex.id, deviceId: d.deviceId })
  expect(await other.poll()).toBeNull()
  expect(await d.poll({})).toBeNull()
  const job = await d.poll()
  expect(job).toMatchObject({ id: task.id, harnessId: 'codex', mcp: edited.mcp })
  for (const key of ['harnesses', 'harness', 'defaultHarnessId', 'version']) expect(job).not.toHaveProperty(key)
  expect(await d.poll(inventory(bamboo, { ...codex, supportsMcp: false }))).toBeNull()
  await d.client('start', { id: task.id, generation: task.generation, claimId: 'stale' }, 409)
  expect((await f.board()).assignments[0]).toMatchObject({ status: 'failed', harnessId: 'codex' })
  await f.dispatch(ref(edited), 409)
  expect(await d.poll()).toBeNull()
  const rebound = await d.bind('bamboo', { ...edited, harnessId: 'bamboo', mcp: [] })
  expect(rebound.harnessId).toBe('bamboo')
  await f.dispatch(ref(edited), 409)
  const next = await f.dispatch(ref(rebound))
  expect(await d.poll({})).toMatchObject({ id: next.id, harnessId: 'bamboo' })
})

test('agent descriptions survive legacy edits and planning metadata never reaches the device prompt', async () => {
  await using f = await fixture()
  const d = await f.register()
  const bot = await d.bind('codex', { mcp })
  expect(bot.description).toBe('')
  for (const description of [null, 2, '字'.repeat(501)]) await d.bind('codex', { ...bot, description }, 400)
  const description = '仅供人阅读的简介'
  const edited = await d.bind('codex', { ...bot, description })
  expect(edited).toMatchObject({ id: bot.id, revision: 2, description, mcp: bot.mcp, deviceId: bot.deviceId })
  await d.bind('codex', { ...bot, description: '覆盖' }, 409)
  const current = await d.bind('codex', { id: edited.id, revision: edited.revision, mcp })
  // Omitting the description preserves it and leaves the execution binding unchanged.
  expect(current).toEqual(edited)
  const flow = await f.plan([current])
  const startDate = '2028-07-01', labels = ['绝密标签']
  const parent = await f.post('tickets', { title: '父工单标题', description: '父工单内容' })
  const ticket = await f.post('tickets', { title: '交付', acceptance: '提供核对列表', startDate, labels, parentId: parent.id,
    dispatch: { workflowId: flow.id, workflowRevision: flow.revision } })
  expect(ticket.status).toBe('queued')
  const board = await f.board()
  expect(board.bots[0].description).toBe(description)
  expect(board.workIndex.find(t => t.id === ticket.id)).toMatchObject({ parentId: parent.id, startDate, labels, workflowId: flow.id,
    workflowName: flow.name, botId: current.id, botName: current.name })
  const job = await d.poll()
  expect(job.prompt).toContain(bot.instructions)
  for (const text of [description, startDate, ...labels, parent.id, parent.title, parent.description]) {
    expect(JSON.stringify(job)).not.toContain(text)
  }
})

test('a workflow pins each harness across a local handoff, restart and a second machine', async () => {
  await using f = await fixture()
  const d = await f.register()
  const second = await f.register(inventory(bamboo, kimi))
  const flow = await f.plan([await d.bind(), await d.bind('codex'), await second.bind('kimi')])
  const first = await f.dispatch({ workflowId: flow.id, workflowRevision: flow.revision })
  const routes = [[d, bamboo], [d, codex], [second, kimi]]
  const expected = routes.map(([device, h]) => ({ deviceId: device.deviceId, harnessId: h.id, harness: h.name }))
  expect(first.workflow.steps).toMatchObject(expected)
  for (const [i, [device, h]] of routes.entries()) {
    const job = await device.poll()
    expect(job.harnessId).toBe(h.id)
    const complete = await run(device, job)
    if (i === 1) await f.restart()
    await complete()
    await complete()
  }
  const { assignments } = await f.board()
  expect(assignments).toMatchObject(expected)
  expect(assignments.map(a => a.status)).toEqual(['handed_off', 'handed_off', 'review'])
})

test('a lost harness between the claim and session binding cannot receive a fresh prompt', async () => {
  await using f = await fixture()
  const d = await f.register()
  const bot = await d.bind('codex')
  const { id, generation } = await f.dispatch(ref(bot))
  const claim = { id, generation, claimId: crypto.randomUUID() }
  expect(await d.poll()).toMatchObject({ id, harnessId: 'codex', started: false })
  await d.client('start', claim)
  const offline = inventory(bamboo, { ...codex, status: 'login_required' })
  expect(await d.poll(offline)).toMatchObject({ id, started: true, revoked: true, prompt: '' })
  await d.client('start', claim, 409)
  await d.client('report', { ...claim, status: 'running', sessionId: 'new' }, 409)
  await d.client('report', { ...claim, status: 'not_started', notice: '未发送' })
  expect(await d.poll()).toBeNull()
  expect((await f.board()).tickets[0].status).toBe('backlog')
})

test('a changed next harness stops the handoff and the original session can still deliver', async () => {
  await using f = await fixture()
  const d = await f.register()
  const other = await f.register()
  const agents = [await d.bind('codex'), await other.bind('codex')]
  const flow = await f.plan(agents)
  const selection = { workflowId: flow.id, workflowRevision: flow.revision }
  await f.dispatch(selection)
  const complete = await run(d, await d.poll())
  expect(await other.poll(inventory(bamboo, { ...codex, name: 'Replacement' }))).toBeNull()
  await complete()
  expect((await f.board()).assignments).toMatchObject([{ status: 'review', handoffStopped: true, summary: '已核对' }])
  expect(await other.poll(inventory(bamboo))).toBeNull()
  await f.plan(agents, 409)
  await f.post('workflows/default', { revision: 0, defaultId: flow.id }, 409)
  await f.dispatch(selection, 409)
  // Optional plugins now carry an activation revision. Losing their entry
  // must stop an outstanding claim whose authority can no longer be checked.
  const pinned = await f.dispatch(ref(agents[0]))
  await run(d, await d.poll())
  expect(await d.poll(inventory(bamboo))).toMatchObject({id:pinned.id,revoked:true,stopRequested:true})
})

test('a started session on the preinstalled plugin can still deliver after a transient probe failure',async()=>{
  await using f = await fixture()
  const d = await f.register()
  const single = await f.dispatch(ref(await d.bind('bamboo')))
  const deliver = await run(d, await d.poll())
  expect(await d.poll(inventory({...bamboo,status:'unavailable'}))).toMatchObject({id:single.id,started:true,harnessId:'bamboo'})
  await deliver()
  expect((await f.board()).assignments.at(-1)).toMatchObject({ status:'review',harnessId:'bamboo',summary:'已核对' })
})

test('legacy defaults survive an in-place upgrade, polls refresh only their own device and unchanged lists do not write', async () => {
  await using f = await fixture()
  const old = await f.register({})
  const bot = await old.bind()
  expect(bot).not.toHaveProperty('harnessId')
  await old.bind('codex', {}, 409)
  const original = await f.dispatch(ref(bot))
  const legacy = await old.poll()
  expect(legacy.id).toBe(original.id)
  expect(legacy).not.toHaveProperty('harnessId')
  await old.client('poll', inventory(codex), 409)
  expect(await old.poll(local)).toEqual(legacy)
  await old.client('poll', inventory({ ...codex, name: 'Bamboo' }, bamboo), 409)
  await old.client('poll', inventory(bamboo, { ...codex, id: 'unknown' }), 400)
  await old.client('poll', { ...local, harnesses: [bamboo, { ...codex, args: [] }] }, 400)
  await (await run(old, legacy))()
  expect(await f.dispatch(ref(bot))).toMatchObject({ harnessId: 'bamboo', harness: 'Bamboo' })
  const project = await f.owner.request('projects', { name: '另一个项目' })
  const foreign = await f.register(local, project)
  await old.bind('bamboo', { deviceId: foreign.deviceId }, 404)
  const changed = { ...inventory(bamboo, kimi), deviceId: old.deviceId, projectId: f.p.id }
  expect(await foreign.poll(changed)).toBeNull()
  expect((await f.board()).devices[0].harnesses).toMatchObject(local.harnesses)
  expect((await f.owner.board(project)).devices[0].harnesses).toMatchObject(changed.harnesses)
  using db = new Database(join(f.home, 'space.sqlite'), { readonly: true })
  const version = () => db.query('PRAGMA data_version').get().data_version
  const before = version()
  await foreign.poll(changed)
  expect(version()).toBe(before)
})

test('a legacy poll may skip unsupported queued work but cannot overtake a live claim', async () => {
  await using f = await fixture()
  const d = await f.register()
  const newer = await f.dispatch(ref(await d.bind('codex')))
  const previous = await f.dispatch(ref(await d.bind('bamboo')))
  expect((await d.poll()).id).toBe(newer.id)
  const legacy = await d.poll({})
  expect(legacy.id).toBe(previous.id)
  await d.client('start', { id: previous.id, generation: previous.generation, claimId: 'stale', harnessId: 'codex' }, 409)
  const finish = await run(d, legacy)
  expect((await d.poll()).id).toBe(previous.id)
  await finish()
  const complete = await run(d, await d.poll())
  await f.dispatch(ref(await d.bind('bamboo')))
  expect(await d.poll({})).toBeNull()
  await complete()
})

test('management can only request an idle discovery with a durable, device-specific acknowledgement', async () => {
  await using f = await fixture()
  const d = await f.register()
  const peer = await f.register()
  const path = 'devices/' + d.deviceId + '/refresh'
  const advert = { ...local, supportsRefresh:true }
  await f.post(path,{},409)
  await d.poll(advert)
  await f.post(path,{ verifyId:'codex' },400)
  await f.post(path,{ command:'anything' },400)
  await f.post(path,{})
  const request = await d.client('poll',advert)
  expect(request.job).toBeNull()
  expect(request.refreshId).toBeString()
  expect((await peer.client('poll',advert)).refreshId).toBeUndefined()
  await f.restart()
  await f.post(path,{})
  expect(await d.client('poll',{ ...advert, refreshed:'old' })).toEqual(request)
  const result = await d.client('poll',{ ...advert, refreshed:request.refreshId })
  expect(result.refreshId).toBeUndefined()
  expect((await f.board()).devices.find(x=>x.id===d.deviceId).refreshedAt).toBeString()
  await f.post(path,{},429)
  await f.post('devices/'+d.deviceId+'/revoke',{})
  await f.post(path,{},409)
})
