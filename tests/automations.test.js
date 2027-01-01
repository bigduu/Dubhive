import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const at = ms => new Date(Date.now()+ms).toISOString()
async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-automation-'))
  const config = { home, port:0, clientPort:0 }
  let app = createServer(config)
  const site = { get url() { return app.url } }
  const owner = connection(site)
  const account = await owner.request('setup',{name:'负责人',password:crypto.randomUUID()})
  const project = await owner.request('projects',{name:'规则'})
  const post = (path,input,status) => owner.project(project,path,{operationId:crypto.randomUUID(),...input},status)
  const board = () => owner.board(project)
  const { code } = await post('pair')
  const { deviceId } = await connection(site).client('register',{code,name:'设备',workspace:'本地',harness:'ACP'})
  const bot = await post('bots',{name:'产品',instructions:'生成发布摘要',deviceId})
  const dispatch = {botId:bot.id,botRevision:bot.revision}
  const template = { title:'版本巡检',description:'整理变更',acceptance:'附测试结论' }
  const create = (extra,status) => post('automations',{name:'周期任务',kind:'webhook',template,dispatch,...extra},status)
  const rule = async key => (await board()).automations.find(r=>r.id===key)
  const control = async (key,action) => post('automations/'+key+'/'+action,{revision:(await rule(key)).revision})
  const hook = ({id,token},eventId,status,other={}) =>
    connection(site,token).request('hooks/'+id,{eventId,...other},status)
  const db = new Database(join(home,'space.sqlite'))
  return { db,app,owner,account,project,post,board,bot,dispatch,template,create,rule,control,hook,
    async restart() { await app.stop(); app=createServer(config) },
    async [Symbol.asyncDispose]() { db.close(); await app.stop(); rmSync(home,{recursive:true,force:true}) } }
}

test('bearer hook uses immutable template, unique receipts across restart, rotation and project scope',async()=>{
  await using f = await fixture()
  const request = {operationId:crypto.randomUUID()}
  const source = await f.create(request)
  expect(source.token).toBeTruthy()
  expect(await f.create(request)).toEqual({id:source.id})
  expect(JSON.stringify(await f.board())).not.toContain(source.token)
  expect(JSON.stringify(f.db.query('SELECT * FROM receipts').all())).not.toContain(source.token)
  await f.hook({ ...source,token:'invalid' },'external',401)
  await f.hook(source,'external',400,{title:'覆盖模板'})
  await connection({url:f.app.clientUrl},source.token).request('hooks/'+source.id,{eventId:'external'},404)
  const other = await f.owner.request('projects',{name:'独立'})
  await f.owner.project(other,'automations/'+source.id+'/cancel',{operationId:'wrong-project',revision:1},404)
  const results = await Promise.all(Array.from({length:8},()=>f.hook(source,'external')))
  expect(results.filter(r=>!r.duplicate)).toHaveLength(1)
  expect(new Set(results.map(r=>r.ticketId)).size).toBe(1)
  await f.restart()
  expect((await f.hook(source,'external')).duplicate).toBe(true)
  const renewed = await f.control(source.id,'rotate')
  await f.hook(source,'other',401)
  expect((await f.hook(renewed,'external')).duplicate).toBe(true)
  await f.hook(renewed,'other')
  const state = await f.board()
  expect(state.tickets).toHaveLength(2)
  expect(state.tickets[0]).toMatchObject({...f.template,status:'queued'})
  expect(state.assignments).toHaveLength(2)
  expect(state.automations[0].runs).toHaveLength(2)
  await f.control(source.id,'cancel')
  await f.hook(renewed,'extra',401)
})

test('pause consumes deliveries without dispatching, revoked bindings and stale revisions stop new work',async()=>{
  await using f = await fixture()
  const source = await f.create()
  await f.control(source.id,'pause')
  expect((await f.hook(source,'paused')).status).toBe('ignored')
  await f.control(source.id,'resume')
  expect((await f.hook(source,'paused')).duplicate).toBe(true)
  const intake = paused => f.post('tickets/intake',{ paused,revision:paused?0:1,reason:'暂停测试' })
  await intake(true)
  expect((await f.hook(source,'paused-project')).status).toBe('ignored')
  await intake(false)
  await f.hook(source,'paused-project')
  await f.post('bots',{...f.bot,instructions:'新要求'})
  expect((await f.rule(source.id)).status).toBe('attention')
  await f.hook(source,'after-change',409)
  await f.create({},409)
  expect((await f.board()).tickets).toEqual([])
})

test('durable clock fires with no browser or polling client and advances only once over downtime',async()=>{
  await using f = await fixture()
  const flow = await f.post('workflows',{name:'验证流程',steps:[{name:'执行',...f.dispatch}]})
  const {id} = await f.create({kind:'schedule',nextAt:at(500),interval:'hourly',
    dispatch:{workflowId:flow.id,workflowRevision:flow.revision}})
  const count = () => f.db.query("SELECT count(*) n FROM entities WHERE kind='assignment'").get().n
  const end=Date.now()+5000
  while(!count() && Date.now()<end) await Bun.sleep(100)
  expect(count()).toBe(1)
  expect((await f.board()).assignments[0].workflow.id).toBe(flow.id)
  expect(Date.parse((await f.rule(id)).nextAt)).toBeGreaterThan(Date.now())
  f.db.query("UPDATE automation_rules SET body=json_set(body,'$.nextAt',?) WHERE id=?").run(at(-10*3600000),id)
  await f.restart()
  await Promise.all([f.board(),f.board(),f.board()])
  expect(count()).toBe(2)
  const current = await f.rule(id)
  expect(current.runs).toHaveLength(2)
  expect(Date.parse(current.nextAt)).toBeGreaterThan(Date.now())
  await f.control(id,'pause')
  f.db.query("UPDATE automation_rules SET body=json_set(body,'$.nextAt',?) WHERE id=?").run(at(-3600000),id)
  await f.control(id,'resume')
  expect(count()).toBe(2)
},10000)

test('expired reply waits notify the owner and never start a late assignment',async()=>{
  await using f = await fixture()
  const t = await f.post('tickets',f.template)
  const spec = { kind:'reply',ticketId:t.id,version:t.version,dispatch:f.dispatch,memberId:f.account.id,deadline:at(3600000) }
  const { id }=await f.post('automations',spec)
  await f.post('automations',spec,409)
  f.db.query("UPDATE automation_rules SET body=json_set(body,'$.deadline',?) WHERE id=?").run(at(-1000),id)
  await f.post('tickets/'+t.id+'/comment',{version:1,body:'迟到的回复'})
  const b=await f.board()
  expect(b.automations[0].status).toBe('attention')
  expect(b.automations[0].reason).toContain('超时')
  expect(b.tickets[0].status).toBe('backlog')
  expect(b.notifications.unread).toBe(1)
  expect(b.assignments).toHaveLength(0)
})

test('a temporary loss of membership invalidates active rules and project dispatch alone cannot create schedules',async()=>{
  await using f = await fixture()
  const credentials = {name:'成员',password:crypto.randomUUID()}
  const actor = await f.owner.request('users',credentials)
  const grant = role=>f.post('grants',{subjectType:'user',subjectId:actor.id,role})
  const other = connection({url:f.app.url})
  await other.request('login',credentials)
  await grant('dispatcher')
  const create = status=>other.project(f.project,'automations',{ operationId:'create',kind:'webhook',name:'发布',
    template:f.template,dispatch:f.dispatch },status)
  await create(403)
  await grant('owner')
  const key = await create()
  await grant(null)
  await grant('owner')
  expect((await f.rule(key.id)).status).toBe('attention')
  await f.hook(key,'new-event',409)
  expect((await f.board()).assignments).toHaveLength(0)
})
