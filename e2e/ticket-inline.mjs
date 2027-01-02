import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("inline edits use the active audience, keep conflicts and respect viewer access", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-ticket-ui-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    await browser?.close()
    if (server.kill()) await once(server, "close")
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const post = async (path, data) => {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "陈岚", password: crypto.randomUUID() })
  const profile = { name: "周遥", password: crypto.randomUUID() }
  const member = await post("users", profile)
  const project = await post("projects", { name: "桌面应用" })
  const base = "projects/" + project.id + "/"
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  await post(base + "grants", { subjectType: "user", subjectId: member.id, role: "viewer" })
  const create = path => post(path + "tickets", { title: "校对更新说明", operationId: crypto.randomUUID() })
  const local = await create(base)
  const shared = await create("workspace/")
  const open = (target, ticket) => target.goto(url + "/?view=ticket&ticket=" + ticket.id)
  const detail = page.locator("#ticket-detail")
  const side = page.locator(".issue-side")
  const edit = async (key, value, shortcut = "Control+Enter") => {
    await detail.locator("#edit-" + key).click()
    const input = detail.locator("[data-project-editing] [name=" + key + "]")
    await input.fill(value)
    await input.press(shortcut)
    await detail.locator("#edit-" + key).filter({hasText:value}).waitFor()
  }
  await open(page, local)
  await detail.locator("#edit-title").waitFor()
  await side.getByRole("combobox", { name:"负责人" }).click()
  assert.deepEqual(await side.getByRole("option").allInnerTexts(), ["未指派 · 待分配", "陈岚"])
  await page.keyboard.press("Escape")
  await detail.locator("#edit-title").click()
  await detail.locator("[name=title]").fill("放弃本次修改")
  await page.keyboard.press("Escape")
  await detail.getByRole("heading", { name:local.title }).waitFor()
  await edit("title","校对桌面应用更新说明","Enter")
  await edit("description","核对安装说明与版本号，补充升级路径。")
  await edit("acceptance","Windows 和 macOS 安装说明均可复现。")
  await side.getByText("添加属性").click()
  await side.getByRole("combobox",{name:"优先级"}).click()
  await side.getByRole("option",{name:"高",exact:true}).click()
  await side.locator(".issue-prop").filter({hasText:"优先级"}).getByRole("combobox").filter({hasText:"高"}).waitFor()
  await detail.locator("#ticket-activity").getByText("更新了优先级").waitFor()
  assert.equal(await side.locator(".optional-props").evaluate(node => node.open), false)
  await side.getByText("添加属性").click()
  await side.locator("#change-dueDate").click()
  await side.locator("input[name=dueDate]").fill("2030-01-31")
  await side.getByRole("button",{name:"应用"}).click()
  await side.locator("#change-dueDate .ticket-due").filter({hasText:"2030-01-31"}).waitFor()
  const updated = (await board()).tickets.find(t=>t.id===local.id)
  assert.equal(updated.priority,"high")
  assert.equal(updated.version,local.version+5)
  const viewer = await browser.newPage()
  viewer.setDefaultTimeout(10000)
  assert.ok((await viewer.request.post(url + "/api/login", { data: profile })).ok())
  await open(viewer, local)
  await viewer.getByRole("heading",{name:updated.title}).waitFor()
  assert.equal(await viewer.locator(".issue-side .optional-props, .issue-side [role=combobox], #ticket-detail .inline-trigger").count(),0)
  await open(page, shared)
  await side.getByText("工作空间所有成员").waitFor()
  assert.equal(await side.locator("#change-goalId").count(),0)
  await side.getByRole("combobox",{name:"负责人"}).click()
  await side.getByRole("option",{name:profile.name}).click()
  await detail.locator("#ticket-activity").getByText(/更新了负责人为 周遥/).waitFor()
  await detail.locator("#edit-description").click()
  const draft = detail.locator("[name=description]")
  await draft.fill("本地尚未提交的描述")
  const response = await viewer.request.post(url+"/api/workspace/tickets/"+shared.id+"/edit",
    { data:{ version:shared.version+1, operationId:crypto.randomUUID(), description:"同事已经更新的内容" } })
  assert.ok(response.ok(),await response.text())
  await draft.press("Control+Enter")
  await detail.getByRole("button",{name:"取消并刷新"}).waitFor()
  assert.equal(await draft.inputValue(),"本地尚未提交的描述")
  await draft.press("Escape")
  await detail.locator("#edit-description").filter({hasText:"同事已经更新的内容"}).waitFor()
  assert.deepEqual(errors, [])
})
