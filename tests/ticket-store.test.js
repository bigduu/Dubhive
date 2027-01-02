import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { records } from '../apps/server/storage/records.js'
import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../packages/resource-wire.js'

test('ordinary ticket writes cannot relocate a ticket or infer a missing scope', () => {
  using db = new Database(':memory:')
  const store = records(db)
  const row = { id:'t', version:1, title:'private' }
  const original = store.put('a','ticket',row)
  const conflict = expect.objectContaining({status:409})
  for (const scope of [null, '', undefined, WORKSPACE_ID]) {
    expect(() => store.put(scope,'ticket',{ ...row, id:'other' })).toThrow()
  }
  for (const scope of ['b', WORKSPACE_SCOPE]) {
    expect(() => store.put(scope,'ticket',row)).toThrow(conflict)
    expect(() => store.put('a','ticket',{ ...row, projectId:scope === 'b' ? 'b' : null })).toThrow(conflict)
    expect(store.all(scope,'ticket')).toEqual([])
  }
  expect(store.locateTicket('t')).toEqual({id:'t',scope:'a',projectId:'a',number:1,version:1})
  expect(store.get('a','ticket','t')).toEqual(original)
  expect(store.put('b','ticket',{ id:'next', version:1 }).number).toBe(2)
})

test('a move checks source and version and observes the destination exactly once in the transaction', () => {
  using db = new Database(':memory:')
  const store = records(db)
  const original = store.put('a','ticket',{id:'t',version:1,title:'task',attributes:{internal:true}})
  const moved = { ...original, projectId:null, version:2, attributes:{} }
  const conflict = expect.objectContaining({status:409})
  const observations = []
  store.observe((scope,kind,row) => observations.push([scope,kind,row]))
  const move = db.transaction((from,next) => store.moveTicket(from,WORKSPACE_SCOPE,next))
  expect(() => move('b',moved)).toThrow(conflict)
  expect(() => move('a',{ ...moved, version:3 })).toThrow(conflict)
  expect(() => move('a',{ ...moved, version:'2' })).toThrow(conflict)
  expect(() => move('a',{ ...moved, id:'unknown' })).toThrow(conflict)
  expect(() => move('a',{ ...moved, projectId:'b' })).toThrow(conflict)
  expect(move('a',moved)).toEqual(moved)
  expect(observations).toEqual([[WORKSPACE_SCOPE,'ticket',moved]])
  expect(store.all('a','ticket')).toEqual([])
  expect(store.get(WORKSPACE_SCOPE,'ticket','t')).toEqual(moved)
  store.observe(() => { throw Error('projection failed') })
  const restore = db.transaction(() => store.moveTicket(WORKSPACE_SCOPE,'a',{ ...original, version:3 }))
  expect(restore).toThrow('projection failed')
  expect(store.all('a','ticket')).toEqual([])
  expect(store.get(WORKSPACE_SCOPE,'ticket','t')).toEqual(moved)
})
