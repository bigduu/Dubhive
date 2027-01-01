import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("project shortcuts preserve workspace navigation and a personal pin follows only readable tickets", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-ticket-nav-"))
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
  await post("setup", {name:"管理者", password:crypto.randomUUID()})
  const docs = await post("projects", {name:"产品文档"})
  const restricted = await post("projects", {name:"客户支持"})
  const login = {name:"林青", password:crypto.randomUUID()}
  const reader = await post("users", login)
  for (const [p, role] of [[docs,"dispatcher"], [restricted,"viewer"]])
    await command(p, "grants", {subjectType:"user", subjectId:reader.id, role})
  const older = await command(docs, "tickets", {title:"核对版本说明"})
  for (let i = 1; i <= 5; i++) await command(docs, "tickets", {title:"文档校对 " + i})
  await post("logout", {})
  await post("login", login)
  const byName = name => page.getByRole("button", {name, exact:true})
  const modal = page.locator("#modal")
  const scope = modal.locator('[name=projectId]')
  await page.goto(url + "/?view=issues")
  await byName("在「产品文档」中新建工单").click()
  assert.equal(await byName("在「客户支持」中新建工单").count(), 0)
  assert.equal(await scope.inputValue(), docs.id)
  await modal.locator('[name=description]').fill("校对新建工单的权限说明")
  await modal.locator("#save-ticket").click()
  await byName("查看工单").click()
  await page.locator("#ticket-detail").waitFor()
  assert.match(await page.title(), /校对新建工单的权限说明/)
  const status = page.locator("#change-columnId")
  await status.click()
  assert.equal(await page.getByRole("option", {name:"已验收"}).count(), 0)
  await page.getByRole("option", {name:"待规划"}).click()
  await status.filter({hasText:"待规划"}).waitFor()
  await page.locator("#return-ticket").click()
  await page.locator('#page[data-view=issues]').waitFor()
  assert.equal(new URL(page.url()).searchParams.get("project"), null)
  await page.locator("#compose").click()
  assert.equal(await scope.inputValue(), "")
  await page.keyboard.press("Escape")

  await page.goto(url + "/?view=ticket&ticket=" + older.id)
  const more = page.locator("#ticket-more")
  await more.click()
  await byName("在侧边栏中定位").click()
  const current = page.locator('#projects [data-rail-ticket="' + older.id + '"]')
  assert.ok(await current.isVisible())
  assert.equal(await current.getAttribute("aria-current"), "page")
  await more.click()
  await byName("固定到侧边栏").click()
  const pinned = page.locator('nav[aria-label="已固定工单"] button')
  await pinned.waitFor()
  await page.goto(url + "/?view=issues")
  await pinned.click()
  await more.click()
  await byName("取消固定").click()
  await pinned.waitFor({state:"detached"})
  assert.deepEqual(errors, [])
})
