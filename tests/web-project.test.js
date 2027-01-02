import { expect, test } from "bun:test"
import { goalProgress, profileCommand, projectState } from "../apps/web/project-model.js"

const board = {
  user:{ id:"u", admin:true }, projectId:"p", permissions:["manage"], overview:"原范围",
  projects:[{ id:"other", name:"另一个项目" }, { id:"p", name:"本项目" }],
  profiles:{ p:{ revision:4, status:"planned", priority:"high", leadId:"owner", startDate:null,
    targetDate:"2027-02-01", leadName:"姓名" } },
}

test("profile edits share a revision and only submit the active project's editable fields", () => {
  const inline = profileCommand(board, { priority:"low" })
  expect(inline.path).toBe("profile")
  expect(inline.data).toEqual({ name:"本项目", overview:"原范围", revision:4, status:"planned", priority:"low",
    leadId:"owner", startDate:null, targetDate:"2027-02-01" })
  const form = profileCommand(board, { ...inline.data, revision:99, leadId:"", targetDate:"", projectId:"other" })
  expect(form.data).toEqual({ ...inline.data, leadId:null, targetDate:null })
  expect(() => profileCommand({ ...board, permissions:["view"] }, {})).toThrow("项目管理权限")
  expect(() => profileCommand({ ...board, projectId:null }, {})).toThrow("项目管理权限")
  const create = profileCommand(null, form.data)
  expect(create.path).toBe("/projects")
  expect(create.data).not.toHaveProperty("leadId")
  expect(create.data).not.toHaveProperty("revision")
})

test("only the same member in the same project retains search and folded columns", () => {
  const filters = {}
  const state = projectState({ board, filters })
  state.query = "private"
  state.folded.add("backlog")
  expect(projectState({ board:{ ...board }, filters })).toBe(state)
  const other = projectState({ board:{ ...board, projectId:"other" }, filters })
  expect(other.query).toBe("")
  expect(other.folded.size).toBe(0)
  other.query = "other"
  expect(projectState({ board:{...board, projectId:"other", user:{id:"v"}}, filters }).query).toBe("")
})

test("overview and goals exclude duplicates even when they are the only ungrouped tickets", () => {
  const goals = [{ id:"g", title:"发布" }]
  const tickets = [{ status:"duplicate" }, { goalId:"g", status:"accepted" }, { goalId:"g", status:"duplicate" }]
  expect(goalProgress({ goals, tickets })).toEqual([{ ...goals[0], accepted:1, total:1 }])
  tickets.push({ status:"queued" })
  expect(goalProgress({ goals, tickets })[1]).toEqual({ id:null, title:"未归类", accepted:0, total:1 })
})
