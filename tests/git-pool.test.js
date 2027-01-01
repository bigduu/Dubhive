import {expect,test} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID as uid} from 'node:crypto'
import {createServer} from '../apps/server/index.js'
import {connection} from './http.js'

const protocol={sharedProjects:true,sameProjectBindings:true,sessions:true,nativeSessions:true}
const post=(user,p,path,body={},status)=>user.project(p,path,{operationId:uid(),...body},status)
const entry=(projectId,base,repo)=>({projectId,key:uid(),git:{repository:'source',base:base.repeat(40),
  branch:'main',check:'go test',transport:'local',publish:{repo,prefix:'ci/',transport:'local'}}})

async function fixture() {
  const home=mkdtempSync(join(tmpdir(),'dubhive-git-pool-'))
  let app=createServer({port:0,home})
  const site={get url(){return app.url}}
  const owner=connection(site)
  await owner.request('setup',{name:'管理员',password:uid()})
  const project=name=>owner.request('projects',{name})
  const legacy=await project('已登记的直连项目')
  const {code}=await post(owner,legacy,'pair')
  const old=entry(legacy.id,'c','old/source')
  const {token,deviceId}=await connection(site).client('register',{code,git:old.git,name:'工作站',workspace:'直连副本',harness:'ACP'})
  const a=await project('文档'), b=await project('站点')
  const left=entry(a.id,'a','team/docs'), right=entry(b.id,'b','team/web')
  const {client}=connection(site,token)
  const poll=(input={},status)=>client('poll',{...protocol,gitPool:[left,right],...input},status)
  const library=async()=> (await owner.request('board?library=1')).library
  const authorize=async(p,resourceId=deviceId)=>owner.request('library/grant',{operationId:uid(),resourceId,targetId:p.id,revision:1})
  const approve=(p,handle,row,revision=0,status)=>post(owner,p,'repositories',{alias:'source',name:'主仓库',
    base:row.git.base,branch:'main',deviceIds:[handle.bindingId],repositoryKeys:{[handle.bindingId]:row.key},revision},status)
  const bot=(p,d)=>post(owner,p,'bots',{name:'开发',instructions:'按验收标准交付',deviceId:d})
  const workflow=(p,id,status)=>post(owner,p,'workflows',{name:'开发',steps:[{botId:id,botRevision:1,mode:'write',name:'实现'}]},status)
  const start=(p,flow,status)=>post(owner,p,'tickets',{title:'编写测试',acceptance:'通过回归测试',
    dispatch:{workflowId:flow.id,workflowRevision:1}},status)
  return {site,legacy,owner,library,client,deviceId,a,b,left,right,poll,approve,authorize,bot,workflow,start,
    async restart(){await app.stop();app=createServer({port:0,home})},
    async [Symbol.asyncDispose](){await app.stop();rmSync(home,{recursive:true,force:true})}}
}

test('a direct Git Client shares only locally approved project checkouts, never a sibling or the original registration',async()=>{
  await using f=await fixture()
  const {site,owner,legacy,deviceId,client,a,b,left,right,poll,approve,authorize,bot,workflow,start}=f
  const credentials={name:'审查者',password:uid()}
  const reviewer=connection(site)
  const user=await owner.request('users',credentials)
  await reviewer.request('login',credentials)
  await post(owner,a,'grants',{role:'reviewer',subjectType:'user',subjectId:user.id})
  await poll()
  expect((await owner.board(a)).gitOptions).toEqual([])
  const runtime=(await f.library()).items.find(item=>item.id===deviceId)
  expect(runtime.canShare).toBe(true)
  const first=await authorize(a)
  const agent=await bot(legacy,deviceId)
  const second=await authorize(b,agent.id)
  expect((await owner.board(a)).gitOptions).toEqual([{deviceId:first.bindingId,key:left.key,git:left.git}])
  expect((await reviewer.board(a)).gitOptions).toBeUndefined()
  expect((await owner.board(b)).devices[0].git).toBeUndefined()
  expect(JSON.stringify(await reviewer.board(a))).not.toContain(b.id)
  for(const other of [right.key,right.git.base,right.git.publish.repo,'直连副本','old/source'])
    expect(JSON.stringify(await owner.board(a))).not.toContain(other)
  await post(reviewer,a,'repositories',{},403)
  await approve(a,first,right,0,409)
  await approve(a,second,right,0,404)
  await poll({gitPool:[left,{...left,key:uid()}]},400)
  await poll({gitPool:[{...left,git:{...left.git,path:'/tmp'}}]},400)
  await approve(a,first,left)
  expect(JSON.stringify(await reviewer.board(a))).not.toContain(left.key)
  await approve(b,second,right)
  const dev=await bot(a,first.bindingId)
  const one=await workflow(a,dev.id),two=await workflow(b,second.id)
  await start(a,one)
  await start(b,two)
  await f.restart()
  const {job}=await poll()
  const expected=job.projectId===a.id ? left:right
  const wrong=expected===left ? second:first
  expect(job.repositoryKey).toBe(expected.key)
  expect(job.git.base).toBe(expected.git.base)
  const key={id:job.id,generation:job.generation,claimId:uid(),bindingId:job.bindingId}
  await client('start',{...protocol,...key,bindingId:wrong.bindingId},404)
  await client('start',{...protocol,...key})
  const session={...key,sessionId:uid()}
  await client('report',{...session,status:'running',sessionMode:'new',resumable:true})
  await post(owner,expected===left?a:b,'repositories',{revision:1,alias:'source',branch:'main',name:'主仓库',
    base:job.git.base,deviceIds:[]},409)
  const removal={gitPool:[expected===left ? right:left]}
  expect((await poll({...removal,executing:key})).job).toMatchObject({stopRequested:true,prompt:''})
  await client('report',{...session,status:'stopped'})
  const other=(await poll()).job
  expect(other.bindingId).toBe(wrong.bindingId)
  expect(other.repositoryKey).not.toBe(expected.key)
  const oldProject=await owner.board(legacy)
  expect(oldProject.devices[0].git.repository).toBe('source')
  expect(oldProject.devices[0].git.base).toBe('c'.repeat(40))
})

test('a late commit after local withdrawal ends the original claim without creating a delivery',async()=>{
  await using f=await fixture()
  const {owner,a,left,client,poll,approve,authorize,bot,workflow,start}=f
  await poll()
  const handle=await authorize(a)
  await approve(a,handle,left)
  await start(a,await workflow(a,(await bot(a,handle.bindingId)).id))
  const {job}=await poll()
  const key={id:job.id,generation:job.generation,claimId:uid(),bindingId:job.bindingId}
  await client('start',{...protocol,...key})
  const session={...key,sessionId:uid()}
  await client('report',{...session,status:'running',sessionMode:'new',resumable:true})
  await poll({gitPool:[],executing:key})
  const late={...session,status:'completed',summary:'不应出现的交付',git:{
    head:'d'.repeat(40),ref:'refs/heads/dubhive/'+job.git.runId+'/'+job.id}}
  await client('report',{...late,sessionId:uid()},409)
  await client('report',late)
  await client('report',late)
  const board=await owner.board(a)
  expect(board.tickets[0].status).toBe('backlog')
  expect(JSON.stringify(board)).not.toContain(late.summary)
  expect(JSON.stringify(board)).not.toContain(late.git.head)
})

test('a new local approval or project rebind cannot reactivate a workflow or resume its original session',async()=>{
  await using f=await fixture()
  const {owner,a,left,right,poll,approve,authorize,bot,workflow,start}=f
  await poll()
  const handle=await authorize(a)
  await approve(a,handle,left)
  const agent=await bot(a,handle.bindingId)
  const old=await workflow(a,agent.id)
  await start(a,old)
  const prior=left.key
  left.key=uid()
  expect((await poll()).job).toBeNull()
  const invalid=await owner.board(a)
  expect(invalid.tickets[0].status).toBe('backlog')
  expect(invalid.devices[0].repositoryUnavailable).toBe(true)
  await approve(a,handle,{...left,key:prior},1,409)
  await approve(a,handle,left,1)
  await start(a,old,409)
  const fresh=await workflow(a,agent.id)
  await post(owner,a,'repositories',{alias:'source',name:'文档',branch:'main',base:left.git.base,deviceIds:[],revision:2})
  expect((await owner.board(a)).devices[0].git).toBeUndefined()
  await approve(a,handle,left,3)
  await start(a,fresh,409)
  await start(a,await workflow(a,agent.id))
  expect((await poll()).job.repositoryKey).toBe(left.key)
  expect((await poll({gitPool:[right]})).job).toBeNull()
})

test('publication uses the authorized binding, source, approved destination and exact writer receipt after restart',async()=>{
  await using f=await fixture()
  const {owner,a,b,left,right,client,poll,approve,authorize,bot,workflow,start}=f
  await poll()
  const handle=await authorize(a), peer=await authorize(b)
  await approve(a,handle,left)
  await approve(b,peer,right)
  const flow=await workflow(a,(await bot(a,handle.bindingId)).id)
  await start(a,flow)
  const {job}=await poll()
  const key={id:job.id,generation:job.generation,claimId:uid(),bindingId:job.bindingId}
  await client('start',{...protocol,...key})
  const session={...key,sessionId:uid()}
  await client('report',{...session,status:'running',sessionMode:'new',resumable:true})
  const sha='d'.repeat(40)
  await client('report',{...session,status:'completed',summary:'已交付',git:{head:sha,ref:'refs/heads/dubhive/'+job.git.runId+'/'+job.id}})
  const ticket=(await owner.board(a)).tickets[0]
  const link=await post(owner,a,'connections',{action:'create',name:'文档',kind:'github',repo:'team/docs',
    workflow:'.github/workflows/test.yml',alias:'source',prefix:'ci/'})
  await post(owner,a,'automations',{ticketId:ticket.id,version:ticket.version,instruction:'修复',kind:'ci',ciMode:'repair',
    deadline:new Date(Date.now()+3600000).toISOString(),sha,connectionId:link.id,publishRevision:1})
  await f.restart()
  const {publication:p}=await poll({canPublish:true})
  expect(p).toMatchObject({sha,assignmentId:job.id,projectId:a.id,bindingId:handle.bindingId,repositoryKey:left.key,repo:'team/docs'})
  await client('publication',{...p,status:'published',bindingId:peer.bindingId},403)
  await client('publication',{...p,status:'published',repositoryKey:right.key},403)
  await client('publication',{...p,status:'published'})
  expect((await poll({canPublish:true})).publication).toBeUndefined()
})
