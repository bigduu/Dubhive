import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { bindings } from '../apps/web/harnesses.js'
import { enableOfficial } from './official-plugins.js'
import { connection } from './http.js'

async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-compose-'))
  const server = createServer({home,port:0})
  const admin = connection(server), member = connection(server)
  await admin.request('setup',{name:'管理员',password:uid()})
  const login = {name:'成员',password:uid()}
  const {id} = await admin.request('users',login)
  await member.request('login',login)
  return {admin,member,id,server,async [Symbol.asyncDispose]() {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}

const compose = (actor,p,status) => actor.request('board?view=compose&'+(p ? 'project='+p.id : 'scope=workspace'),undefined,status)

test('composition reads only dispatchable dependencies and only local parent/child metadata',async()=>{
  await using f = await fixture()
  const {admin,member,id} = f
  const project = name => admin.request('projects',{name})
  const local = await project('前端'), other = await project('后端'), hidden = await project('未授权项目')
  const grant = (p,role) => admin.project(p,'grants',{subjectType:'user',subjectId:id,role})
  await grant(local,'dispatcher')
  await grant(other,'dispatcher')
  const create = (p,title) => admin.project(p,'tickets',{operationId:uid(),title,description:'正文不可见',acceptance:'验收项不可见'})
  const parent = await create(local,'本地待办'), cross = await create(other,'跨项目待办')
  await create(hidden,'内部待办')
  await admin.project(local,'tickets/'+parent.id+'/comment',{operationId:uid(),version:parent.version,body:'内部评论'})
  const goal = await admin.project(local,'goals',{title:'本地目标'})
  await admin.project(other,'goals',{title:'其他目标'})
  const shared = await admin.request('workspace/tickets',{operationId:uid(),title:'工作空间待办'})
  const board = await compose(member,local)
  expect(board).toMatchObject({view:'compose',projectId:local.id,user:{id},goals:[{id:goal.id,title:goal.title}]})
  expect(board.workIndex).toHaveLength(3)
  expect(board.workIndex.find(t=>t.id===parent.id)).toMatchObject({projectId:local.id,version:parent.version,status:'backlog',title:parent.title})
  expect(board.workIndex.find(t=>t.id===cross.id)).toMatchObject({projectId:other.id,version:null,title:cross.title})
  expect(board.workIndex.find(t=>t.id===shared.id)).toMatchObject({projectId:null,version:null,title:shared.title})
  for (const secret of ['正文不可见','验收项不可见','内部评论','其他目标',hidden.id,'内部待办'])
    expect(JSON.stringify(board)).not.toContain(secret)
  for (const key of ['assignments','artifacts','chats','knowledge','triageOptions','ticketCatalog','teamUrl'])
    expect(board).not.toHaveProperty(key)
  await grant(other,'viewer')
  expect((await compose(member,local)).workIndex.some(t=>t.id===cross.id)).toBe(false)
  await compose(member,other,403)
  await compose(member,hidden,404)
  await compose(connection(f.server),local,401)
})

test('workspace composition keeps recipes private and omits plans after an agent grant is revoked',async()=>{
  await using f = await fixture()
  const {admin,member,server} = f
  const post = (path,data) => admin.request(path,{operationId:uid(),...data})
  const {code} = await post('library/pair')
  const {token,deviceId} = await admin.client('register',{code,name:'工作机',harness:'ACP',workspace:'原有工作目录'})
  await connection(server,token).client('poll',{sharedProjects:true,sessions:true,nativeSessions:true})
  const skill = await post('library/skills',{name:'私有规范',text:'内部规范正文'})
  const bot = name => post('library/bots',{deviceId,name,instructions:'内部指引',workspaceShared:true,projectSkills:[{id:skill.id,revision:1}]})
  const dev = await bot('开发'), qa = await bot('测试')
  const steps = [dev,qa].map(b=>({name:b.name,botId:b.id,botRevision:b.revision,instructions:b.name}))
  const flow = await post('workspace/workflows',{name:'交付流程',steps})
  await post('workspace/workflows/default',{revision:0,defaultId:flow.id})
  const board = await compose(member)
  expect(board).toMatchObject({scope:'workspace',projectId:null,projects:[],goals:[],projectSkills:[],
    workflows:[{id:flow.id}],workflowSettings:{defaultId:flow.id}})
  expect(board.bots).toHaveLength(2)
  expect(board.devices).toHaveLength(1)
  for (const value of [deviceId,token,'内部指引','原有工作目录',skill.id,'私有规范','内部规范正文'])
    expect(JSON.stringify(board)).not.toContain(value)
  const owner = await compose(admin)
  expect(owner.projectSkills).toEqual([{id:skill.id,versions:[{revision:1,name:'私有规范'}]}])
  expect(JSON.stringify(owner)).not.toContain('内部规范正文')
  await post('library/bots',{...dev,workspaceShared:false})
  const after = await compose(member)
  expect(after.workflows).toEqual([])
  expect(after.workflowSettings.defaultId).toBeNull()
  expect(after.bots.map(b=>b.id)).toEqual([qa.id])
})

test('a project preview includes only usable harnesses, and conceals a private handoff target',async()=>{
  await using f = await fixture()
  const {admin,member,id} = f
  await enableOfficial(admin,'codex')
  const project = await admin.request('projects',{name:'交接'})
  const post = (path,data) => admin.project(project,path,{operationId:uid(),...data})
  await post('grants',{subjectType:'user',subjectId:id,role:'dispatcher'})
  const {code} = await post('pair')
  const bamboo = {id:'bamboo',name:'Bamboo',status:'ready',supportsMcp:false}
  const codex = {...bamboo,id:'codex',name:'Codex'}
  const {deviceId} = await admin.client('register',{code,name:'项目设备',workspace:'工作区',harness:'Bamboo',
    defaultHarnessId:'bamboo',harnesses:[bamboo,codex]})
  const open = await post('bots',{deviceId,name:'开发',harnessId:'codex',instructions:'实现功能'})
  const closed = await post('bots',{deviceId,name:'私有审查',instructions:'私有指引',access:{mode:'private'}})
  const steps = [open,closed].map(b=>({name:b.name,botId:b.id,botRevision:b.revision}))
  const flow = await post('workflows',{name:'受限工作流',steps})
  const lane = {id:'custom-'+uid(),name:'交接',stage:'backlog',hidden:false,
    handoff:{kind:'workflow',id:flow.id,revision:flow.revision}}
  await post('columns',{revision:0,columns:[...(await admin.board(project)).boardColumns,lane]})
  const board = await compose(member,project)
  const choices = bindings(board)
  expect(choices.size).toBe(1)
  expect(choices.get(open.id).harness).toEqual(codex)
  expect(board.boardColumns.find(c=>c.id===lane.id).handoff).toEqual({kind:'unavailable'})
  for (const value of ['Bamboo',closed.name,closed.id,closed.instructions,flow.name,flow.id])
    expect(JSON.stringify(board)).not.toContain(value)
  const owner = await compose(admin,project)
  expect(bindings(owner).size).toBe(2)
  expect(owner.boardColumns.find(c=>c.id===lane.id).handoff).toEqual(lane.handoff)
})
