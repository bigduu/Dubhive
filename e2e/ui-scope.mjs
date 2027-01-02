import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"
import { pick } from "./helpers/picker.mjs"

test("a project draft is never promoted to the workspace or carried into another account", {timeout:60000}, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-ui-scope-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env:{HOME:home, PATH:process.env.PATH, DUBHIVE_HOME:home, DUBHIVE_PORT:"0"},
    stdio:["ignore","pipe","inherit"],
  })
  let browser
  t.after(async () => {
    await browser?.close()
    if (server.kill()) await once(server, "close")
    await rm(home, {recursive:true,force:true})
  })
  const [line] = await once(server.stdout, "data", {signal:AbortSignal.timeout(15000)})
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const admin = await browser.newContext()
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(actor, path, data) {
    const response = await actor.request.post(url+"/api/"+path, {data})
    assert.equal(response.status(),200,await response.text())
    return response.json()
  }
  await post(admin,"setup",{name:"管理员",password:crypto.randomUUID()})
  const project = await post(admin,"projects",{name:"内部工具"})
  const grant = (id,role) => post(admin,"projects/"+project.id+"/grants",{subjectType:"user",subjectId:id,role})
  async function member(name) {
    const login = {name,password:crypto.randomUUID()}
    const {id} = await post(admin,"users",login)
    await grant(id,"dispatcher")
    return {login,id}
  }
  const first = await member("陆川")
  const second = await member("林青")
  const modal = page.locator("#modal")
  const title = modal.locator("[name=title]")
  async function compose() {
    await page.locator("#compose").click()
    await modal.getByText("工作空间所有成员可见").waitFor()
    await pick(modal,"所属项目",project.name)
    await modal.getByText("仅项目成员可见").waitFor()
  }

  await post(page,"login",first.login)
  await page.goto(url+"/?view=preferences")
  const missing = await page.evaluate(async () => {
    const { pages } = await import("/pages.js")
    const { screens } = await import("/screens.js")
    return Object.keys(pages).filter(key => typeof screens[pages[key].screen ?? key] !== "function")
  })
  assert.deepEqual(missing,[])
  await compose()
  const draft = "尚未公开的项目草稿"
  await title.fill(draft)
  await modal.getByText("文字草稿已保存",{exact:false}).waitFor()
  await grant(first.id,null)
  await modal.getByText("当前项目不可用",{exact:false}).waitFor()
  assert.equal(await title.inputValue(),draft)
  assert.ok(await modal.locator("#save-ticket").isDisabled())
  assert.equal(await modal.getByRole("combobox",{name:"所属项目"}).innerText(),"重新选择项目")
  assert.doesNotMatch(await modal.textContent(),/内部工具/)
  const workspace = await post(page,"account/ticket-drafts",{action:"read",userId:first.id,projectId:null})
  assert.equal(workspace.text,undefined)

  // Switch accounts in the same cookie jar, leaving the first dialog open.
  await post(page,"login",second.login)
  await modal.waitFor({state:"hidden"})
  assert.equal(await modal.locator("form").count(),0)
  await page.goto(url+"/?view=preferences")
  await page.locator('#account[title="林青 · 账户"]').waitFor()
  const read = page.waitForResponse(response => response.url().endsWith("/account/ticket-drafts") &&
    response.request().postDataJSON().projectId === project.id)
  await compose()
  const response = await read
  assert.equal(response.status(),200)
  assert.equal((await response.json()).text,undefined)
  assert.equal(await title.inputValue(),"")
  assert.equal(await modal.getByText("恢复文字草稿").count(),0)
  await page.keyboard.press("Escape")
  await modal.waitFor({state:"hidden"})

  // The source stays visible when only the destination loses its grant.
  const issue = await post(page,"workspace/tickets",{title:"确认移动范围",operationId:crypto.randomUUID()})
  await page.goto(url+"/?view=ticket&ticket="+issue.id)
  await pick(page,"所属项目",project.name)
  await modal.locator(".move-scope").waitFor()
  await grant(second.id,null)
  await modal.waitFor({state:"hidden"})
  assert.equal(await modal.locator("form").count(),0)
  await page.locator("#ticket-detail h1").filter({hasText:"确认移动范围"}).waitFor()
  assert.equal(await page.locator("[name=moveProjectId]").count(),0)
  assert.doesNotMatch(await page.locator("main").innerText(),/内部工具/)
  assert.deepEqual(errors,[])
})
