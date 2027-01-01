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

  const reader = await post("users", { name: "Reader", password })
  await post("projects/" + project + "/grants", {role:"viewer", subjectType:"user", subjectId:reader.id})
  await post("logout", {})
  await post("login", { name:"Reader", password })
  await page.goto(url + "/?project=" + project + "&view=connections")
  await view("overview")
  assert.equal(await el("#first-issue,#edit-project,#project-git,[data-tab=connections]").count(), 0)
  assert.equal(new URL(page.url()).searchParams.get("view"), "overview")
})
