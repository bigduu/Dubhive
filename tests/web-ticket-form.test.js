import { expect, test } from "bun:test"
import { ticketDetailState } from "../apps/web/ticket-display.js"
import { dependencyOptions, ownerOptions, ticketEdit, ticketValues, visibleDependencies } from "../apps/web/ticket-form.js"

const project = {
  user:{id:"a"}, projectId:"p", tickets:[{id:"self"},{id:"local"}],
  workspaceActions:{dispatch:true}, projectActions:{readonly:{dispatch:false}},
  workIndex:[{id:"shared",projectId:null},{id:"restricted",projectId:"readonly"}],
  ticketFields:[{id:"attr-1"}],
}
const ticket = {id:"self",version:3,labels:["QA"],crossDependencyIds:["restricted","shared"]}

function form(values) {
  const data = new FormData()
  for (const [key,value] of Object.entries(values)) data.set(key,value)
  return data
}

test("ticket editors only write the destination's fields and normalize tags consistently", () => {
  const data = form({title:" ",description:"task",projectId:"private",goalId:"g",labels:" QA,QA， fix ",
    "attr-1":" value ","attr-2":"private",operationId:"unrelated"})
  const workspace = {...project,projectId:null,ticketFields:[]}
  const values = ticketValues(workspace,null,data,dependencyOptions(workspace))
  expect(values.labels).toEqual(["QA","fix"])
  for (const key of ["title","projectId","goalId","attributes","attr-2","operationId"]) expect(values).not.toHaveProperty(key)
  expect(ticketValues(project,null,data,dependencyOptions(project))).toMatchObject({goalId:"g",attributes:{"attr-1":"value"}})
})

test("editing keeps read-only dependencies and never offers them as writable choices", () => {
  const links = dependencyOptions(project,ticket)
  expect(links.local.map(t => t.id)).toEqual(["local"])
  expect(links.other.map(t => t.id)).toEqual(["shared"])
  const data = form({labels:"QA",crossDependencyIds:"shared"})
  const edit = ticketEdit(ticket)
  expect(edit(ticketValues(project,ticket,data,links))).toBeUndefined()
  data.delete("crossDependencyIds")
  const patch = ticketValues(project,ticket,data,links)
  const command = edit(patch)
  expect(command).toMatchObject({path:"tickets/self/edit",data:{version:3,crossDependencyIds:["restricted"]}})
  expect(edit(patch)).toEqual(command)
  expect(edit({labels:["new"]}).data.operationId).not.toBe(command.data.operationId)
  data.set("crossDependencyIds","restricted")
  expect(() => ticketValues(project,ticket,data,links)).toThrow("可关联的工单已变化")
})

test("dependency previews need visibility, edits additionally need current dispatch grants", () => {
  const rows = project.workIndex
  expect(visibleDependencies(project,rows)).toBe(true)
  expect(visibleDependencies(project,rows,true)).toBe(false)
  expect(visibleDependencies({...project,workIndex:rows.slice(0,1)},rows)).toBe(false)
  expect(visibleDependencies({...project,workIndex:[{...rows[0],projectId:"elsewhere"},rows[1]]},rows)).toBe(false)
  expect(ownerOptions(project,{assigneeId:"inactive"}).eligible).toBe(false)
})

test("ticket panel state survives a refresh only for the same actor, scope and ticket", () => {
  const filters = {}
  const state = (board,row=ticket) => ticketDetailState({board,filters},row)
  const first = state(project)
  first.collapsed = true
  expect(state({...project},{...ticket,version:4})).toBe(first)
  expect(state({...project,user:{id:"b"}}).collapsed).toBe(false)
  const local = state(project)
  expect(state({...project,projectId:null})).not.toBe(local)
  expect(state(project,{id:"other"})).not.toBe(state(project))
})
