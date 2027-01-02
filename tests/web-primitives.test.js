import { expect, test } from "bun:test"
import { receipt } from "../apps/web/command.js"
import { code } from "../apps/web/ticket-code.js"
import { due, phases, ticketPhases } from "../apps/web/ticket-display.js"

test("a retry reuses its ID only in the same editor, destination and payload", () => {
  const submit = receipt()
  const data = Object.freeze({ title:"Fix", labels:["QA"] })
  const workspace = "/workspace/tickets"
  const original = submit(workspace,data)
  expect(submit(workspace,structuredClone(data))).toEqual(original)
  expect(receipt()(workspace,data).data.operationId).not.toBe(original.data.operationId)
  const moved = submit("/projects/p/tickets",data)
  expect(moved.data.operationId).not.toBe(original.data.operationId)
  const edited = submit(moved.path,{...data,labels:[]})
  expect(edited.data.operationId).not.toBe(moved.data.operationId)
  expect(submit(moved.path,data).data.operationId).not.toBe(moved.data.operationId)
  expect(data).not.toHaveProperty("operationId")
})

test("ticket links and dates tolerate partial rows without consulting project state", () => {
  expect(code({number:42,projectId:null})).toBe("D-042")
  expect(code({number:42,projectId:"p"})).toBe("D-042")
  expect(code({id:"not-a-number"})).toBe("")
  expect(due({})).toBeNull()
  expect(due({dueDate:"2026-02-29"})).toBeNull()
})

test("collection sort order excludes the additional run outcomes", () => {
  expect(Object.keys(ticketPhases)).toEqual([
    "backlog","queued","scheduled","running","unknown","review","accepted","duplicate",
  ])
  expect(phases).toMatchObject(ticketPhases)
  expect(phases.returned).toBe("自动打回")
  expect(phases.waiting).toBe("等待子单验收")
})
