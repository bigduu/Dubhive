import { expect, test } from 'bun:test'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { httpReads } from '../apps/server/http-reads.js'

const teamUrl = 'https://team.example'
function read(snapshot, subscribe) {
  const get = httpReads({ snapshot, subscribe, addresses:{ teamUrl } })
  return async (query, teamRequest = false, path = '/api/board') => {
    const req = new Request(teamUrl + path + '?' + query)
    const params = new URL(req.url).searchParams
    const response = await get(req, null, { path, params, teamRequest })
    return response.json()
  }
}

test('board requests select the exact context and serialize a public workspace without mutating the source', async () => {
  const state = Object.freeze({ setup:false, user:{ admin:true }, projectId:WORKSPACE_SCOPE })
  const board = read((req, project, options) => {
    expect(project).toBe(WORKSPACE_SCOPE)
    expect(options).toEqual({ view:null, directory:true, hub:null, agent:'writer' })
    return state
  })
  const result = await board('scope=workspace&library=1&agent=writer')
  expect(result).toEqual({ setup:false, user:state.user, projectId:null, scope:'workspace', teamUrl })
  const member = read(() => ({ user:{admin:false}, projectId:'p' }))
  expect(await member('project=p')).not.toHaveProperty('teamUrl')
})

test('session, people and compose do not inherit administrator listener settings', async () => {
  const state = { setup:false, user:{admin:true}, projectId:'p' }
  const board = read((req, project, options) => {
    expect(options.view).toBe(new URL(req.url).searchParams.get('view'))
    return state
  })
  expect(await board('view=session')).toEqual({ setup:false, user:state.user })
  for (const view of ['people','compose']) expect(await board('project=p&view=' + view)).toEqual(state)
  const bootstrap = read(() => ({setup:true, user:null}))
  expect(await bootstrap('view=session',true)).toEqual({ setup:false, user:null, localSetupRequired:true })
  expect(await bootstrap('view=session')).toEqual({ setup:true, user:null })
})

test('ambiguous selectors are rejected before reading a snapshot or opening an event stream', async () => {
  const unexpected = () => { throw new Error('unexpected data access') }
  const get = read(unexpected, unexpected)
  for (const key of ['project','scope','view','library','hub','agent']) {
    const value = key === 'scope' ? 'workspace' : 'a'
    await expect(get(key + '=' + value + '&' + key + '=b')).rejects.toMatchObject({ status:400 })
  }
  await expect(get('project=a&project=b',false,'/api/events')).rejects.toMatchObject({ status:400 })
  await expect(get('project=a&scope=workspace')).rejects.toMatchObject({ status:400 })
})
