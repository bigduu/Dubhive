import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("create a ticket from any workspace page and reset project-bound fields when switching the destination", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-ticket-entry-"))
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
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data) {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  const command = (p, path, data) => post("projects/" + p.id + "/" + path, { operationId: crypto.randomUUID(), ...data })
  const lookup = async (p, title) => {
    const res = await page.request.get(url + "/api/board?project=" + p.id)
    assert.equal(res.status(), 200)
    return (await res.json()).tickets.find(ticket => ticket.title === title)
  }
  await post("setup", { name: "成员", password: crypto.randomUUID() })
  const compose = page.locator("#compose")
  const modal = page.locator("#modal")
  const field = name => modal.locator('[name="'+name+'"]')
  const save = modal.locator("#save-ticket")
  const pick = modal.getByRole("combobox", { name: "所属项目" })
  const choose = async name => {
    await pick.click()
    const search = modal.getByRole("searchbox", {name:"搜索所属项目"})
    await search.fill(name.slice(0,2))
    await search.press("Control+Enter")
    assert.ok(await search.isVisible())
    await modal.getByRole("option", { name, exact: true }).click()
  }

  await page.goto(url)
  await compose.click()
  await modal.getByText("工作空间所有成员可见").waitFor()
  assert.ok(await save.isDisabled())
  assert.equal(await field("projectId").inputValue(),"")
  assert.ok(await pick.isDisabled())
  await field("description").fill("无项目工单")
  const create = page.waitForResponse(url + "/api/workspace/tickets")
  await save.click()
  const created = await create
  assert.ok(created.ok(),await created.text())
  await modal.waitFor({state:"hidden"})
  const initial = await (await page.request.get(url + "/api/board?scope=workspace")).json()
  assert.equal(initial.projectId,null)
  assert.equal(initial.scope,"workspace")
  assert.equal(initial.projects.length,0)
  assert.deepEqual(initial.tickets.map(t => t.title),["无项目工单"])

  const mobile = await post("projects", { name: "移动应用" })
  const desktop = await post("projects", { name: "桌面应用" })
  const readOnly = await post("projects", { name: "只读项目" })
  const login = {name:"林青", password:crypto.randomUUID()}
  const user = await post("users", login)
  const grant = (p, role) => command(p,"grants",{subjectType:"user",subjectId:user.id,role})
  await grant(mobile, "dispatcher")
  await grant(desktop, "dispatcher")
  await grant(readOnly, "viewer")
  const dep = await command(desktop, "tickets", { title: "前一项工作" })
  const { code } = await command(desktop, "pair")
  const { deviceId } = await post("client/register", { code, name: "工作站", workspace: home, harness: "ACP" })
  const bot = await command(desktop, "bots", { name: "研发", instructions:"修改", deviceId })
  await post("logout", {})
  await post("login", login)
  await page.goto(url+"/?view=issues")
  await compose.click()
  const origin = page.url()
  assert.equal(await modal.locator("h2").first().innerText(), "新建工单")
  assert.ok(await field("description").evaluate(el=>el===document.activeElement))
  assert.equal(await field("projectId").inputValue(),"")
  assert.equal(await field("projectId").locator('option[value="'+readOnly.id+'"]').count(), 0)
  assert.ok(await save.isDisabled())
  await field("description").fill("先写描述，再确认项目")
  await field("title").fill("保留标题")
  await field("acceptance").fill("保留验收要求")
  await field("priority").selectOption("high")
  await choose(desktop.name)
  await field("assigneeId").selectOption("bot:"+bot.id)
  await modal.locator("#confirm-create-dispatch").check()
  assert.ok(await save.isEnabled())
  await modal.locator(".ticket-option summary").click()
  await field("parentId").selectOption(dep.id)
  await field("labels").fill("客户端")
  await modal.locator(".dependency-picker summary").click()
  await field("dependencyIds").check()
  assert.ok(await save.isDisabled())
  await choose(mobile.name)
  await modal.locator("#save-ticket:enabled").waitFor()
  assert.equal(await field("assigneeId").inputValue(),"")
  assert.equal(await field("parentId").count(),0)
  assert.equal(await field("dependencyIds").count(),0)
  assert.equal(await modal.locator("#confirm-create-dispatch").count(),0)
  assert.equal(await field("projectId").inputValue(),mobile.id)
  const posted = page.waitForResponse(r=>r.url().endsWith("/tickets"))
  await field("description").press("Control+Enter")
  const response = await posted
  assert.equal(response.url(), url+"/api/projects/"+mobile.id+"/tickets")
  assert.ok(response.ok(),await response.text())
  const saved = await response.json()
  assert.deepEqual([saved.title,saved.description,saved.acceptance,saved.priority,saved.labels],
    ["保留标题","先写描述，再确认项目","保留验收要求","high",["客户端"]])
  assert.equal(saved.assigneeId,null)
  assert.deepEqual(saved.dependencyIds,[])
  assert.equal(saved.parentId,null)
  assert.ok(await lookup(mobile, saved.title))
  assert.equal(await lookup(desktop,saved.title),undefined)
  await modal.waitFor({ state:"hidden" })
  assert.equal(page.url(),origin)

  // The first project's delayed response cannot replace a newer choice.
  await compose.click()
  const delayed = url + "/api/board?project=" + desktop.id
  const suspended = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route(delayed, async route => {
    const response = await route.fetch()
    suspended.resolve()
    await release.promise
    await route.fulfill({ response })
  }, { times:1 })
  await choose(desktop.name)
  await suspended.promise
  assert.ok(await save.isDisabled())
  await field("description").fill("加载中继续编辑")
  await choose(mobile.name)
  await modal.locator("#save-ticket:enabled").waitFor()
  const late = page.waitForResponse(delayed)
  release.resolve()
  await (await late).finished()
  assert.equal(await field("projectId").inputValue(),mobile.id)
  assert.equal(await field("description").inputValue(),"加载中继续编辑")
  assert.equal(await field("assigneeId").locator('option[value="bot:'+bot.id+'"]').count(),0)
  assert.equal(await field("parentId").locator('option[value="'+saved.id+'"]').count(),1)
  await page.keyboard.press("Escape")
  assert.equal(page.url(),origin)

  // Keep the confirmed destination for the next ticket, never its contents.
  await compose.click()
  await modal.getByRole("button", {name:"展开编辑器"}).click()
  assert.ok(await modal.evaluate(el=>el.classList.contains("expanded")))
  await modal.getByRole("button", {name:"收起编辑器"}).click()
  await choose(mobile.name)
  await field("description").fill("连续创建")
  await modal.locator(".dependency-picker summary").click()
  await modal.locator('[name=crossDependencyIds][value="'+dep.id+'"]').check()
  const repeat = modal.getByRole("checkbox", { name:"连续创建", exact:true })
  await repeat.check()
  await save.click()
  await page.waitForFunction(() => {
    const description = document.querySelector("#modal [name=description]")
    return description && description.value === ""
  })
  assert.equal(await field("projectId").inputValue(),mobile.id)
  assert.ok(await save.isDisabled())
  assert.ok(await repeat.isChecked())
  const blocked=await lookup(mobile,"连续创建")
  assert.ok(blocked)
  assert.equal(await modal.locator("[name=crossDependencyIds]:checked").count(),0)
  await page.keyboard.press("Escape")
  await page.goto(url+"/?view=ticket&ticket="+blocked.id)
  await page.locator(".prerequisites button").filter({hasText:dep.title}).click()
  await page.locator("#ticket-detail h1").filter({hasText:dep.title}).waitFor()
  assert.deepEqual(errors,[])
})
