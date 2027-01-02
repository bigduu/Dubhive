import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { strict as assert } from 'node:assert'
import { createAccess } from '../apps/server/access.js'
import { records } from '../apps/server/storage/records.js'
import { createWorkflows } from '../apps/server/workflows.js'

const a = { projectId: 'a', user: { id: 'manager', admin: true }, permissions: ['view', 'manage'] }
const b = { ...a, projectId: 'b' }
const viewer = { ...a, permissions: ['view'] }
const manager = { ...a, user: { id: a.user.id, admin: false } }
const defaults = 'workflows/default'
const templates = 'workflows/templates'
const ref = flow => ({ workflowId: flow.id, workflowRevision: flow.revision })
const step = (bot, name = '核对') => ({ botId: bot.id, botRevision: bot.revision, name })
const projectFlow = (bot, name = '项目专用') => ({ operationId: 'create', name, steps: [step(bot)] })

function workspace() {
  const db = new Database(':memory:')
  const store = records(db)
  const access = createAccess(db)
  db.exec(`INSERT INTO access_projects VALUES ('a','A'), ('b','B');
    INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('manager','管理人','',1);
    INSERT INTO access_grants VALUES ('a','user','manager','owner'), ('b','user','manager','owner');`)
  const config = createWorkflows(store, db, access.authorize)
  const register = p => {
    const device = store.put(p, 'device', { id: crypto.randomUUID(), revoked: false, online: false })
    return store.put(p, 'bot', { id: crypto.randomUUID(), name: '内部智能体', deviceId: device.id, revision: 1 })
  }
  return {
    ...config, store, register, bot: register('a'), foreign: register('b'),
    command: db.transaction(config.command),
    [Symbol.dispose]() { db.close() },
  }
}

test('workspace templates are generic and changes do not modify existing project copies', () => {
  using w = workspace()
  expect(w.snapshot(null)).toEqual({
    workflowTemplates: [], workflows: [], workflowSettings: { revision: 0, defaultId: null },
  })
  const builtins = w.snapshot('a').workflowTemplates
  expect(builtins.map(t => t.name)).toEqual(['研发交付', '内容生产', '社区维护', 'Git 研发交付'])
  expect(builtins.at(-1).steps.map(s => [s.mode, s.onFailure])).toEqual([['write', null], ['read', 0], ['test', 0]])
  expect(builtins[0].steps.map(s => s.name)).toEqual(['开发', 'Review', 'QA'])
  expect(builtins.every(t => t.builtin && t.revision === 1)).toBe(true)
  const input = { operationId: 'publish', name: '核对流程', steps: [{ name: '检查', instructions: '提供依据' }] }
  assert.throws(() => w.command(a, templates, { ...input, id: builtins[0].id, revision: 1 }), { status: 409 })
  const published = w.command(a, templates, input)
  expect(published).toEqual({ id: expect.any(String), name: input.name, steps: input.steps, revision: 1, builtin: false })
  expect(w.command(a, templates, input)).toEqual(published)
  expect(w.snapshot('b').workflowTemplates).toEqual([...builtins, published])
  const copy = w.command(b, 'workflows', { operationId: 'copy', name: published.name,
    steps: published.steps.map(s => ({ ...s, ...step(w.foreign, s.name) })) })
  expect(copy.id).not.toBe(published.id)
  const edited = w.command(a, templates, { ...input, id: published.id, revision: 1, operationId: 'edit',
    steps: [{ name: '新步骤' }] })
  expect(edited.revision).toBe(2)
  assert.throws(() => w.command(a, templates, {
    ...input, operationId: 'stale', id: published.id, revision: 1,
  }), { status: 409 })
  expect(w.snapshot('b').workflowTemplates.at(-1)).toEqual(edited)
  expect(w.snapshot('b').workflows).toEqual([copy])
  expect(w.snapshot('a').workflows).toEqual([])
  expect(JSON.stringify(w.snapshot('a'))).not.toContain(w.foreign.id)
  expect(w.command(a, templates, input)).toEqual(published)
})

test('publishing requires both privileges and rejects embedded project bindings', () => {
  using w = workspace()
  const input = { operationId: 'publish', name: '通用', steps: [{ name: '核对' }] }
  for (const untrusted of [manager, viewer]) {
    assert.throws(() => w.command(untrusted, templates, input), { status: 403 })
  }
  for (const change of [
    { projectId: 'a' }, { overview: '私有概述' }, { botId: w.bot.id }, { steps: [step(w.bot)] },
    { steps: [{ name: '检查', deviceId: null }] }, { steps: [{ name: '检查', knowledge: [] }] },
    { steps: [{ name: '检查', instructions: '交给 ' + w.bot.id }] },
  ]) assert.throws(() => w.command(a, templates, { ...input, ...change }), { status: 400 })
  expect(w.snapshot('b').workflowTemplates).toHaveLength(4)
  w.command(a, templates, input)
  assert.throws(() => w.command(manager, templates, input), { status: 403 })
})

test('receipts, revision checks and agent bindings stay inside their project', () => {
  using w = workspace()
  const input = projectFlow(w.bot)
  assert.throws(() => w.command(b, 'workflows', input), { status: 404 })
  const first = w.command(manager, 'workflows', input)
  const second = w.command(b, 'workflows', projectFlow(w.foreign))
  expect(second.id).not.toBe(first.id)
  assert.throws(() => w.command(viewer, 'workflows', input), { status: 403 })
  assert.throws(() => w.command(a, 'workflows', { ...input, name: '另一份' }), { status: 409 })
  const update = { ...input, id: first.id, revision: 1, operationId: 'update', name: '更新' }
  assert.throws(() => w.command(b, 'workflows', update), { status: 404 })
  assert.throws(() => w.resolve('b', ref(first)), { status: 404 })
  const latest = w.command(a, 'workflows', update)
  expect(latest.revision).toBe(2)
  assert.throws(() => w.command(a, 'workflows', { ...update, operationId: 'stale' }), { status: 409 })
  assert.throws(() => w.resolve('a', ref(first)), { status: 409 })
  expect(w.command(a, 'workflows', input)).toEqual(first)
  expect(w.snapshot('a').workflows).toEqual([latest])
})

test('defaults never opt a manual assignment in and disabling a broken default still works', () => {
  using w = workspace()
  const flow = w.command(a, 'workflows', projectFlow(w.bot))
  const use = { operationId: 'default', revision: 0, defaultId: flow.id }
  assert.throws(() => w.command(b, defaults, use), { status: 404 })
  assert.throws(() => w.command(viewer, defaults, use), { status: 403 })
  expect(w.command(manager, defaults, use)).toEqual({ revision: 1, defaultId: flow.id })
  expect(w.resolve('a', { botId: w.bot.id })).toBeNull()
  for (const selector of [{ workflowId: '' }, { workflowId: null }, { workflowRevision: 1 }]) {
    assert.throws(() => w.resolve('a', selector), { status: 400 })
  }
  expect(w.resolve('a', ref(flow))).toEqual(flow)
  w.store.put('a', 'device', { id: w.bot.deviceId, revoked: true })
  assert.throws(() => w.resolve('a', ref(flow)), { status: 409 })
  const disable = { operationId: 'disable', id: flow.id, revision: 1, disabled: true }
  const disabled = w.command(a, 'workflows', disable)
  expect(disabled).toMatchObject({ disabled: true, revision: 2 })
  expect(w.command(a, 'workflows', disable)).toEqual(disabled)
  expect(w.command(a, defaults, use)).toEqual({ revision: 1, defaultId: flow.id })
  expect(w.snapshot('a').workflowSettings).toEqual({ revision: 2, defaultId: null })
  w.store.put('a', 'device', { id: w.bot.deviceId, revoked: false })
  assert.throws(() => w.resolve('a', ref(disabled)), { status: 409 })
  assert.throws(() => w.command(a, defaults, { ...use, revision: 2, operationId: 'blocked' }), { status: 409 })
  const restore = w.command(a, 'workflows', { ...projectFlow(w.register('a')), id: flow.id,
    revision: 2, operationId: 'restore' })
  expect(restore.disabled).toBe(false)
  assert.throws(() => w.command(a, defaults, { ...use, operationId: 'stale' }), { status: 409 })
  w.command(a, defaults, { ...use, revision: 2, operationId: 'select' })
  expect(w.command(a, defaults, { operationId: 'reset', revision: 3, defaultId: null }))
    .toEqual({ revision: 4, defaultId: null })
  expect(w.snapshot('b').workflowSettings).toEqual({ revision: 0, defaultId: null })
})

test('steps accept repeat agents but reject drafts, stale versions and invalid lengths', () => {
  using w = workspace()
  const second = w.register('a')
  const input = { ...projectFlow(w.bot), steps: [step(w.bot), step(second)] }
  const save = patch => w.command(a, 'workflows', { ...input, ...patch })
  for (const change of [
    { name: ' ' }, { name: '字'.repeat(41) }, { steps: [] }, { steps: Array(9).fill(step(w.bot)) },
    { steps: [null] }, { steps: [step(w.bot, '字'.repeat(41))] },
    { steps: [{ ...step(w.bot), instructions: '字'.repeat(2001) }] },
  ]) assert.throws(() => save(change), { status: 400 })
  w.store.put('a', 'bot', { ...second, deviceId: null })
  assert.throws(() => save({}), { status: 409 })
  w.store.put('a', 'bot', second)
  const flow = save({ steps: [...Array(7).fill(step(w.bot)), step(second)] })
  expect(flow.steps).toHaveLength(8)
  expect(flow.steps[0].instructions).toBe('')
  w.store.put('a', 'bot', { ...second, revision: 2 })
  assert.throws(() => w.resolve('a', ref(flow)), { status: 409 })
  assert.throws(() => save({ operationId: 'stale' }), { status: 409 })
  assert.throws(() => w.command(a, defaults, { operationId: 'stale', revision: 0, defaultId: flow.id }), { status: 409 })
})
