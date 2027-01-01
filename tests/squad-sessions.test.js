import { test, expect } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournal } from '../apps/cli/journal.js'
import { sessionPool } from '../apps/cli/sessions.js'
import { setup, execute } from '../apps/cli/service.js'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

// Two real Client registrations, independent workspaces and native journals.
// The peers supply deterministic text and persist their own ACP session IDs.
test('the leader and member resume their own native sessions after Client restarts and a child rework',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'dubhive-squad-')))
  const server=createServer({home:join(root,'server'),port:0,clientPort:0})
  const owner=connection(server)
  try {
    await owner.request('setup',{name:'负责人',password:crypto.randomUUID()})
    const project=await owner.request('projects',{name:'文档'})
    const post=(route,data={})=>owner.project(project,route,{operationId:crypto.randomUUID(),...data})
    const board=()=>owner.board(project)
    const find=async id=>(await board()).tickets.find(t=>t.id===id)
    async function device(name) {
      const {code}=await post('pair')
      const workspace=join(root,name), config=workspace+'.json', trace=workspace+'.trace', reply=workspace+'.reply'
      const home=workspace+'.client'
      mkdirSync(workspace)
      writeFileSync(config,JSON.stringify({harness:{name:'Scripted ACP',command:process.execPath,
        args:[join(import.meta.dir,'client-peer.js'),'delivery',trace,reply,'resumable']}}))
      const journal=openJournal(home)
      let bot
      try {
        await setup(journal,{server:server.clientUrl,code,workspace,config,name})
        bot=await post('bots',{name,deviceId:journal.profile().deviceId,instructions:'遵守派工要求'})
      } finally { journal.close() }
      async function run(answer) {
        const local=openJournal(home), pool=sessionPool()
        try {
          const profile=local.profile()
          const {job}=await connection({url:server.clientUrl},profile.token).client('poll',{sessions:true,nativeSessions:true})
          expect(job.thread.botId).toBe(bot.id)
          writeFileSync(reply,answer)
          await execute(local,profile,job,undefined,pool)
          const {receipt,last}=local.status()
          expect(receipt,receipt?.notice).toMatchObject({id:job.id,status:'completed'})
          expect(last.acknowledged).toBe(1)
          return {job,sid:receipt.sessionId}
        } finally { await pool.close(); local.close() }
      }
      const calls=()=>readFileSync(trace,'utf8').trim().split('\n').map(row=>JSON.parse(row).method).filter(method=>method.startsWith('session/'))
      return {run,calls,ref:{botId:bot.id,botRevision:bot.revision}}
    }
    const lead=await device('队长'), writer=await device('作者')
    const squad=await post('collaboration/squads',{name:'发布',leader:lead.ref,members:[{...writer.ref,role:'编写文案'}]})
    const parent=await post('tickets',{title:'发布说明',acceptance:'包含影响范围'})
    await post('collaboration/assign',{ticketId:parent.id,version:parent.version,squadId:squad.id,
      squadRevision:squad.revision,confirm:true,autonomous:true})
    const initial=await lead.run(JSON.stringify({tasks:[{botId:writer.ref.botId,title:'初稿',acceptance:'明确影响'}]}))
    const first=await writer.run('缺少影响分析')
    const child=await find(first.job.thread.ticketId)
    expect(child.parentId).toBe(parent.id)
    const route='tickets/'+child.id+'/'
    const rejected=await post(route+'review',{version:child.version,decision:'rework',note:'补充范围'})
    await post(route+'continue',{version:rejected.version,assignmentId:first.job.id,instruction:'补充受影响的平台'})
    const repair=await writer.run('影响所有桌面端')
    expect(repair.sid).toBe(first.sid)
    expect((await find(parent.id)).status).toBe('running')
    await post(route+'review',{version:(await find(child.id)).version,decision:'accept'})
    const final=await lead.run('汇总报告')
    expect(final.sid).toBe(initial.sid)
    expect(final.sid).not.toBe(repair.sid)
    expect(final.job.prompt).toContain('影响所有桌面端')
    expect(final.job.prompt).not.toContain('缺少影响分析')
    for (const client of [lead,writer]) expect(client.calls()).toEqual([
      'session/new','session/prompt','session/resume','session/prompt'])
    expect((await find(parent.id)).status).toBe('review')
  } finally { await server.stop(); rmSync(root,{recursive:true,force:true}) }
},15000)
