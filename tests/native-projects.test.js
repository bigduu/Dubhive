import { test, expect } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup, execute } from '../apps/cli/service.js'
import { localKey } from '../apps/cli/shared.js'
import { inventory } from '../apps/cli/local.js'
import { openJournal } from '../apps/cli/journal.js'
import { nativeProjects } from '../apps/cli/native-projects.js'
import { createServer } from '../apps/server/index.js'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { connection } from './http.js'

test('one Client scopes native projects to grants, pins sessions and stops stale dispatch', async () => {
  const root = mkdtempSync(join(tmpdir(),'dubhive-projects-'))
  const app = createServer({home:join(root,'server'),port:0})
  const home = join(root,'client'), config = join(root,'config.json'), workspace = join(root,'repo')
  const journal = openJournal(home)
  try {
    mkdirSync(workspace)
    writeFileSync(config,JSON.stringify({harness:{name:'Project ACP',command:process.execPath,
      args:[join(import.meta.dir,'client-peer.js'),'native-project']}}))
    const owner = connection(app)
    await owner.request('setup',{name:'Owner',password:uid()})
    const library = (action,data,status) => owner.request('library/'+action,{operationId:uid(),...data},status)
    const { code } = await library('pair')
    await setup(journal,{server:app.url,workspace,code,name:'Client',config})
    const profile = journal.profile()
    const {client} = connection(app,profile.token)
    const poll = async (nativeProjects=journal.nativeProjects(),status) => (await client('poll',{
      ...inventory(profile),sessions:true,nativeSessions:true,sharedProjects:true,nativeProjects,
    },status)).job
    await poll()
    const input = {deviceId:profile.deviceId,harnessId:'custom',name:'Editor',instructions:'Review'}
    await library('bots',{...input,workspaceShared:true},409)
    await library('bots',{...input,modelId:'invalid'},409)
    await library('bots',{...input,nativeProjectId:'forbidden'},400)
    const bot = await library('bots',input)
    const create = async name => {
      const p = await owner.request('projects',{name})
      const handle = await library('grant',{resourceId:bot.id,revision:bot.revision,targetId:p.id})
      const post = (path,data,status) => owner.project(p,path,{operationId:uid(),...data},status)
      const native = 'private-'+uid()
      nativeProjects(home,'add',{project:p.id,plugin:'custom',native,name})
      const {key} = journal.nativeProjects().find(row => row.projectId === p.id)
      const bind = { deviceId:handle.bindingId, harnessId:'custom', key, previousKey:null }
      return {p,native,post,bind,ref:{botId:handle.id,botRevision:bot.revision}}
    }
    const a = await create('Alpha'), b = await create('Beta')
    await poll()
    const first = await owner.board(a.p)
    expect(first.devices[0].nativeProjects).toEqual([{name:'Alpha',harnessId:'custom',key:a.bind.key}])
    expect(JSON.stringify(first)).not.toContain(b.bind.key)
    expect(JSON.stringify(first)).not.toContain(a.native)
    const global = await owner.request('board?scope=workspace&library=1')
    expect(JSON.stringify(global)).not.toContain(a.bind.key)
    expect(global.library.runnable).not.toContain(bot.id)
    await poll([{...a.bind,projectId:a.p.id,nativeId:a.native}],400)
    await poll([{name:'x',key:a.bind.key,harnessId:'custom',projectId:WORKSPACE_SCOPE}],400)
    await owner.request('workspace/native-projects',a.bind,404)
    await a.post('native-projects',{...a.bind,key:b.bind.key},409)
    await a.post('native-projects',{...a.bind,harnessId:'codex'},409)
    const chat = (target,extra,status) => target.post('chats/send',{...target.ref,message:'Review',...extra},status)
    await chat(a,{},409)
    await owner.request('workspace/chats/send',{botId:bot.id,botRevision:bot.revision,message:'Test',operationId:uid()},404)
    const sessions = new Set()
    async function run(target) {
      const job = await poll()
      expect(job).toMatchObject({nativeProjectKey:target.bind.key,projectId:target.p.id,bindingId:target.bind.deviceId})
      expect(JSON.stringify(job)).not.toContain(target.native)
      await client('start',{id:job.id,bindingId:job.bindingId,claimId:uid(),generation:job.generation,
        harnessId:'custom',nativeProjectKey:uid(),sessions:true,nativeSessions:true},409)
      await execute(journal,profile,job)
      const key = localKey(job.bindingId,job.thread.id)
      const history = journal.previous(key)
      expect(history.status).toBe('completed')
      const {slot} = journal.sharedWorkspace(localKey(job.bindingId,job.thread.id))
      const calls = readFileSync(join(home,'workspaces',slot,'calls'),'utf8')
      expect(calls).toContain(target.native)
      expect(calls).not.toContain(target===a ? b.native : a.native)
      return history.sessionId
    }
    for (const target of [a,b]) {
      await target.post('native-projects',target.bind)
      await target.post('native-projects',target.bind,409)
      await chat(target)
      sessions.add(await run(target))
    }
    expect(sessions.size).toBe(2)
    const follow = async status => {
      const [prior] = (await owner.board(a.p)).chats
      return chat(a,{chatId:prior.id,revision:prior.revision},status)
    }
    await follow()
    expect(await run(a)).toBe([...sessions][0])
    await a.post('native-projects',{...a.bind,key:null,previousKey:a.bind.key})
    await a.post('native-projects',a.bind)
    await follow(409)
    const dispatch = async () => {
      const ticket = await a.post('tickets',{title:'Check',acceptance:'OK'})
      await a.post('tickets/'+ticket.id+'/dispatch',{version:ticket.version,...a.ref})
    }
    await dispatch()
    await run(a)
    await dispatch()
    nativeProjects(home,'remove',{key:a.bind.key})
    expect(await poll()).toBeNull()
    const device = (await owner.board(a.p)).devices[0]
    expect(device.harnesses[0].nativeUnavailable).toBe(true)
    expect((await owner.board(b.p)).devices[0].harnesses[0].nativeBound).toBe(true)
  } finally {
    journal.close()
    await app.stop()
    rmSync(root,{recursive:true,force:true})
  }
},20000)
