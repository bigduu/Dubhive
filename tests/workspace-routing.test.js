import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

test('workspace triage dispatches a workflow without a project and inherits only with current grants', async () => {
  const home = mkdtempSync(join(tmpdir(),'dubhive-routing-'))
  const server = createServer({home,port:0})
  try {
    const admin = connection(server)
    await admin.request('setup',{name:'管理员',password:uid()})
    const post = (path,data,status) => admin.request(path,{operationId:uid(),...data},status)
    const board = () => admin.request('board?scope=workspace')
    const credentials = {name:'成员',password:uid()}
    await admin.request('users',credentials)
    const member = connection(server)
    await member.request('login',credentials)
    const {code} = await post('library/pair')
    const {token,deviceId} = await admin.client('register',{code,name:'工作站',workspace:'个人',harness:'ACP'})
    const {client} = connection(server,token)
    const native = {sharedProjects:true,sessions:true,nativeSessions:true}
    const poll = async () => (await client('poll',native)).job
    expect(await poll()).toBeNull()
    const bot = (name,workspaceShared=true) => post('library/bots',{deviceId,name,instructions:name,workspaceShared})
    const router = await bot('分流'), dev = await bot('开发'), review = await bot('复核')
    const step = b => ({name:b.name,botId:b.id,botRevision:b.revision,instructions:b.name})
    const settings = 'workspace/tickets/triage-settings'
    const plan = {name:'交付',steps:[step(dev),step(review)]}
    await member.request('workspace/workflows',{operationId:uid(),...plan},403)
    await member.request(settings,{operationId:uid(),mode:'off',revision:0},403)
    await post('workspace/workflows',{...plan,steps:[step(await bot('未开放',false)),step(review)]},409)
    const flow = await post('workspace/workflows',plan)
    await post('workspace/workflows/default',{revision:0,defaultId:flow.id})
    await post(settings,{mode:'auto',revision:0,botId:router.id,botRevision:1,
      labelOptions:['缺陷'],autoPriority:true,targets:[{kind:'workflow',id:flow.id,revision:1}]})
    const brief = {title:'修复空值统计',acceptance:'覆盖缺失数据'}
    const ticket = await member.request('workspace/tickets',{operationId:uid(),...brief})
    const run = async summary => {
      const job = await poll()
      const claim = {id:job.id,generation:job.generation,bindingId:job.bindingId,claimId:uid()}
      await client('start',{...claim,...native})
      const binding = {...claim,sessionId:uid()}
      await client('report',{...binding,status:'running',sessionMode:'new',...(job.nativeSessions && {resumable:true})})
      await client('report',{...binding,status:'completed',summary})
      return job
    }
    const route = await run(JSON.stringify({choice:'T1',priority:'high',labels:['缺陷'],reason:'代码修复'}))
    const build = await run('已补充空值用例')
    const check = await run('已独立复核')
    expect(new Set([route,build,check].map(job=>job.thread.id)).size).toBe(3)
    expect(check.prompt).toContain('已补充空值用例')
    const done = await board()
    expect(done.projects).toHaveLength(0)
    expect(done.tickets.find(t=>t.id===ticket.id)).toMatchObject({status:'review',labels:['缺陷'],priority:'high'})

    const project = await admin.request('projects',{name:'统计'})
    const base = 'projects/'+project.id+'/'
    const policy={mode:'auto',botId:router.id,botRevision:1,labelOptions:['缺陷'],autoPriority:true,
      targets:[{kind:'project',id:project.id,hint:'统计功能归此项目'},{kind:'workflow',id:flow.id,revision:1}]}
    await post(settings,{...policy,revision:1})
    const request = await post('workspace/tickets',brief)
    const suggested = await run(JSON.stringify({choice:'T1',priority:'high',labels:['缺陷'],reason:'应归统计项目'}))
    expect(suggested.prompt).toContain('统计功能归此项目')
    const proposal=(await board()).routing[request.id]
    expect(proposal).toMatchObject({status:'suggested',target:{kind:'project',id:project.id}})
    expect(await poll()).toBeNull()
    const memberView=await member.request('board?scope=workspace')
    expect(memberView.routing[request.id].target).toBeUndefined()
    expect(JSON.stringify(memberView)).not.toContain(project.id)
    await post('workspace/tickets/'+request.id+'/routing',{decision:'apply',version:1,runId:proposal.id},409)
    const move='tickets/'+request.id+'/move'
    const change={version:1,projectId:project.id,proposal:{runId:proposal.id,triage:false}}
    await member.request(move,{operationId:uid(),...change},403)
    await post(move,{...change,proposal:{runId:uid(),triage:false}},409)
    const moved=await post(move,change)
    expect(moved.number).toBe(request.number)
    expect((await admin.board(project)).tickets[0]).toMatchObject({priority:'high',labels:['缺陷'],version:2})
    expect(await poll()).toBeNull()
    const excluded=await member.request('workspace/tickets',{operationId:uid(),...brief})
    const hidden=await run(JSON.stringify({choice:'T1',priority:'high',labels:['缺陷'],reason:'不应采用'}))
    expect(hidden.prompt).not.toContain('统计功能归此项目')
    expect((await board()).routing[excluded.id].status).toBe('failed')
    const grant = b => post('library/grant',{resourceId:b.id,revision:1,targetId:project.id})
    const dispatch = {workflowId:flow.id,workflowRevision:1}
    await grant(router)
    await grant(dev)
    const blocked = await admin.board(project)
    expect(blocked.workflowSettings.defaultId).toBeNull()
    expect(blocked.triageSettings.mode).toBe('off')
    await post(base+'tickets',{...brief,dispatch},409)
    const handle = await grant(review)
    const inherited = await admin.board(project)
    expect(inherited.workflowSettings).toMatchObject({defaultId:flow.id,inherited:true})
    expect(inherited.triageSettings).toMatchObject({mode:'auto',inherited:true})
    expect(inherited.workflows[0].steps[1].botId).not.toBe(review.id)
    await post(base+'workflows',{id:flow.id,revision:1,disabled:true},404)
    await post(base+'tickets',brief)
    const pending = await poll()
    expect(pending.id).toStartWith('route-')
    expect(pending.bindingId).not.toBe(route.bindingId)
    await post('library/revoke',{grantId:handle.id})
    expect(await poll()).toBeNull()
    const revoked = await admin.board(project)
    expect(revoked.workflowSettings.defaultId).toBeNull()
    expect(revoked.triageSettings.mode).toBe('off')
    await post(base+'tickets',{...brief,dispatch},409)
    expect((await board()).triageSettings.mode).toBe('auto')
    await post('workspace/tickets',{...brief,dispatch})
    expect((await poll()).thread.botId).toBe(dev.id)
  } finally {
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }
})
