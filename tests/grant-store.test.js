import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { grantStore, agentHandle, projectPins } from '../apps/server/storage/grant.js'
import { workspaceStore } from '../apps/server/storage/workspace.js'

test('a binding and its pinned versions are scoped to the destination even with equal local IDs', () => {
  using db = new Database(':memory:')
  const resources = workspaceStore(db)
  const grants = grantStore(db)
  for (const target of ['alpha','beta']) {
    resources.link({key:target+'-bot',target,actor:'owner',kind:'bot',resource:'agent',
      device:'client',binding:'local',revision:3,refs:[{id:'doc',revision:1}]})
  }
  expect(grants.revoke('beta','alpha-bot','now')).toBe(0)
  expect(agentHandle(db,'alpha','agent',3)).toBe('alpha-bot')
  grants.revokeBinding('alpha','local','now')
  expect(agentHandle(db,'alpha','agent',3)).toBeUndefined()
  expect(projectPins(db,'alpha').size).toBe(0)
  expect(agentHandle(db,'beta','agent',3)).toBe('beta-bot')
  expect(agentHandle(db,'beta','agent',2)).toBeUndefined()
  expect(projectPins(db,'beta').get('doc')).toBe('bot')
})
