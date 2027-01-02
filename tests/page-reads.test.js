import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID as uid } from 'node:crypto'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-pages-'))
  const server = createServer({ home, port:0 })
  const admin = connection(server)
  const owner = await admin.request('setup',{name:'Owner', password:uid()})
  const project = await admin.request('projects',{name:'Desktop'})
  async function account(name, extra = {}) {
    const login = {name,password:uid()}
    const {id} = await admin.request('users',{...login,...extra})
    const actor = connection(server)
    await actor.request('login',login)
    return {...actor,id}
  }
  const grant = (actor,role) => admin.project(project,'grants',{subjectId:actor.id,subjectType:'user',role})
  return {admin,owner,project,account,grant,async [Symbol.asyncDispose]() {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}
const page = (actor,view,p,status) =>
  actor.request('board?view='+view+'&'+(p ? 'project='+p.id : 'scope=workspace'),undefined,status)
const views = ['projects','directory','personal','statistics','documents','preferences']

test('session and page reads exclude full ticket data, project configuration and unrelated catalogs',async()=>{
  await using f = await fixture()
  const {admin,owner,project} = f
  await admin.request('workspace/tickets',{operationId:uid(),title:'Workspace task',description:'Private body'.repeat(150)})
  await admin.project(project,'tickets',{operationId:uid(),title:'Desktop task',acceptance:'Acceptance detail'})
  await admin.project(project,'knowledge',{operationId:uid(),title:'Project document',content:'Note body'})
  const full = await admin.request('board?scope=workspace')
  const session = await admin.request('board?view=session')
  expect(session).toEqual({user:owner,setup:false})
  for (const view of views) {
    const data = await page(admin,view)
    expect(data).toMatchObject({view,user:owner,projectId:null,scope:'workspace',projects:[project],
      projectActions:full.projectActions,workspaceActions:full.workspaceActions})
    expect(data.workIndex.map(t=>t.title).sort()).toEqual(['Desktop task','Workspace task'])
    for (const key of ['tickets','assignments','devices','bots','users','artifacts','invitations','workflows','grants','chats','teams','repositories','triageSettings','teamUrl'])
      expect(data).not.toHaveProperty(key)
    const json = JSON.stringify(data)
    expect(json).not.toContain('Private body')
    expect(json).not.toContain('Acceptance detail')
    expect(json).not.toContain('Note body')
    expect(json.includes('Project document')).toBe(view === 'documents')
    if (view === 'projects') expect(data).toMatchObject({stats:full.stats,triageCount:full.triage.length,
      reviewCount:full.reviews.length,notifications:full.notifications})
  }
  await admin.request('board?view=unknown',undefined,400)
  await admin.request('board?view=directory',undefined,400)
  await page(admin,'directory',project,400)
  await page(admin,'people',null,400)
},15000)

test('project membership controls leads and document access, including after demotion and revocation',async()=>{
  await using f = await fixture()
  const {admin,project,account,grant} = f
  const member = await account('Member')
  const guest = await account('Guest',{guest:true,projectId:project.id})
  await admin.project(project,'tickets',{operationId:uid(),title:'Desktop only'})
  await admin.project(project,'knowledge',{operationId:uid(),title:'Notes',content:'Restricted content'})
  await member.request('me/knowledge',{operationId:uid(),title:'My notes',content:'Private'})
  await grant(member,'owner')
  const people = await page(member,'people',project)
  expect(Object.keys(people).sort()).toEqual(['leadCandidates','projectId','user'])
  expect(people.leadCandidates).toEqual((await member.board(project)).leadCandidates)
  await grant(member,'viewer')
  await page(member,'people',project,403)
  const docs = await page(member,'documents',project)
  expect(docs.knowledge[0].title).toBe('Notes')
  expect(docs.knowledge[0]).not.toHaveProperty('content')
  expect((await page(member,'documents')).privateDocuments.knowledge[0].title).toBe('My notes')
  expect(docs.projectActions[project.id]).toEqual({manage:false,dispatch:false})
  expect(JSON.stringify(await page(admin,'documents'))).not.toContain('My notes')
  await grant(member,null)
  await page(member,'documents',project,404)
  await page(member,'people',project,404)
  for (const view of views) {
    const data = await page(member,view)
    expect(data.projects).toEqual([])
    expect(data.workIndex).toEqual([])
    expect(JSON.stringify(data)).not.toContain(project.id)
    await page(guest,view,null,403)
  }
  await page(guest,'people',project,403)
},15000)
