import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

async function resources() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-resources-'))
  const start = () => createServer({home,port:0})
  let app = start()
  const server = {get url() {return app.url}}
  const owner = connection(server), reader = connection(server)
  const password = crypto.randomUUID()
  await owner.request('setup',{name:'管理员',password})
  const project = await owner.request('projects',{name:'研发'})
  const other = await owner.request('projects',{name:'其他'})
  const user = await owner.request('users',{name:'只读',password})
  await reader.request('login',{name:user.name,password})
  await owner.project(project,'grants',{subjectType:'user',subjectId:user.id,role:'viewer'})
  const post = (path,data={},status) => owner.project(project,path,{operationId:crypto.randomUUID(),...data},status)
  return {owner,reader,user,project,other,post,get url() {return app.url},
    async restart() { await app.stop();app=start() },
    async [Symbol.asyncDispose]() { await app.stop();rmSync(home,{recursive:true,force:true}) }}
}

const metadata=({content,...row})=>row

test('knowledge tree checks project and cycles, restores append immutable revisions without moving the document',async()=>{
  await using f=await resources()
  const {post,owner,project,reader,other}=f
  const folder=await post('knowledge/folders',{title:'开发'})
  const child=await post('knowledge/folders',{title:'发布',folderId:folder.id})
  await post('knowledge/folders',{...folder,folderId:child.id},409)
  await owner.project(other,'knowledge',{title:'越界',content:'禁止',folderId:child.id},404)
  const first=await post('knowledge',{title:'说明',content:'    注意缩进\n',folderId:child.id})
  const second=await post('knowledge',{...first,content:'新版',folderId:null})
  await post('knowledge/restore',{id:first.id,revision:1,from:1},409)
  const restore = {id:first.id,revision:2,from:1,operationId:'restore'}
  await reader.project(project,'knowledge/restore',restore,403)
  await owner.project(other,'knowledge/history',{id:first.id},404)
  await reader.project(other,'knowledge/history',{id:first.id},404)
  const restored=await post('knowledge/restore',restore)
  expect(restored).toMatchObject({revision:3,restoredFrom:1,folderId:null,content:first.content})
  await f.restart()
  expect(await post('knowledge/restore',restore)).toEqual(restored)
  expect((await reader.project(project,'knowledge/history',{id:first.id})).versions.map(v=>v.revision)).toEqual([3,2,1])
  expect(await reader.project(project,'knowledge/history',{id:first.id,revision:2})).toEqual(second)
  expect((await reader.board(project)).knowledge).toEqual([metadata(restored)])
})

test('bundled text references are scoped, versioned, and supplied only for the selected project Skill',async()=>{
  await using f=await resources()
  const {post,owner,project,reader}=f
  const entry={path:'references/policy.md',text:'引用 v1'}
  const input={name:'说明',text:'核对',files:[entry]}
  await reader.project(project,'skills',input,403)
  for (const files of [[{...entry,path:'../a.txt'}],[{...entry,path:'SKILL.md'}],[entry,entry],[{...entry,path:'cmd.sh'}],
    [{...entry,text:'a'.repeat(12001)}],[{...entry,command:'run'}],[{...entry,text:'\0'}]]) await post('skills',{...input,files},400)
  const first=await post('skills',input)
  const next=await post('skills',{...input,id:first.id,revision:1,files:[{...entry,text:'引用 v2'}]})
  const latest=await post('skills',{id:first.id,revision:2,name:'改名',text:'保留文件'})
  expect(latest.files).toEqual(next.files)
  expect(latest.versions[0].files).toEqual([entry])
  await f.restart()
  const {code}=await post('pair')
  const {deviceId,token}=await connection(f).client('register',{code,name:'本机',workspace:'目录',harness:'ACP'})
  const bot=await post('bots',{name:'核对人',deviceId,instructions:'按要求',projectSkills:[{id:first.id,revision:1}]})
  await post('tickets',{title:'交付',acceptance:'文档',dispatch:{botId:bot.id,botRevision:bot.revision}})
  const {job}=await connection(f,token).client('poll',{})
  expect(job.prompt).toContain(entry.path)
  expect(job.prompt).toContain(entry.text)
  expect(job.prompt).not.toContain('引用 v2')
  expect((await owner.board(project)).projectSkills).toEqual([latest])
})

test('batch label operations preserve per-ticket values and roll back all changes on conflicts',async()=>{
  await using f=await resources()
  const {post,owner,project}=f
  for(const label of ['甲','乙']) await post('tickets',{title:label,labels:[label]})
  const read=async()=>(await owner.board(project)).tickets
  const batch=async(labelMode,value)=>({key:'labels',labelMode,value,operationId:crypto.randomUUID(),
    rows:(await read()).map(({id,version})=>({projectId:project.id,id,version}))})
  const add=await batch('add',['共用'])
  await owner.request('tickets/edit',add)
  await owner.request('tickets/edit',add)
  const stale=await batch('remove',['共用'])
  stale.rows[1].version--
  await owner.request('tickets/edit',stale,409)
  expect((await read()).map(t=>t.labels)).toEqual([['甲','共用'],['乙','共用']])
  await owner.request('tickets/edit',await batch('remove',['共用']))
  expect((await read()).map(t=>t.labels)).toEqual([['甲'],['乙']])
})

test('document comments pin a real revision, retain edit history, follow grants and never enter jobs',async()=>{
  await using f=await resources()
  const { owner,reader,project,user,other,post }=f
  const first=await post('knowledge',{title:'说明',content:'内容一'})
  const latest=await post('knowledge',{...first,content:'内容二'})
  const data={id:first.id,latest:2,revision:1,content:'内部讨论',operationId:crypto.randomUUID()}
  const path='knowledge/comment'
  const read=(extra={})=>reader.project(project,'knowledge/discussion',{id:first.id,...extra})
  await reader.project(project,path,data,403)
  await owner.project(other,path,data,404)
  await post(path,{...data,latest:1},409)
  await post(path,{...data,revision:4},404)
  await owner.project(project,'grants',{subjectType:'user',subjectId:user.id,role:'reviewer'})
  const original=await reader.project(project,path,data)
  expect(await reader.project(project,path,data)).toEqual(original)
  const edit={...data,...original,content:'内部更正',operationId:crypto.randomUUID()}
  await post(path,edit,403)
  await reader.project(project,path,{...edit,revision:2},409)
  await reader.project(project,path,edit)
  await reader.project(project,path,{...edit,operationId:crypto.randomUUID()},409)
  await owner.project(project,'grants',{subjectType:'user',subjectId:user.id,role:'viewer'})
  await reader.project(project,path,edit,403)
  await f.restart()
  const thread=await read()
  expect(thread.revisions).toEqual([2,1])
  expect(thread.comments.map(x=>[x.revision,x.content])).toEqual([[1,'内部更正']])
  expect((await read(original)).edits.map(x=>x.content)).toEqual(['内部更正','内部讨论'])
  expect((await reader.board(project)).knowledge).toEqual([metadata(latest)])
  const {code}=await post('pair')
  const {deviceId,token}=await connection(f).client('register',{code,name:'本机',workspace:'目录',harness:'ACP'})
  const bot=await post('bots',{name:'开发',deviceId,instructions:'按要求'})
  const ticket=await post('tickets',{title:'交付',acceptance:'核对'})
  await post('tickets/'+ticket.id+'/dispatch',{version:ticket.version,botId:bot.id,botRevision:bot.revision,knowledgeIds:[first.id]})
  const {job}=await connection(f,token).client('poll',{})
  expect(job.prompt).toContain('内容二')
  expect(JSON.stringify(job)).not.toContain('内部')
  for(let i=0;i<30;i++) await post(path,{id:first.id,revision:2,latest:2,content:'新评论 '+i})
  const page=await read()
  expect(page.comments.length).toBe(30)
  expect((await read({before:page.before})).comments).toEqual(thread.comments)
})
