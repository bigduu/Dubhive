import { expect, test } from "bun:test"
import { agents, fromWorkspace, versions, workflowSteps } from "../apps/web/workflow-draft.js"

const devices = [
  { id:"local", harness:"Bamboo" },
  { id:"git", harness:"Bamboo", git:{ repository:"app", base:"main" }, checkoutId:"repo" },
]
const board = { projectId:null, devices, bots:[
  {id:"shared", revision:3, deviceId:"local", workspaceShared:true},
  {id:"project", revision:4, deviceId:"local"},
  {id:"private", revision:5, deviceId:"local", workspaceShared:true, canInvoke:false},
  {id:"dev", revision:6, deviceId:"git", workspaceShared:true},
] }
const project = {...board, projectId:"project-id"}
const step = { name:" 开发 ", instructions:" 编写测试 ", boardStage:" ", botId:"shared" }
const handoff = { ...step, review:"human", memberId:"alice", humanName:" 确认 ", humanTask:" 复核 " }
const qa = { ...step, name:"QA", onFailure:0 }
const save = { bots:agents(board), reviewers:[{id:"alice"}], validate:true }

test("workflow editing follows the current scope and watches revocation of invocable agents", () => {
  expect([...agents(board).keys()]).toEqual(["shared"])
  expect([...agents(project).keys()]).toEqual(["shared","project","dev"])
  const revoked = {...board, bots:board.bots.filter(bot => bot.id !== "shared")}
  expect(versions(revoked)).not.toEqual(versions(board))
  expect(fromWorkspace(project,{workspace:true})).toBe(true)
  expect(fromWorkspace(board,{workspace:true})).toBe(false)
  for (const botId of ["private","project","dev"]) {
    expect(() => workflowSteps([handoff, {...qa,botId}],save)).toThrow("智能体")
  }
})

test("templates omit project bindings and a final step never keeps a hidden human handoff", () => {
  const rows = [handoff, {...handoff,name:"QA",onFailure:0}]
  const steps = workflowSteps(rows,{shared:true,validate:true})
  expect(steps).toEqual([
    {name:"开发",instructions:"编写测试",mode:"text",onFailure:null,reviewRequired:true,
      humanStep:{name:"确认",instructions:"复核"}},
    {name:"QA",instructions:"编写测试",mode:"text",onFailure:0},
  ])
  expect(workflowSteps(rows,save)[0]).toEqual({...steps[0],botId:"shared",botRevision:3,
    humanStep:{...steps[0].humanStep,memberId:"alice"}})
  expect(() => workflowSteps(rows,{...save,reviewers:[]})).toThrow("处理人")
})

test("preview tolerates incomplete edits, saving requires valid Git capabilities and rework targets", () => {
  const options = {bots:agents(project),git:true,validate:true}
  const dev = {...step,mode:"write",botId:"dev"}
  const review = {...qa,mode:"read",botId:"dev"}
  expect(workflowSteps([dev,review],options)[1].onFailure).toBe(0)
  for (const onFailure of [-1,1,2]) {
    const rows = [dev,review,{...review,onFailure}]
    expect(workflowSteps(rows,{...options,validate:false})[2].onFailure).toBe(onFailure)
    expect(() => workflowSteps(rows,options)).toThrow("返工目标")
  }
  expect(() => workflowSteps([dev,{...review,mode:"test"}],options)).toThrow("自动测试")
})
