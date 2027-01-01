import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID as uid } from 'node:crypto'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const post = (user,p,path,data={},status) => user.project(p,path,{operationId:uid(),...data},status)
const hub = (user,name,p) => user.request('board?hub='+name+(p?'&project='+p.id:''))

async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-workspace-entry-'))
  const server = createServer({home,port:0})
  const owner = connection(server), user = connection(server)
  await owner.request('setup',{name:'管理员',password:uid()})
  const credentials = {name:'项目成员',password:uid()}
  const {id:subjectId} = await owner.request('users',credentials)
  await user.request('login',credentials)
  const grant = (p,role) => post(owner,p,'grants',{subjectType:'user',subjectId,role})
  const create = name => owner.request('projects',{name})
  const a = await create('产品'), b = await create('研发'), c = await create('其他')
  return {owner,user,a,b,c,grant,server,async [Symbol.asyncDispose](){
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}

test('knowledge search spans visible projects only, including read-only grants and their revocation',async()=>{
  await using f = await fixture()
  const {owner,user,a,b,c,grant} = f
  expect((await hub(user,'documents')).documents).toEqual([])
  await grant(a,'dispatcher')
  await grant(b,'viewer')
  for (const p of [a,b,c]) {
    const folder = await post(owner,p,'knowledge/folders',{title:p.name+'手册'})
    await post(owner,p,'knowledge',{title:'发布',content:p.name+'正文',folderId:folder.id})
  }
  expect((await user.board(a)).documents).toBeUndefined()
  const board = await hub(user,'documents',a)
  expect(board.personal).toBeUndefined()
  expect(board.documents.map(x=>x.projectId)).toEqual([a.id,b.id])
  expect(board.documents.map(x=>x.knowledge[0].content)).toEqual([undefined,undefined])
  const search=()=>user.request('me/knowledge/search',{term:'正文'})
  expect((await search()).ids.sort()).toEqual(board.documents.map(x=>x.knowledge[0].id).sort())
  expect(board.documents[1].knowledgeFolders[0].title).toBe('研发手册')
  expect(JSON.stringify(board)).not.toContain('其他正文')
  await post(user,b,'knowledge',{title:'禁止',content:'禁止'},403)
  await grant(b,null)
  expect((await search()).ids).toEqual([board.documents[0].knowledge[0].id])
  await user.request('board?project='+b.id+'&hub=documents',undefined,404)
})

test('personal history is private across projects and limited to callable chat agents',async()=>{
  await using f = await fixture()
  const {owner,user,a,b,c,grant,server} = f
  const empty = await hub(user,'personal')
  expect(empty.personal).toEqual([])
  await grant(a,'dispatcher')
  await grant(b,'dispatcher')
  await grant(c,'viewer')
  for (const p of [a,b,c]) {
    const {code} = await post(owner,p,'pair')
    const {deviceId} = await connection(server).client('register',{name:'终端',workspace:'项目',harness:'ACP',code})
    const data = {name:'同名助手',instructions:'禁止公开指令',deviceId}
    const bot = await post(owner,p,'bots',data)
    await post(owner,p,'bots',{...data,name:'仅限本人',access:{mode:'private'}})
    const ref = {botId:bot.id,botRevision:bot.revision}
    await post(owner,p,'chats/send',{...ref,message:'管理员私聊'+p.name})
    if (p!==c) {
      await post(user,p,'chats/lead',{botId:bot.id})
      await post(user,p,'chats/send',{...ref,message:'成员私聊'+p.name})
    }
  }
  expect((await user.board(a)).personal).toBeUndefined()
  const b1 = await hub(user,'personal',a)
  expect(b1.documents).toBeUndefined()
  expect(b1.personal.map(x=>x.projectId)).toEqual([a.id,b.id])
  for (const row of b1.personal) {
    expect(row.chats).toHaveLength(1)
    expect(row.bots).toHaveLength(1)
    expect(row.bots[0]).toMatchObject({id:row.leadBotId,name:'同名助手',harness:{name:'ACP'}})
    expect(row.chats[0].botId).toBe(row.leadBotId)
  }
  expect(JSON.stringify(b1.personal)).not.toMatch(/管理员私聊|禁止公开指令|仅限本人|turns|prompt/)
  expect(JSON.stringify((await hub(owner,'personal')).personal)).not.toContain('成员私聊')
  const chatId = b1.personal[1].chats[0].id
  await post(user,a,'chats/'+chatId+'/read',{},404)
  await post(owner,b,'chats/'+chatId+'/read',{},404)
  await grant(b,'viewer')
  expect((await hub(user,'personal',b)).personal.map(x=>x.projectId)).toEqual([a.id])
  await post(user,b,'chats/'+chatId+'/read',{},403)
})

test('personal documents work without a project and stay private through edits, folders, and history',async()=>{
  await using f = await fixture()
  const {owner,user,a,server,grant} = f
  const path = 'me/knowledge'
  const edit = {operationId:uid(),title:'个人笔记',content:'我的私人备忘'}
  await connection(server).request(path,edit,401)
  const folder = await user.request(path+'/folders',{title:'私人资料',operationId:uid()})
  edit.folderId=folder.id
  const first = await user.request(path,edit)
  expect(await user.request(path,edit)).toEqual(first)
  const index = await hub(user,'documents')
  expect(index.projects).toEqual([])
  const {content,...metadata}=first
  expect(index.privateDocuments.knowledge).toEqual([metadata])
  expect(index.privateDocuments.knowledgeFolders).toEqual([folder])
  await grant(a,'owner')
  expect((await user.board(a)).privateDocuments).toBeUndefined()
  expect((await hub(user,'documents')).documents[0].knowledge).toEqual([])
  expect(JSON.stringify(await hub(owner,'documents'))).not.toContain('我的私人备忘')
  await owner.request(path+'/history',{id:first.id},404)
  await owner.request(path,{title:'外部',content:'正文',folderId:folder.id},404)
  await post(user,a,'knowledge/history',{id:first.id},404)
  await user.request(path,{...edit,id:first.id,revision:1,content:'版本二',operationId:uid()})
  const restored = await user.request(path+'/restore',{id:first.id,revision:2,from:1,operationId:uid()})
  expect(restored).toMatchObject({revision:3,folderId:folder.id,content:first.content})
  expect((await user.request(path+'/history',{id:first.id})).versions).toHaveLength(3)
})
