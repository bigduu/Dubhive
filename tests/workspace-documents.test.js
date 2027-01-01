import { expect, test } from 'bun:test'
import { randomUUID as uid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

async function fixture() {
  const home = mkdtempSync(join(tmpdir(),'dubhive-documents-'))
  let server = createServer({home,port:0})
  const site = {get url(){return server.url}}
  const admin = connection(site)
  await admin.request('setup',{name:'空间管理员',password:uid()})
  const member = async name=>{
    const credentials = {name,password:uid()}
    const {id} = await admin.request('users',credentials)
    const browser = connection(site)
    await browser.request('login',credentials)
    return {...browser,id}
  }
  const author = await member('文档作者'), reader = await member('阅读者')
  return {admin,author,reader,guest:connection(site),
    async restart(){await server.stop();server=createServer({home,port:0})},
    async [Symbol.asyncDispose](){await server.stop();rmSync(home,{recursive:true,force:true})}}
}

const metadata=({content,...row})=>row
const hub = user=>user.request('board?hub=documents')
const shared = (user,path,data,status)=>user.request('workspace/knowledge'+path,{operationId:uid(),...data},status)

test('workspace documents, folders, versions and discussions work without project membership',async()=>{
  await using f=await fixture()
  const {author,reader,admin,guest}=f
  await shared(guest,'',{title:'游客',content:'正文'},401)
  const folder=await shared(author,'/folders',{title:'团队手册'})
  const draft={title:'发布核对',content:'初版',folderId:folder.id,operationId:uid()}
  const note=await shared(author,'',draft)
  expect(await shared(author,'',draft)).toEqual(note)
  expect(note).toMatchObject({projectId:null,ownerId:author.id})
  expect(folder.projectId).toBeNull()
  const index=await hub(reader)
  expect(index.projects).toEqual([])
  expect(index.documents).toEqual([])
  expect(index.workspaceDocuments).toMatchObject({projectId:null,knowledge:[metadata(note)],knowledgeFolders:[folder]})
  expect((await reader.board()).workspaceDocuments).toBeUndefined()
  await shared(reader,'/folders',{...folder,title:'移动'},403)
  await shared(reader,'',{...note,content:'改写',ownerId:reader.id},403)
  const edited=await shared(admin,'',{...note,content:'第二版'})
  expect(edited.ownerId).toBe(author.id)
  await shared(reader,'/restore',{id:note.id,revision:2,from:1},403)
  const comment={id:note.id,latest:2,revision:1,content:'补充验收说明'}
  const posted=await shared(reader,'/comment',comment)
  await shared(author,'/comment',{...comment,...posted,content:'修改他人评论'},403)
  await shared(reader,'/comment',{...comment,...posted,content:'请补充验收说明'})
  const discussion=await shared(author,'/discussion',{id:note.id})
  expect(discussion.comments[0]).toMatchObject({revision:1,edit:2,content:'请补充验收说明'})
  expect((await hub(author)).workspaceDocuments.knowledgeActivity).toBe(2)
  await f.restart()
  expect((await shared(reader,'/history',{id:note.id,revision:1})).content).toBe('初版')
  const restored=await shared(author,'/restore',{id:note.id,revision:2,from:1})
  expect(restored).toMatchObject({content:'初版',revision:3,folderId:folder.id,ownerId:author.id})
  await shared(author,'',{...edited,content:'过期更新'},409)
})

test('workspace document IDs cannot be resolved as private or restricted project records',async()=>{
  await using f=await fixture()
  const {admin,author,reader}=f
  const p=await admin.request('projects',{name:'受限项目'})
  const restricted=await admin.project(p,'knowledge',{title:'内部文章',content:'仅项目'})
  const personal=await author.request('me/knowledge',{title:'私人文章',content:'自己的笔记'})
  const privateFolder=await author.request('me/knowledge/folders',{title:'草稿箱'})
  const note=await shared(author,'',{title:'工作区文章',content:'公开资料'})
  const listing=JSON.stringify(await hub(reader))
  expect(listing).not.toContain('公开资料')
  expect(listing).toContain('工作区文章')
  expect(listing).not.toMatch(/仅项目|自己的笔记|草稿箱|受限项目/)
  await author.request('me/knowledge/history',{id:note.id},404)
  await admin.project(p,'knowledge/history',{id:note.id},404)
  await shared(author,'',{title:'误存',content:'正文',projectId:p.id},400)
  await shared(author,'',{title:'误存',content:'正文',folderId:privateFolder.id},404)
  for (const row of [restricted,personal]) {
    await shared(author,'/history',{id:row.id},404)
    await shared(author,'/discussion',{id:row.id},404)
    await shared(author,'',{...row,content:'改写'},404)
  }
  await admin.project(p,'grants',{role:'viewer',subjectType:'user',subjectId:reader.id})
  expect((await hub(reader)).documents[0].knowledge).toEqual([metadata(restricted)])
  await reader.project(p,'knowledge',{...restricted,content:'修改'},403)
  await admin.project(p,'grants',{role:null,subjectType:'user',subjectId:reader.id})
  expect((await hub(reader)).documents).toEqual([])
  expect((await hub(reader)).workspaceDocuments.knowledge).toEqual([metadata(note)])
})

test('publish only a confirmed current personal revision into a shared folder, without private history',async()=>{
  await using f=await fixture()
  const {author,reader,admin}=f
  const folder=await shared(author,'/folders',{title:'已发布'})
  const note=await author.request('me/knowledge',{title:'未发表',content:'私人备忘'})
  const current=await author.request('me/knowledge',{...note,title:'团队指南',content:'确认后共享'})
  const request={id:note.id,revision:2,folderId:folder.id,confirm:true,operationId:uid()}
  const publish=(actor,patch,status)=>actor.request('me/knowledge/publish',{...request,...patch},status)
  await publish(admin,{},404)
  await publish(author,{revision:1},409)
  await publish(author,{confirm:false},400)
  await publish(author,{content:'篡改'},400)
  const copy=await publish(author)
  expect(copy.id).not.toBe(current.id)
  expect(copy).toMatchObject({revision:1,folderId:folder.id,content:current.content,title:current.title})
  expect(await publish(author)).toEqual(copy)
  expect((await shared(reader,'/history',{id:copy.id})).versions).toHaveLength(1)
  expect((await shared(reader,'/history',{id:copy.id,revision:1})).content).toBe(current.content)
  expect((await reader.request('me/knowledge/search',{term:'私人'})).ids).toEqual([])
  expect(JSON.stringify(await hub(author))).not.toContain(current.content)
  const update=await author.request('me/knowledge',{...current,content:'仅供参考 /?private=1&doc='+note.id})
  await publish(author,{operationId:uid(),revision:update.revision},409)
  expect((await hub(reader)).workspaceDocuments.knowledge).toEqual([metadata(copy)])
  expect((await author.request('me/knowledge/history',{id:note.id})).versions).toHaveLength(3)
})
