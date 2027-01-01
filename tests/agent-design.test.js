import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const op = data => ({operationId:crypto.randomUUID(),...data})
test('AI writing uses a private disposable job, validates runtime access and expires on withdrawal', async () => {
  const home = mkdtempSync(join(tmpdir(),'dubhive-design-'))
  const server = createServer({home,port:0})
  try {
    const owner = connection(server), peer = connection(server)
    await owner.request('setup',{name:'Owner',password:crypto.randomUUID()})
    const login = {name:'Peer',password:crypto.randomUUID()}
    const {id:member} = await owner.request('users',login)
    await peer.request('login',login)
    const {code} = await owner.request('library/pair',op())
    const {deviceId, token} = await owner.request('client/register',{name:'Workstation',workspace:'Tasks',code,harness:'Bamboo'})
    const {client} = connection(server,token)
    const native = {sessions:true,nativeSessions:true,sharedProjects:true}
    await client('poll',native)
    const path = 'workspace/chats/design'
    const payload = () => op({goal:'独立起草中文说明',deviceId})
    await peer.request(path,payload(),404)
    const grant = await owner.request('library/use',op({resourceId:deviceId,member,revision:1}))
    const task = payload()
    const {id} = await peer.request(path,task)
    expect(await peer.request(path,task)).toEqual({id})
    await owner.request(path+'/'+id+'/read',{},404)
    const project = await owner.request('projects',{name:'Product'})
    await owner.project(project,'chats/design',payload(),404)
    await owner.project(project,'chats/design/'+id+'/read',{},404)
    const read = () => peer.request(path+'/'+id+'/read',{})
    expect(await read()).toEqual({status:'queued'})
    const job = (await client('poll',native)).job
    expect(job).toMatchObject({id,retainSession:false,mcp:[],skills:[]})
    expect(job.bindingId).not.toBe(deviceId)
    await owner.request('library/unuse',op({resourceId:deviceId,member,grantId:grant.id}))
    expect((await client('poll',native)).job).toBeNull()
    await peer.request(path+'/'+id+'/read',{},404)
    await owner.request('library/use',op({resourceId:deviceId,member,revision:1}))
    await peer.request(path+'/'+id+'/read',{},409)
    const next = await owner.request(path,payload())
    await owner.request(path+'/'+next.id+'/cancel',{})
    expect((await client('poll',native)).job).toBeNull()
    expect((await owner.request('board?scope=workspace')).chats).toEqual([])
    const bot = {name:'编辑',instructions:'校对',deviceId}
    await owner.request('library/bots',op({...bot,avatar:'https://invalid.example/image.png'}),400)
    const saved = await owner.request('library/bots',op({...bot,avatar:'🦊'}))
    expect(saved.avatar).toBe('🦊')
    const link = await owner.request('library/grant',op({resourceId:saved.id,targetId:project.id,revision:1}))
    expect((await owner.board(project)).bots.find(b=>b.id===link.id)?.avatar).toBe('🦊')
    const updated = await owner.request('library/bots',op({...bot,id:saved.id,revision:1,avatar:'🚀'}))
    expect(updated.revision).toBe(1)
    expect((await owner.board(project)).bots.find(b=>b.id===link.id)?.avatar).toBe('🚀')
    const {code:pair} = await owner.project(project,'pair',{})
    const machine = await owner.request('client/register',{code:pair,name:'Local',workspace:'Project',harness:'Bamboo'})
    const local = connection(server,machine.token)
    await local.client('poll',native)
    const design = await owner.project(project,'chats/design',{...payload(),deviceId:machine.deviceId})
    const localJob = (await local.client('poll',native)).job
    expect(localJob).toMatchObject({id:design.id,projectId:project.id})
    await owner.request(path+'/'+design.id+'/read',{},404)
    await owner.project(project,'chats/design/'+design.id+'/cancel',{})
    expect((await local.client('poll',native)).job).toBeNull()
    const projectBot = {...bot,deviceId:machine.deviceId,avatar:'🦊'}
    const direct = await owner.project(project,'bots',projectBot)
    const edited = await owner.project(project,'bots',{...projectBot,id:direct.id,revision:1,avatar:null})
    expect(edited.revision).toBe(1)
    expect((await owner.board(project)).bots.find(b=>b.id===direct.id).avatar).toBeUndefined()
  } finally {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }
})

test('conversation starters follow chat grants without changing the recipe or authorizing a session', async () => {
  const home = mkdtempSync(join(tmpdir(),'dubhive-starters-'))
  const server = createServer({home,port:0})
  try {
    const owner=connection(server), peer=connection(server)
    await owner.request('setup',{name:'Owner',password:crypto.randomUUID()})
    const credentials={name:'Member',password:crypto.randomUUID()}
    const member=await owner.request('users',credentials)
    await peer.request('login',credentials)
    const {code}=await owner.request('library/pair',op())
    const {token,deviceId}=await owner.request('client/register',{name:'Mac',workspace:'Install',harness:'Bamboo',code})
    await connection(server,token).client('poll',{sessions:true,nativeSessions:true,sharedProjects:true})
    const save=(payload,status)=>owner.request('library/bots',op({...bot,...payload}),status)
    const bot={name:'校对',instructions:'核对说明',deviceId,workspaceShared:true}
    const one={label:'检查安装步骤',prompt:'逐项核对本地安装说明。'}
    for (const starters of [42,[one,one,one,one],[{...one,label:''}],[{...one,prompt:' '}],
      [{...one,label:'a'.repeat(81)}],[{...one,prompt:'b'.repeat(4001)}],[{...one,memberIds:[]} ]])
      await save({starters},400)
    const {id,revision}=await save({starters:[one]})
    const index=async actor=>(await actor.request('board?hub=personal')).personal
    expect((await index(owner))[0].bots[0].starters).toEqual([one])
    expect(await index(peer)).toEqual([])
    expect(JSON.stringify(await peer.request('board?scope=workspace'))).not.toContain(one.prompt)
    const project=await owner.request('projects',{name:'客户端'})
    await owner.project(project,'grants',{subjectType:'user',subjectId:member.id,role:'dispatcher'})
    await owner.request('library/grant',op({resourceId:id,targetId:project.id,revision}))
    expect((await index(peer)).find(p=>p.projectId===project.id).bots[0].starters).toEqual([one])
    const updated=await save({id,revision,starters:[{...one,label:'更新步骤'}]})
    expect(updated.revision).toBe(revision)
    expect((await peer.board(project)).bots[0].starters[0].label).toBe('更新步骤')
    await save({id,revision,starters:[]},409)
    await save({id,revision,sharingRevision:updated.sharingRevision,starters:[]})
    expect((await peer.board(project)).bots[0].starters).toBeUndefined()
    expect((await index(owner))[0].chats).toEqual([])
  } finally {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }
})
