import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const credentials=name=>({name,password:'workspace-members-test'})
async function hub() {
  const home=mkdtempSync(join(tmpdir(),'dubhive-hub-'))
  const server=createServer({home,port:0})
  const admin=connection(server), member=connection(server), guest=connection(server)
  const owner=await admin.request('setup',credentials('甲'))
  const person=await admin.request('users',credentials('乙'))
  const project=await admin.request('projects',{name:'独立开发'})
  const visitor=await admin.request('users',{...credentials('访客'),guest:true,projectId:project.id})
  await member.request('login',credentials('乙'))
  await guest.request('login',credentials('访客'))
  return {admin,member,guest,owner,person,visitor,project,async [Symbol.asyncDispose](){
    await server.stop()
    rmSync(home,{recursive:true,force:true})
  }}
}

test('preferences follow the active account across scopes, without modifying other users or project permissions', async()=>{
  await using f=await hub()
  const {admin,member,guest,project,person}=f
  const current=await admin.board()
  const change=(actor,userId,key,value,revision=0,status=200)=>
    actor.request('account/preferences',{userId,key,value,revision},status)
  await change(admin,person.id,'theme','light',0,403)
  await change(member,person.id,'theme','light')
  await change(member,person.id,'density','compact',0,409)
  await change(member,person.id,'density','compact',1)
  await change(guest,(await guest.board()).user.id,'ticketOpen','preview')
  const fromProject=await guest.board(project)
  expect(fromProject.preferences.ticketOpen).toBe('preview')
  expect(fromProject.permissions).toEqual(['view'])
  const fromSpace=await member.request('board?scope=workspace')
  expect(fromSpace.preferences).toMatchObject({theme:'light',density:'compact',ticketOpen:'page'})
  expect((await admin.board()).preferences).toEqual(current.preferences)
  expect(current.users.some(u=>'preferences' in u)).toBe(false)
  const keys=current.preferences.shortcuts
  for (const invalid of [{}, {...keys,search:keys.compose}, {...keys,search:'J'}, {...keys,rail:'Mod+V'}, {...keys,compose:'Script'}])
    await change(member,person.id,'shortcuts',invalid,2,400)
  await change(member,person.id,'admin',true,2,400)
  await change(member,person.id,'theme','red',2,400)
  await change(member,person.id,'shortcuts',{...keys,compose:'',search:'Shift+F'},2)
  await member.request('logout',{})
  await member.request('login',credentials('乙'))
  expect((await member.board()).preferences.shortcuts.search).toBe('Shift+F')
})
