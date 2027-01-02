import { test, expect } from "bun:test"
import { agentFormState, editorVersion, sharingPayload, sharingScope } from "../apps/web/agent-form.js"
import { memberTargets, queueAgent, targets, watchEntry } from "../apps/web/resource-access.js"

const skill = { id:"docs", revision:2 }
const device = { id:"runner", sharedProjects:true }
const board = { workspace:true, projectSkills:[skill], devices:[device] }
const access = { mode:"members", memberIds:["reader"] }

test("each editor starts with its own pins and copies only the identity text", () => {
  const bot = { name:"QA", description:"Review", instructions:"Test", access, modelId:"one", avatar:"A",
    projectSkills:[skill,{id:"other",revision:1}] }
  const edit = agentFormState(board,{bot})
  expect([...edit.pins]).toEqual([["docs",2]])
  edit.pins.clear()
  expect(agentFormState(board,{bot}).pins.size).toBe(1)
  const copy = agentFormState(board,{source:bot})
  expect(copy.text).toEqual({name:"QA（副本）",description:"Review",instructions:"Test"})
  expect(copy.modelId).toBe("")
  expect(copy.pins.size).toBe(0)
  expect(agentFormState(board,{proposal:bot}).text.avatar).toBeUndefined()
})

test("project saves omit workspace flags and borrowed capabilities force a private agent", () => {
  const payload = scope => sharingPayload(true,scope,access,true,true)
  const own = sharingScope(board,device,new Map())
  expect(sharingPayload(false,own,access,true,true)).toEqual({access})
  expect(payload(own)).toEqual({access,workspaceShared:true,allowChat:true})
  expect(payload(sharingScope(board,null,new Map()))).toEqual({access,workspaceShared:false,allowChat:false})
  const restricted = {access:{mode:"private",memberIds:[]},workspaceShared:false,allowChat:false}
  expect(payload(sharingScope(board,{...device,borrowed:true},new Map()))).toEqual(restricted)
  const borrowed = {...board,projectSkills:[{...skill,borrowed:true}]}
  expect(payload(sharingScope(borrowed,device,new Map([["docs",2]])))).toEqual(restricted)
  expect(editorVersion(borrowed)).not.toEqual(editorVersion(board))
  expect(editorVersion({...board,devices:[{...device,online:true}]})).toEqual(editorVersion(board))
})

test("project grants and member grants each require their own matching device grant", () => {
  const runtime = {...device,kind:"runtime",canEdit:true,grants:[{projectId:"a"}],recipients:[{member:"reader"}]}
  const item = {kind:"mcp",deviceId:device.id,resourceId:"tool",canEdit:true,canShare:true,recipients:[]}
  const projects = [{id:"a"},{id:"b"}]
  const members = [{id:"reader"},{id:"viewer"}]
  const library = {members,items:[runtime,item],managers:["a","b"]}
  const context = {projects,library,user:{id:"owner",admin:true}}
  expect(targets(context,item)).toEqual([projects[0]])
  expect(memberTargets(context,item)).toEqual([members[0]])
  const before = watchEntry(context,item)
  runtime.recipients = []
  expect(watchEntry(context,item)).not.toEqual(before)
  expect(memberTargets(context,item)).toEqual([])
  library.managers = ["b"]
  expect(targets(context,item)).toEqual([])
})

test("ticket lookup cannot convert a project binding into a workspace editor", () => {
  const context = {scope:"workspace",user:{id:"reader"},projectId:null,devices:[device],
    bots:[{id:"qa",deviceId:device.id,canInvoke:true,instructions:"owner only",access}]}
  const result = queueAgent(context,"qa")
  expect(result.canInvoke).toBe(true)
  for (const key of ["access","instructions","canEdit"]) expect(result).not.toHaveProperty(key)
  expect(queueAgent({...context,projectId:"a"},"qa")).toBeUndefined()
})
