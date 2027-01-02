import {enableOfficial} from './official-plugins.js'
import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { agentRecipes } from '../packages/agent-plugins/recipes.js'
import pkg from '../plugins/qwen-code/package.json'
import { connection } from './http.js'

const {manifest,npm,id:recipeId} = agentRecipes[0]
const pluginId = manifest.id
const path = 'plugins/clients'
const list = path+'?pluginId='+pluginId
const config = {allowMcp:false,allowModel:false,allowNativeProjects:false}
const primary = {id:'bamboo',name:'Bamboo',status:'missing',supportsMcp:false}
const offer = {defaultHarnessId:primary.id,harnesses:[primary],sharedProjects:true,agentSetup:true}
const entry = {id:pluginId,name:manifest.name,pluginVersion:manifest.version,status:'ready',supportsMcp:false}

async function fixture(manual=false) {
  const home = mkdtempSync(join(tmpdir(),'dubhive-setup-'))
  const server = createServer({home,port:0,npmFetch:async () => Response.json({...pkg,dist:{integrity:npm.integrity}})})
  const owner = connection(server)
  const post = (key,body,status) => owner.request(key,{operationId:uid(),...body},status)
  await post('setup',{name:'Admin',password:uid()})
  await post('plugins',manual ? {action:'install',manifest} : {action:'installNpm',manifest,npm})
  const update = (enabled,revision) => post('plugins',{action:'update',id:pluginId,config,enabled,revision})
  await update(true,1)
  const read = () => owner.request(list)
  const {userId} = await read()
  async function register(actor=owner,pair='library/pair') {
    const {code} = await actor.request(pair,{operationId:uid()})
    const {token,deviceId} = await actor.client('register',{code,name:'Lab',workspace:'private',harness:primary.name,...offer})
    const {client} = connection(server,token)
    const poll = async fields => (await client('poll',{...offer,...fields})).setupTask
    await poll()
    const request = (action,status=200,extra={}) => post(path,{userId,deviceId,pluginId,revision:2,action,...extra},status)
    const report = (task,status,expected=200,extra={}) => client('setup',{id:task.id,status,...extra},expected)
    return {deviceId,poll,request,report}
  }
  return {register,read,update,post,owner,server,
    async [Symbol.asyncDispose]() {await server.stop();rmSync(home,{recursive:true,force:true})}}
}

test('only the owning workspace admin can schedule on an opted-in physical workspace Client',async () => {
  await using f = await fixture()
  const a = await f.register()
  const p = await f.post('projects',{name:'Private'})
  const direct = await f.register(f.owner,'projects/'+p.id+'/pair')
  const login = {name:'Project owner',password:uid()}
  const member = await f.post('users',login)
  await f.post('projects/'+p.id+'/grants',{role:'owner',subjectType:'user',subjectId:member.id})
  const other = connection(f.server)
  await other.request('login',login)
  const foreign = await f.register(other)
  await other.request(list,undefined,403)
  await other.request(path,{pluginId},403)
  await f.owner.request(list+'&project='+p.id,undefined,400)
  await direct.request('detect',403)
  await foreign.request('detect',403)
  await a.request('detect',403,{userId:member.id})
  await a.request('detect',400,{projectId:p.id})
  await a.request('detect',400,{command:'/bin/sh'})
  await a.request('detect',409,{revision:1})
  const {clients} = await f.read()
  expect(clients).toEqual([{id:a.deviceId,name:'Lab',managed:true,online:true,status:'unknown'}])
  await a.poll({agentSetup:false})
  await a.request('detect',403)
  expect((await f.read()).clients[0].managed).toBe(false)
})

test('only a fresh missing result can unlock a pinned install, and a receipt is not an inventory',async () => {
  await using f = await fixture()
  const a = await f.register(), b = await f.register()
  await a.request('install',409)
  const op = {operationId:uid()}
  const first = await a.request('detect',200,op)
  expect(first.recipe.id).toBe(recipeId)
  expect(await a.request('detect',200,op)).toEqual(first)
  await a.request('detect',409)
  expect(await b.poll()).toBeUndefined()
  const task = await a.poll()
  expect(task).toEqual({id:expect.any(String),pluginId,revision:2,action:'detect',recipeId})
  await b.report(task,'running',409)
  await a.report(task,'missing',409)
  await a.report(task,'running')
  expect(await a.poll()).toEqual(task)
  await a.report(task,'running')
  await a.report(task,'failed',400,{code:'arbitrary text'})
  await a.report(task,'missing')
  await a.request('install',400,{package:'untrusted'})
  await a.request('install')
  const install = await a.poll()
  expect(install.action).toBe('install')
  await a.report(task,'running',409)
  await a.report(install,'running')
  await a.report(install,'ready')
  const view = async () => (await f.read()).clients.find(c=>c.id===a.deviceId)
  expect((await view()).status).toBe('unknown')
  expect((await view()).task.status).toBe('running')
  expect(await a.poll({harnesses:[primary,entry]})).toBeUndefined()
  expect(await view()).toMatchObject({status:'ready',task:{status:'ready'}})
  await a.request('install',409)
})

test('local opt-out, plugin revision and device revocation stop in-flight setup',async () => {
  await using f = await fixture()
  const a = await f.register()
  await a.request('detect')
  const task = await a.poll()
  await a.report(task,'running')
  expect(await a.poll({agentSetup:false})).toBeUndefined()
  expect(await a.poll()).toBeUndefined()
  await a.report(task,'ready',409)
  await a.request('detect')
  const next = await a.poll()
  await a.report(next,'running')
  await f.update(false,2)
  await f.owner.request(list,undefined,409)
  await f.update(true,3)
  expect(await a.poll()).toBeUndefined()
  await a.report(next,'ready',409)
  await a.request('detect',200,{revision:4})
  const last = await a.poll()
  await f.post('library/devices/'+a.deviceId+'/revoke',{})
  await a.report(last,'running',403)
  expect((await f.read()).clients).toEqual([])
})

test('a pasted copy of a community manifest does not inherit npm installation authority',async () => {
  await using f = await fixture(true)
  const a = await f.register()
  expect((await f.read()).recipe).toBeUndefined()
  await a.request('detect')
  const task = await a.poll()
  expect(task.recipeId).toBeUndefined()
  await a.report(task,'running')
  await a.report(task,'missing')
  await a.request('install',409)
})

test('Bamboo setup requires platform support and publishes only usable model IDs to its owner',async () => {
  await using f = await fixture()
  const a = await f.register()
  const target = {pluginId:'bamboo',revision:1}
  const view = async () => (await f.owner.request(path+'?pluginId=bamboo')).clients[0]
  const offerBamboo = {supported:['bamboo'],installed:[],models:{}}
  const poll = (officialSetup,status='missing') => a.poll({officialSetup,harnesses:[{...primary,status}]})
  await a.request('detect',200,target)
  const check = await a.poll()
  await a.report(check,'running')
  await a.report(check,'missing')
  await a.request('install',409,target)
  await poll(offerBamboo)
  await a.request('install',200,target)
  const install = await poll(offerBamboo)
  expect(install.recipeId).toBe(agentRecipes.find(r=>r.pluginId==='bamboo').id)
  await a.report(install,'running')
  await a.report(install,'failed',200,{code:'login_required'})
  expect((await view()).task.status).toBe('running')
  const managed = {...offerBamboo,installed:['bamboo'],
    models:{bamboo:['local:q4','local:q4','vendor/model','https://example.org','a\nb',{},'/tmp/config']}}
  await poll(managed,'login_required')
  expect(await view()).toMatchObject({canLogin:true,task:{status:'login_required'}})
  expect((await view()).models).toBeUndefined()
  await a.request('detect',200,target)
  const verify = await poll(managed,'login_required')
  await a.report(verify,'running')
  await a.report(verify,'ready')
  await poll(managed,'ready')
  expect(await view()).toMatchObject({models:['local:q4','vendor/model'],task:{status:'ready'}})
  await a.poll({agentSetup:false,officialSetup:managed,harnesses:[{...primary,status:'ready'}]})
  expect(await view()).toMatchObject({managed:false,canLogin:false,installable:false})
  expect((await view()).models).toBeUndefined()
})

test('only an active login on the owning Client can display a short-lived provider link',async () => {
  await using f = await fixture()
  await enableOfficial(f.owner,'qoder')
  const a=await f.register(), b=await f.register()
  const qoder={id:'qoder',name:'Qoder CLI',status:'login_required',supportsMcp:false}
  const target={pluginId:qoder.id}
  const offer={harnesses:[primary,qoder],officialSetup:{supported:['qoder'],installed:['qoder'],web:['qoder']}}
  const view=async()=> (await f.owner.request(path+'?pluginId=qoder')).clients.find(c=>c.id===a.deviceId)
  await a.poll({...offer,officialSetup:{...offer.officialSetup,web:[]}})
  await a.request('login',409,target)
  await a.poll(offer)
  await b.poll(offer)
  await a.request('login',400,{...target,url:'https://qoder.com'})
  await a.request('login',400,{...target,projectId:uid()})
  await a.request('login',200,target)
  const task=await a.poll(offer)
  expect(task.action).toBe('login')
  await a.report(task,'running')
  const link='https://qoder.com/device/selectAccounts?'+new URLSearchParams({
    challenge:'a'.repeat(43),challenge_method:'S256',client_id:uid(),machine_id:uid(),nonce:uid(),sourceType:'CLI'})
  await b.report(task,'running',409,{link})
  for (const bad of [link+'&machine_token=private',link.replace('qoder.com','qoder.com.example.org'),
    link.replace('https:','http:'),link+'#fragment',link+'&challenge=duplicate',link.replace('/device','/other')])
    await a.report(task,'running',400,{link:bad})
  await a.report(task,'running',200,{link})
  expect((await view()).task.link).toBe(link)
  await a.request('cancel',409,{...target,taskId:uid()})
  await a.request('cancel',200,{...target,taskId:task.id})
  await a.report(task,'ready',409)
  expect((await view()).task).toEqual({status:'cancelled',id:task.id,action:'login'})
  await a.request('login',200,target)
  const again=await a.poll(offer)
  await a.report(again,'running',200,{link})
  await a.poll({...offer,agentSetup:false})
  await a.report(again,'ready',409)
  expect((await view()).task).toBeUndefined()
})

test('existing credentials, no model access and project-only enrollment cannot trigger sign-in',async () => {
  await using f = await fixture()
  await enableOfficial(f.owner,'codex')
  const a=await f.register()
  const p=await f.post('projects',{name:'Project'})
  const direct=await f.register(f.owner,'projects/'+p.id+'/pair')
  const pluginId='codex'
  const officialSetup={supported:[pluginId],installed:[pluginId],web:[pluginId]}
  await direct.poll({officialSetup})
  await direct.request('login',403,{pluginId})
  for (const status of ['ready','no_models','missing']) {
    await a.poll({officialSetup,harnesses:[primary,{...primary,id:'codex',name:'Codex',status}]})
    await a.request('login',409,{pluginId})
  }
})
