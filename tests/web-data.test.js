import { expect, test } from 'bun:test'
import { editorReads, loadSnapshot, SessionChanged } from '../apps/web/data.js'

const user = { id:'u' }
const workspace = { user, projectId:null, scope:'workspace', tickets:[] }
const project = { user, projectId:'p', tickets:[{ id:'t' }] }

function reads(...responses) {
  const paths = []
  const controller = new AbortController()
  async function send(path, data, signal) {
    expect(signal).toBe(controller.signal)
    paths.push(path)
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next
  }
  const page = params => {
    if (params.get('scope') === 'workspace') params.set('library', '1')
    params.set('view', 'agents')
  }
  const load = options => loadSnapshot({ projectId:null, page, ...options }, controller.signal, send)
  return { paths, controller, load }
}

test('session discovery does not request workspace resources for anonymous users or guests', async () => {
  const signedOut = { setup:true, user:null }
  const login = reads(signedOut)
  expect((await login.load()).snapshot).toBe(signedOut)
  expect(login.paths).toEqual(['/board?view=session'])

  const guest = { id:'g', guest:true }
  const home = { ...project, user:guest }
  const landing = reads({ user:guest }, home)
  expect((await landing.load({ discover:true, projectId:'restricted' })).snapshot).toBe(home)
  expect(landing.paths).toEqual(['/board?view=session', '/board'])
})

test('page selectors run within the requested scope and previews keep the library on a full read', async () => {
  const data = reads({ user }, workspace, workspace, project)
  await data.load()
  await data.load({ actor:user, full:true })
  await data.load({ actor:user, tickets:project.tickets, projectId:'p' })
  expect(data.paths).toEqual(['/board?view=session', '/board?scope=workspace&library=1&view=agents',
    '/board?scope=workspace&library=1', '/board?project=p&view=agents'])
})

test('resolve deep links before reading stale projects and relocate open tickets under their new grants', async () => {
  const initial = reads({ id:'t', projectId:'p' }, project)
  expect((await initial.load({ ticket:'t', projectId:'old' })).snapshot).toBe(project)
  expect(initial.paths).toEqual(['/tickets/t/location', '/board?project=p'])

  const moved = { id:'t', projectId:null }
  for (const previous of [{ ...project, tickets:[] }, Object.assign(new Error(), { status:403 })]) {
    const data = reads(previous, moved, { ...workspace, tickets:[moved] })
    const result = await data.load({ ticket:'t', actor:user, tickets:project.tickets, projectId:'p' })
    expect(result.destination).toBe(moved)
    expect(data.paths).toEqual(['/board?project=p', '/tickets/t/location', '/board?scope=workspace'])
  }
})

test('superseded reads stop before issuing another request and reject a wrong user or scope', async () => {
  const data = reads({ user })
  const pending = data.load()
  data.controller.abort()
  await expect(pending).rejects.toMatchObject({ name:'AbortError' })
  expect(data.paths).toEqual(['/board?view=session'])
  await expect(reads({ user }, { ...workspace, user:{ id:'other' } }).load()).rejects.toBeInstanceOf(SessionChanged)
  await expect(reads({ ...project, user:{ id:'other' } }).load({ actor:user, projectId:'p' })).rejects.toBeInstanceOf(SessionChanged)
  await expect(reads(project).load({ actor:user })).rejects.toMatchObject({ status:403 })
  await expect(reads(workspace).load({ actor:user, tickets:project.tickets, projectId:'p' })).rejects.toMatchObject({ status:403 })
})

test('editor reads bind people and composer data to the requesting user and exact destination', async () => {
  let actor = user.id
  const paths = []
  const send = async path => {
    paths.push(path)
    return path.includes('project=') ? { ...project, leadCandidates:[user] } : workspace
  }
  const editor = editorReads(actor, () => actor, send)
  expect(await editor.projectPeople('p')).toEqual([user])
  expect(await editor.loadComposer(null)).toBe(workspace)
  expect((await editor.loadComposer('p')).projectId).toBe('p')
  expect(paths).toEqual(['/board?project=p&view=people', '/board?scope=workspace&view=compose', '/board?project=p&view=compose'])
  await expect(editor.projectPeople('other')).rejects.toThrow()
  const stale = editor.loadComposer('p')
  actor = 'other'
  await expect(stale).rejects.toThrow()
  await expect(editorReads(actor, () => actor, send).projectPeople('p')).rejects.toThrow()
  const noScope = editorReads(user.id, () => user.id, async () => ({ user, projectId:null }))
  await expect(noScope.loadComposer(null)).rejects.toThrow()
})
