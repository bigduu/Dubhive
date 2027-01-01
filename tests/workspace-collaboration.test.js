import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const post=(actor,path,data,status)=>actor.request(path,{operationId:uid(),...data},status)
const board=actor=>actor.request('board?scope=workspace&hub=rules')
const ref=bot=>({botId:bot.id,botRevision:bot.revision})
async function fixture() {
  const home=mkdtempSync(join(tmpdir(),'dubhive-workspace-collab-'))
  const server=createServer({home,port:0})
  const owner=connection(server)
  await owner.request('setup',{name:'主管',password:uid()})
  const member=connection(server)
  const account={name:'协作者',password:uid()}
  const user=await owner.request('users',account)
  await member.request('login',account)
  const {code}=await owner.request('library/pair',{})
  const {token,deviceId}=await owner.client('register',{code,name:'工作机',harness:'Bamboo',workspace:'本机目录'})
  const {client}=connection(server,token)
  const native={sharedProjects:true,sessions:true,nativeSessions:true}
  const poll=async()=> (await client('poll',native)).job
  await poll()
  const bot=(name,shared=true)=>post(owner,'library/bots',{deviceId,name,instructions:'隔离指令',workspaceShared:shared})
  const leader=await bot('队长'),helper=await bot('编辑')
  const roster={name:'文案组',leader:ref(leader),members:[{...ref(helper),role:'校对'}]}
  const grant=(p,agent)=>post(owner,'library/grant',{targetId:p.id,resourceId:agent.id,revision:agent.revision})
  const complete=async (job,summary)=>{
    const claim={id:job.id,generation:job.generation,claimId:uid(),bindingId:job.bindingId}
    await client('start',{...native,...claim})
    const key={...claim,sessionId:'session-'+job.thread.id}
    await client('report',{...key,status:'running',sessionMode:job.thread.previousId?'resumed':'new',resumable:true})
    await client('report',{...key,status:'completed',summary})
  }
  const review=async id=>{
    const ticket=(await board(owner)).tickets.find(t=>t.id===id)
    await post(owner,'workspace/tickets/'+id+'/review',{version:ticket.version,assignmentId:ticket.assignmentId,
      decision:'accept',note:'已核对'})
  }
  return {owner,member,user,bot,leader,helper,roster,grant,poll,complete,review,
    hook:(rule,eventId)=>connection(server,rule.token).request('hooks/'+rule.id,{eventId}),
    async [Symbol.asyncDispose](){await server.stop();rmSync(home,{recursive:true,force:true})}}
}

test('workspace squad splits without projects and resumes only its own leader session after child review',async()=>{
  await using f=await fixture()
  const {owner,member,leader,helper,roster,poll,complete,review}=f
  const privateBot=await f.bot('私有',false)
  await post(owner,'workspace/collaboration/squads',{...roster,leader:ref(privateBot)},409)
  const squad=await post(member,'workspace/collaboration/squads',roster)
  expect(squad.creatorId).toBe(f.user.id)
  const ticket=await post(member,'workspace/tickets',{title:'文案核对',acceptance:'交付报告'})
  const data={ticketId:ticket.id,version:ticket.version,squadId:squad.id,squadRevision:1,confirm:true,autonomous:true}
  await post(member,'workspace/collaboration/assign',{...data,gitWorkflow:{workflowId:uid(),workflowRevision:1}},409)
  await post(member,'workspace/collaboration/assign',data)
  const first=await poll()
  expect(first.prompt).toContain(helper.id)
  await complete(first,JSON.stringify({tasks:[{botId:helper.id,title:'检查',description:'范围',acceptance:'结论'}]}))
  const child=await poll()
  expect(child.thread.id).not.toBe(first.thread.id)
  await complete(child,'校对完成')
  await review(child.thread.ticketId)
  const resume=await poll()
  expect(resume.thread.previousId).toBe(first.id)
  expect(resume.thread.id).toBe(first.thread.id)
  await complete(resume,'总结通过')
  await review(ticket.id)
  const state=await board(owner)
  expect(state.tickets.map(t=>t.status)).toEqual(['accepted','accepted'])
  expect(state.assignments[0].botId).toBe(leader.id)
  expect(state.assignments.every(a=>!a.sessionId)).toBe(true)
})

test('workspace roster requires every live project grant and cannot be edited in a project',async()=>{
  await using f=await fixture()
  const {owner,member,leader,helper,roster,grant}=f
  const squad=await post(owner,'workspace/collaboration/squads',roster)
  await post(member,'workspace/collaboration/squads',{...squad,archived:true},403)
  const p=await owner.request('projects',{name:'私有项目'})
  const leaderGrant=await grant(p,leader)
  expect((await owner.board(p)).squads).toHaveLength(0)
  const helperGrant=await grant(p,helper)
  const [projectSquad]=(await owner.board(p)).squads
  expect(projectSquad.leader.botId).toEqual(leaderGrant.id)
  expect(projectSquad.members[0].botId).toEqual(helperGrant.id)
  await owner.project(p,'collaboration/squads',{...squad,archived:true,operationId:uid()},404)
  const ticket=await owner.project(p,'tickets',{operationId:uid(),title:'内部核对',acceptance:'结果'})
  await owner.project(p,'collaboration/assign',{ticketId:ticket.id,version:ticket.version,squadId:squad.id,squadRevision:1,
    autonomous:true,confirm:true,operationId:uid()})
  await post(owner,'library/revoke',{grantId:helperGrant.id})
  expect((await owner.board(p)).squads).toHaveLength(0)
  expect(await f.poll()).toBeNull()
  expect((await board(member)).squads[0].leader.botId).toBe(leader.id)
})

test('workspace rule directory resolves visibility for the viewer and no-project hooks recheck invocation',async()=>{
  await using f=await fixture()
  const {owner,member,leader,grant}=f
  const p=await owner.request('projects',{name:'私有项目'})
  const alias=await grant(p,leader)
  const input={name:'公开规则',kind:'webhook',template:{title:'公开检查',acceptance:'交付报告'},dispatch:ref(leader)}
  const rule=await post(owner,'workspace/automations',input)
  await post(member,'workspace/automations',input,403)
  await owner.project(p,'automations',{...input,operationId:uid(),name:'项目规则',dispatch:{botId:alias.id,botRevision:1}})
  expect((await board(owner)).ruleDirectory.map(r=>r.projectId)).toEqual([p.id,null])
  const result=await f.hook(rule,'event-1')
  expect(result.status).toBe('fired')
  expect((await f.hook(rule,'event-1')).duplicate).toBe(true)
  const b=await board(member)
  expect(b.tickets).toHaveLength(1)
  expect(b.ruleDirectory).toHaveLength(1)
  expect(b.ruleDirectory[0].runs[0].ticketId).toBe(result.ticketId)
  expect(JSON.stringify(b.ruleDirectory)).not.toMatch(/项目规则|template|dispatch|token/)
  await post(owner,'library/bots',{...leader,workspaceShared:false})
  expect((await board(owner)).automations[0].status).toBe('attention')
})
