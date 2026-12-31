import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openDemoHost } from '../src/demo-host.mjs'

const key = { principal: 'local', assignmentId: 'A1' }
const request = {
  ...key, generation: 1, goal: '演练交付', title: '记录任务',
  description: '', acceptance: '人工查看回执', inputRevision: 'v1', feedback: '',
}

test('a lost reply survives restart with its execution, deadline and final revision', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dubhive-host-'))
  const file = join(dir, 'host.db')
  let time = 100
  const now = () => time
  let host = openDemoHost(file, { now })
  t.after(() => {
    host.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(host.inspect(key), null)
  const first = host.submit(request)
  assert.ok(first.executionId)
  assert.deepEqual(first, {
    assignmentId: 'A1', generation: 1, executionId: first.executionId,
    status: 'running', result: null,
  })
  host.close()

  time = 4099
  host = openDemoHost(file, { now, delayMs: 9000 })
  const reordered = Object.fromEntries(Object.entries(request).reverse())
  assert.deepEqual(host.submit(reordered), first)
  assert.deepEqual(host.inspect(key), first)
  assert.throws(() => host.submit({ ...request, inputRevision: 'v2' }), { status: 409 })
  time = 4100
  const completed = host.inspect(key)
  assert.equal(completed.executionId, first.executionId)
  assert.equal(completed.status, 'completed')
  assert.ok(completed.result.revision)
  assert.match(completed.result.summary, /流程演练.*未实际执行/)
  assert.deepEqual(completed.result.checks, ['未运行测试，未验证验收条件。'])
  assert.equal(completed.result.terminated, true)
  host.close()

  time = 100
  host = openDemoHost(file, { now })
  assert.deepEqual(host.inspect(key), completed)
  assert.deepEqual(host.submit(request), completed)
})

test('all immutable fields conflict on replay and rework preserves the old result', t => {
  const host = openDemoHost(':memory:', { delayMs: 0 })
  t.after(() => host.close())
  const original = host.submit(request)
  for (const [field, value] of Object.entries(request)) {
    if (field === 'principal' || field === 'assignmentId') continue
    const changed = { ...request, [field]: field === 'generation' ? 2 : value + '改' }
    assert.throws(() => host.submit(changed), { status: 409 }, field)
  }
  const next = host.submit({ ...request, assignmentId: 'A2', generation: 2, feedback: '返工' })
  assert.notEqual(next.executionId, original.executionId)
  assert.notEqual(next.result.revision, original.result.revision)
  assert.deepEqual(host.inspect(key), original)
})

test('host storage and principals are isolated and input stays inert', t => {
  const one = openDemoHost(':memory:', { delayMs: 0 })
  const two = openDemoHost(':memory:', { delayMs: 0 })
  t.after(() => { one.close(); two.close(); })
  const inert = { ...request, title: 'throw new Error("do not run")', description: 'DROP TABLE executions;' }
  const first = one.submit(inert)
  assert.equal(two.inspect(key), null)
  assert.notEqual(two.submit(inert).executionId, first.executionId)
  assert.equal(one.inspect({ ...key, principal: 'other' }), null)
  assert.throws(() => one.submit({ ...request, principal: 'other' }), { status: 403 })
  assert.deepEqual(one.inspect(key), first)
  assert.ok(!first.result.summary.includes(inert.title))
})

test('invalid or incomplete submissions create no binding', t => {
  const host = openDemoHost(':memory:')
  t.after(() => host.close())
  const { feedback, ...incomplete } = request
  for (const invalid of [
    null, incomplete, { ...request, extra: true }, { ...request, generation: 0 },
    { ...request, generation: 1.2 }, { ...request, description: null },
    { ...request, title: '  ' }, { ...request, acceptance: '' },
    { ...request, assignmentId: '\ud800' }, { ...request, assignmentId: 'A\0bad' },
  ]) {
    assert.throws(() => host.submit(invalid), { status: 400 })
  }
  assert.equal(host.inspect(key), null)
})
