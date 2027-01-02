import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createAccessStore, workflowReviewers, waitMembers } from '../apps/server/storage/access.js'
import { createAccountStore } from '../apps/server/storage/account.js'
import { createViewStore } from '../apps/server/storage/view.js'

function fixture(db) {
  const access = createAccessStore(db)
  const accounts = createAccountStore(db)
  for (const id of ['admin','member','guest']) {
    accounts.create({id, name:id, admin:id==='admin', guest:id==='guest'}, 'unused')
  }
  for (const id of ['one','two']) access.createProject(id,id)
  return (project, subjectId, role) => access.setGrant(project, {subjectType:'user',subjectId,role})
}

test('workflow reviewers and wait participants resolve current rights in the requested scope', () => {
  using db = new Database(':memory:')
  const grant = fixture(db)
  const reviewers = workflowReviewers(db)
  const participants = waitMembers(db)
  grant('one','member','dispatcher')
  grant('two','member','reviewer')
  grant('one','guest','viewer')
  expect(reviewers(WORKSPACE_SCOPE).map(u=>u.id)).toEqual(['admin','member'])
  expect(reviewers('one')).toEqual([])
  expect(participants('one').map(u=>u.id)).toEqual(['member'])
  expect(reviewers('two').map(u=>u.id)).toEqual(['member'])
  grant('two','member',null)
  expect(reviewers('two')).toEqual([])
  expect(participants('two')).toEqual([])
})

test('only a view owner can replace its project audience, including when the reader is a workspace admin', () => {
  using db = new Database(':memory:')
  const grant = fixture(db)
  const views = createViewStore(db)
  for (const project of ['one','two']) {
    grant(project,'member','owner')
    grant(project,'admin','viewer')
  }
  const view = {id:'v', scope:'issues', projectId:null, name:'shared', visibility:'shared', revision:1, definition:'{}'}
  views.save('member',view,['one','two'])
  expect(views.save('admin',{...view, revision:2, visibility:'private'},[])).toBe(false)
  views.remove('admin','v')
  expect(views.read('admin','v').sharedProjects).toEqual(['one','two'])
  grant('two','admin',null)
  expect(views.visible('admin')).toEqual([])
})
