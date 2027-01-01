import { pick } from "./helpers/picker.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("unfiled queue, shared dynamic view, comment search, existing member grant and ownership handoff", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-unscoped-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    for (const c of browser?.contexts() ?? []) await c.close()
    await browser?.close()
    if (server.kill()) await once(server, "close")
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1220, height: 930 } })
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
  const el = selector => page.locator(selector)
  const modal = el("#modal")
  const input = key => modal.locator("[name="+key+"]")
  const nav = tab => el("#rail [data-view="+tab+"]").click()
  const submit = async () => {
    await modal.locator("button[type=submit]").click()
    await modal.waitFor({ state:"hidden" })
  }
  const button=(root,name)=>root.getByRole("button",{name,exact:true})
  const personal = await post("workspace/tickets",{title:"工作空间记录",operationId:crypto.randomUUID()})
  await post("workspace/tickets/"+personal.id+"/comment",{version:1,body:"请核对汇总表 👋",operationId:crypto.randomUUID()})
  await post("projects/"+project.id+"/tickets",{title:"仅限桌面组",operationId:crypto.randomUUID()})
  await page.goto(url+"/?view=issues")
  await nav("unfiled")
  await el(".work-label").filter({hasText:"工作空间记录"}).first().waitFor()
  assert.equal(await el(".work-label").filter({hasText:"仅限桌面组"}).count(),0)
  await el("#display").click()
  await button(el(".view-actions"),"保存为新视图").click()
  await input("name").fill("共享待办")
  await input("visibility").selectOption("workspace")
  await submit()
  await el(".active-view").getByText("共享待办",{exact:true}).waitFor()
  await el("#search-all").click()
  await modal.locator("[type=search]").fill("汇总表")
  const hit=modal.locator(".search-excerpt mark")
  assert.equal(await hit.innerText(),"汇总表")
  await hit.click()
  await el("#ticket-detail").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("ticket"),personal.id)
  assert.ok(new URL(page.url()).searchParams.get("activity"))
  await page.goto(url+"/?view=teams")
  const manage=button(el(".team-member").filter({hasText:profile.name}),"管理")
  await manage.click()
  await el("#member-join").click()
  await pick(modal,"加入项目", project.name)
  await submit()
  const other=await browser.newPage()
  const login=async()=>assert.equal((await other.request.post(url+"/api/login",{data:profile})).status(),200)
  await login()
  await other.goto(url+"/?view=issues")
  await other.locator("#rail [data-saved]").filter({hasText:"共享待办"}).click()
  await other.locator(".work-label").filter({hasText:"工作空间记录"}).first().waitFor()
  assert.equal(await other.locator(".work-label").filter({hasText:"仅限桌面组"}).count(),0)
  await manage.click()
  await el("#role-owner").click()
  await submit()
  await login()
  const board=await (await other.request.get(url+"/api/board")).json()
  assert.equal(board.user.workspaceOwner,true)
  assert.deepEqual(board.permissions,["view"])
  assert.deepEqual(errors,[])
})
