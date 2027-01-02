import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createAccess } from '../apps/server/access.js'
import { records } from '../apps/server/storage/records.js'
import { createOrder } from '../apps/server/order.js'
import { createColumns } from '../apps/server/columns.js'
import { createWork } from '../apps/server/work.js'

const actor = { projectId: 'a', user: { id: 'owner' }, permissions: ['view', 'dispatch'] }
function board(file = ':memory:', columns) {
  const db = new Database(file)
  const store = records(db)
  const access = createAccess(db)
  const work = createWork(db, store, access, { columns:createColumns(store, access) }).order
  const order = createOrder(store, work)
  return {
    add(id, status = 'backlog', project = 'a', version = 1, columnId) {
      return store.put(project, 'ticket', { id, status, version, title: id, columnId })
    },
    read(project = 'a') {
      return order.snapshot(project, work.ordering(project).tickets, columns).ticketOrder
    },
    tickets: () => work.ordering('a').tickets,
    move: db.transaction((id, input, scope = actor) => order.move(scope, id, input, columns)),
    [Symbol.dispose]() { db.close() },
  }
}

describe('ticket lane order', () => {
  test('moves between planning columns once, preserving the chosen position and business state', () => {
    const columns = ['planning', 'backlog', 'blocked'].map(id => ({ id, stage: 'backlog' }))
    using b = board(':memory:', columns)
    b.add('a')
    b.add('b', 'backlog', 'a', 1, 'blocked')
    b.add('c', 'backlog', 'a', 1, 'blocked')
    const { backlog, blocked } = b.read()
    expect(backlog.ids).toEqual(['a'])
    const move = { operationId: 'transfer', version: 1, sourceRevision: backlog.revision,
      columnId: 'blocked', revision: blocked.revision, anchorId: 'c', side: 'after' }
    b.move('a', move)
    b.move('a', move)
    const next = b.read()
    expect(next.blocked.ids).toEqual(['c', 'a', 'b'])
    expect(next.backlog.ids).toEqual([])
    expect(b.tickets()[0]).toMatchObject({ status: 'backlog', columnId: 'blocked', version: 2 })
    b.move('a', { operationId: 'empty', version: 2, sourceRevision: next.blocked.revision,
      columnId: 'planning', revision: next.planning.revision, anchorId: null, side: 'after' })
    expect(b.read().planning.ids).toEqual(['a'])
  })

  test('rejects hidden, missing, stale or non-planning destinations without changing either lane', () => {
    const columns = [{ id: 'backlog', stage: 'backlog' }, { id: 'hidden', stage: 'backlog', hidden: true },
      { id: 'triage', stage: 'backlog' }, { id: 'accepted', stage: 'accepted' }]
    using b = board(':memory:', columns)
    b.add('a')
    b.add('z', 'accepted')
    const before = b.read()
    const input = { operationId: 'blocked', version: 1, sourceRevision: before.backlog.revision,
      columnId: 'triage', revision: before.triage.revision, anchorId: null, side: 'after' }
    for (const change of [{ columnId: 'hidden' }, { columnId: 'missing' }, { columnId: 'accepted',
      revision: before.accepted.revision }, { sourceRevision: 'old' }, { revision: 'old' }, { anchorId: 'z' }]) {
      expect(() => b.move('a', { ...input, ...change })).toThrow(expect.objectContaining({ status: 409 }))
    }
    expect(b.read()).toEqual(before)
    expect(b.tickets()[0].version).toBe(1)
  })

  test('reorders against a visible neighbour without replacing filtered tickets, then reopens and replays', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dubhive-order-'))
    const file = join(dir, 'order.sqlite')
    const input = { operationId: 'move', version: 1, anchorId: 'first', side: 'before' }
    try {
      {
        using b = board(file)
        for (const id of ['last', 'hidden', 'first']) b.add(id)
        const before = b.tickets()
        const lane = b.read().backlog
        expect(lane.ids).toEqual(['first', 'hidden', 'last'])
        input.revision = lane.revision
        expect(b.move('last', input)).toEqual({ ok: true })
        expect(b.tickets()).toEqual(before)
      }
      using b = board(file)
      expect(b.read().backlog.ids).toEqual(['last', 'first', 'hidden'])
      const next = { ...input, operationId: 'new', revision: b.read().backlog.revision, side: 'after' }
      b.move('last', next)
      expect(b.move('last', input)).toEqual({ ok: true })
      expect(b.read().backlog.ids).toEqual(['first', 'last', 'hidden'])
      b.add('newest')
      expect(b.read().backlog.ids).toEqual(['newest', 'first', 'last', 'hidden'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('refuses stale position, changed request with the same operation ID, and stale ticket membership', () => {
    using b = board()
    b.add('one')
    b.add('two')
    const input = { operationId: 'first', version: 1, revision: b.read().backlog.revision, anchorId: 'two', side: 'before' }
    b.move('one', input)
    expect(() => b.move('one', { ...input, side: 'after' })).toThrow(expect.objectContaining({ status: 409 }))
    expect(() => b.move('one', { ...input, operationId: 'stale' })).toThrow(expect.objectContaining({ status: 409 }))
    const old = b.read().backlog.revision
    b.add('two', 'review', 'a', 2)
    expect(b.read().backlog.ids).toEqual(['one'])
    b.add('two', 'backlog', 'a', 3)
    expect(() => b.move('one', { ...input, operationId: 'resumed', revision: old })).toThrow(expect.objectContaining({ status: 409 }))
    expect(() => b.move('two', { ...input, operationId: 'old-version', revision: b.read().backlog.revision,
      anchorId: 'one' })).toThrow(expect.objectContaining({ status: 409 }))
  })

  test('scopes both ends by project and lane, and checks current dispatch permission even on replay', () => {
    using b = board()
    b.add('one')
    b.add('two')
    b.add('other', 'review')
    b.add('private', 'backlog', 'b')
    const input = { operationId: 'move', version: 1, revision: b.read().backlog.revision, anchorId: 'two', side: 'before' }
    for (const anchorId of ['private', 'one', 'other']) {
      expect(() => b.move('one', { ...input, anchorId })).toThrow(expect.objectContaining({ status: 409 }))
    }
    expect(() => b.move('private', input)).toThrow(expect.objectContaining({ status: 404 }))
    expect(() => b.move('one', { ...input, side: 'invalid' })).toThrow(expect.objectContaining({ status: 400 }))
    b.move('one', input)
    const reviewer = { ...actor, permissions: ['view', 'review'] }
    expect(() => b.move('one', input, reviewer)).toThrow(expect.objectContaining({ status: 403 }))
    expect(b.read('b').backlog.ids).toEqual(['private'])
    expect(b.read(null)).toEqual({})
  })

  test('the grouped lanes share a display order without advancing the execution lifecycle', () => {
    using b = board()
    b.add('booked', 'scheduled')
    b.add('waiting', 'queued')
    b.add('busy', 'running')
    b.add('uncertain', 'unknown')
    const before = b.tickets()
    const { queued, running } = b.read()
    expect(queued.ids).toEqual(['waiting', 'booked'])
    expect(running.ids).toEqual(['uncertain', 'busy'])
    b.move('booked', { operationId: 'group', version: 1, revision: queued.revision,
      anchorId: 'waiting', side: 'before', status: 'accepted', decision: 'accept' })
    expect(b.read().queued.ids).toEqual(['booked', 'waiting'])
    expect(b.read().running).toEqual(running)
    expect(b.tickets()).toEqual(before)
  })
})
