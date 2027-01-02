import { test, expect } from 'bun:test'
import { selectAssignment } from '../apps/server/assignment-queue.js'
import { assignmentOffer } from '../apps/server/assignment-client.js'

const all = { advertised:true, sessions:true, native:true }
const queued = { status:'queued', harnessId:'bamboo', id:'new' }

test('an incompatible live or unresolved claim blocks all other offers including Triage', () => {
  for (const status of ['running','unknown']) {
    const owner = { id:'owner', status, harnessId:'codex', sessions:true, thread:{ previousId:'prior' } }
    for (const missing of ['advertised','sessions','native']) {
      expect(selectAssignment([queued,owner], 'bamboo', { ...all, [missing]:false }))
        .toEqual({busy:true, assignment:null})
    }
    expect(selectAssignment([queued,owner], 'bamboo', all)).toEqual({busy:true, assignment:owner})
  }
})

test('an idle device selects the earliest compatible queued assignment, never a future reservation', () => {
  const pending = [
    { ...queued, status:'scheduled' },
    { ...queued, id:'other', harnessId:'codex' },
    { ...queued, id:'resume', nativeSessions:true },
  ]
  const client = { advertised:false, sessions:true, native:false }
  expect(selectAssignment(pending, 'bamboo', client)).toEqual({busy:false, assignment:null})
  const jobs = [...pending, queued, { ...queued, id:'last' }]
  expect(selectAssignment(jobs, 'bamboo', client).assignment.id).toBe('new')
  expect(selectAssignment(jobs, 'bamboo', { ...client, native:true }).assignment.id).toBe('resume')
  expect(selectAssignment(jobs, 'bamboo', all).assignment.id).toBe('other')
})

test('a revoked offer retains only the stop envelope even when every capability was negotiated', () => {
  const assignment = { ...queued, generation:3, status:'unknown', claimId:'claim', sessionId:'private',
    sessions:true, nativeSessions:true, thread:{id:'thread'}, instruction:'fix', prompt:'private',
    skills:['skill'], mcp:['mcp'], git:{base:'base'}, stopRequest:{reason:'private'} }
  expect(assignmentOffer('scope', assignment, all, true)).toEqual({
    id:'new', projectId:'scope', generation:3, started:true, stopRequested:true,
    revoked:true, prompt:'', skills:[], mcp:[],
  })
})
