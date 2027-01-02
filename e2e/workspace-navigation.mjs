import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("workspace navigation drops project permissions and restores explicit destinations with browser history", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-navigation-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { ...process.env, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
  })
  t.after(async () => {
    if (server.kill()) await once(server, "close")
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(7500)
  const query = page.request
  async function post(path, data) {
    const res = await query.post(url + "/api/" + path, { data })
    assert.equal(res.status(), 200, await res.text())
    return res.json()
  }
  const password = crypto.randomUUID()
  await post("setup", { name: "Owner", password })
  const el = selector => page.locator(selector)
  const view = key => el("#page[data-view=" + key + "]").waitFor()
  const scope = () => new URL(page.url()).searchParams.get("project")
  await page.goto(url)
  await el("#first-unfiled").click()
  assert.equal(await el("#modal [name=projectId]").inputValue(), "")
  await page.keyboard.press("Escape")
  await el("#first-project").click()
  await el("#modal [name=name]").fill("产品开发")
  await el("#modal button[type=submit]").click()
  await view("overview")
  const project = scope()
  assert.ok(project)
  assert.equal(await el(".metric").count(), 0)
  await el("#project-git").click()
  await view("repositories")
  const reads = []
  page.on("request", request => {
    const u = new URL(request.url())
    if (u.pathname === "/api/board") reads.push(u.searchParams)
  })
  await el("#repo-runtimes").click()
  await view("runtimes")
  assert.equal(scope(), null)
  assert.ok(reads.some(p => p.has("library") && p.get("scope") === "workspace" && !p.has("project")))
  await page.goBack()
  await view("repositories")
  assert.equal(scope(), project)
  await page.goForward()
  await view("runtimes")
  await el("#dock-work").click()
  await view("issues")
  await el("#compose").click()
  assert.equal(await el("#modal [name=projectId]").inputValue(), "")
  await page.keyboard.press("Escape")

  reads.length = 0
  await page.goto(url + "/?view=agents&project=" + project)
  await view("agents")
  assert.equal(scope(), null)
  assert.ok(!reads.some(p => p.has("project")))
  await el("#search-all").click()
  await el("#modal .result").filter({hasText:"产品开发"}).click()
  await view("overview")
  assert.equal(scope(), project)
  await el("#first-issue").click()
  await el('#modal [name=projectId] option:checked').filter({hasText:"产品开发"}).waitFor({state:"attached"})
  await page.keyboard.press("Escape")
  await page.goBack()
  await view("agents")

  // Primary navigation names sections. Their pages appear only inside that section.
  const primary = el("#dock [data-section]")
  assert.deepEqual(await primary.allTextContents(),["工作","团队","对话","知识库","设置"])
  assert.equal(await el("#dock [data-view],#dock-teams,#dock-scheduled,#dock-rules").count(),0)
  assert.equal(await el("#dock [aria-current]").innerText(),"团队")
  assert.equal(await el("#rail [data-view=runtimes]").innerText(),"执行环境")
  assert.equal(await el("#rail [data-view=teams]").count(),1)
  assert.equal(await el("#rail [data-view=workflows]").count(),0)
  await el("#dock-work").click()
  await view("issues")
  assert.equal(await el("#rail [data-view=workflows]").count(),1)
  await el("#rail [data-view=scheduled]").click()
  await view("scheduled")
  assert.equal(await el("#dock [aria-current]").innerText(),"工作")
  assert.equal(await el("#rail [aria-current=page]").innerText(),"已预约")
  await el("#dock-work").click()
  assert.equal(await el("#rail").isVisible(),false)
  await el("#dock-work").click()
  assert.equal(await el("#rail").isVisible(),true)
  await view("scheduled")
  await el("#hamburger").click()
  await el("#dock-bots").click()
  await view("agents")
  assert.equal(await el("#rail [data-view=teams]").isVisible(),true)
  await page.goBack()
  await view("scheduled")
  assert.equal(await el("#dock [aria-current]").innerText(),"工作")

  // Exercise each registered destination through the address bar, including
  // cold loads where no previous page has populated a workspace library.
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const ticket = await post("workspace/tickets",{title:"核对导航",operationId:crypto.randomUUID()})
  const routes = await page.evaluate(async () => {
    const { pages } = await import("/pages.js")
    return Object.entries(pages).map(([key,{scope,section}]) => ({key,scope,section}))
  })
  for (const route of routes) {
    const params = new URLSearchParams({view:route.key})
    if (route.key === "ticket") params.set("ticket",ticket.id)
    else if (route.scope !== "workspace") params.set("project",project)
    await page.goto(url + "/?" + params)
    await view(route.key)
    assert.ok(await el("#page > *").count(),route.key)
    assert.equal(await el("#dock [aria-current]").getAttribute("data-section"),route.section,route.key)
    assert.equal(scope(),params.get("project"),route.key)
  }
  assert.deepEqual(errors,[])

  const reader = await post("users", { name: "Reader", password })
  await post("projects/" + project + "/grants", {role:"viewer", subjectType:"user", subjectId:reader.id})
  await post("logout", {})
  await post("login", { name:"Reader", password })
  for (const key of ["connections","repositories","access","chat"]) {
    await page.goto(url + "/?project=" + project + "&view=" + key)
    await view("overview")
    assert.equal(await el("#first-issue,#edit-project,#project-git,[data-tab=" + key + "]").count(), 0)
    assert.equal(new URL(page.url()).searchParams.get("view"), "overview")
  }
  reads.length = 0
  await page.goto(url + "/?project=" + project + "&view=teams")
  await view("projects")
  assert.equal(scope(),null)
  assert.ok(!reads.some(p => p.has("project")))
  await el("#dock-bots").click()
  await view("agents")
  assert.equal(await el("#rail [data-view=teams]").count(),0)
})
