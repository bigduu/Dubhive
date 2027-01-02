import { expect, test } from "bun:test"
import { bindings } from "../apps/web/harnesses.js"
import { modelField, projectField, pluginLabels } from "../apps/web/plugin-config.js"
import { projectPlugins } from "../apps/web/native-projects.js"

const cap = { model:false, resume:true, nativeProject:"required" }
const plugin = { id:"bamboo", status:"ready", capabilities:cap }
const device = { id:"scoped", defaultHarnessId:"bamboo", harnesses:[plugin], botOnly:true,
  nativeProjects:[{ harnessId:"bamboo", key:"local", name:"Design" },{ harnessId:"codex",key:"elsewhere",name:"Docs" },
    { harnessId:"bamboo",projectId:"b",key:"other",name:"Private" }] }
const bot = { id:"writer", name:"Editor", deviceId:"scoped", harnessId:"bamboo" }
const board = { projectId:"a", permissions:["manage"], bots:[bot], devices:[device] }

test("only recognized fields in the appropriate scope produce plugin controls", () => {
  expect(modelField(plugin)).toBeFalsy()
  expect(projectField(plugin).key).toBe("nativeProjectId")
  expect(projectField(plugin).required).toBe(true)
  expect(pluginLabels(plugin)).toContain("原生续接")
  const shape = { ...plugin, capabilities:{ ...cap, model:true }, fields:[
    { key:"modelId", scope:"project", type:"text" },
    { key:"nativeProjectId", scope:"project", type:"script" },
  ] }
  expect(modelField(shape)).toBeFalsy()
  expect(projectField(shape)).toBeFalsy()
  expect(modelField({status:"ready"}).key).toBe("modelId")
})

test("native options are local to a managed project and an exact plugin and device grant", () => {
  const [row] = projectPlugins(board,device)
  expect(row.options).toEqual([device.nativeProjects[0]])
  expect(row.names).toEqual(["Editor"])
  expect(projectPlugins({...board,projectId:null},device)).toEqual([])
  expect(projectPlugins({...board,permissions:["view"],user:{admin:true}},device)).toEqual([])
  expect(projectPlugins(board,{...device,revoked:true})).toEqual([])
  expect(projectPlugins(board,{...device,id:"other"})).toEqual([])
  const [lost] = projectPlugins(board,{ ...device, harnesses:[], nativeBindings:{ bamboo:"old" } })
  expect(lost.options).toEqual([])
  expect(lost.previousKey).toBe("old")
})

test("a required native project blocks dispatch until bound and optional bindings never silently fall back", () => {
  const runnable = (overrides, agent = bot) => bindings({ ...board, bots:[agent], devices:[
    { ...device, harnesses:[{...plugin,...overrides}] }
  ] }).has(bot.id)
  expect(runnable({})).toBe(false)
  expect(runnable({nativeBound:true})).toBe(true)
  expect(runnable({nativeBound:true},{...bot,modelId:"unsupported"})).toBe(false)
  const optional = { capabilities:{...cap,nativeProject:"optional"} }
  expect(runnable(optional)).toBe(true)
  expect(runnable({...optional,nativeUnavailable:true})).toBe(false)
})
