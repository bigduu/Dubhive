import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("project cards, grouped moves, swimlanes and inline controls use the selected project's permissions", { timeout: 75000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-project-board-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    try { await browser?.close() } finally {
      if (server.kill()) await once(server, "close")
      await rm(home, { recursive: true, force: true })
    }
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1320, height: 860 } })
  page.setDefaultTimeout(7500)
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  async function post(path, data) {
    const res = await page.request.post(url + "/api/" + path, { data })
    assert.ok(res.ok(), await res.text())
    return res.json()
  }
  const credentials = { name: "小李", password: crypto.randomUUID() }
  await post("setup", { name: "项目管理员", password: crypto.randomUUID() })
  const member = await post("users", credentials)
  const p = await post("projects", { name: "不应被更新" })
  const name = "DubHive · 研发交付与跨平台联网测试"
  const project = await post("projects", { name, overview: "保留说明", priority: "high" })
  const base = "projects/" + project.id
  await post(base + "/grants", { subjectType: "user", subjectId: member.id, role: "viewer" })
  await post(base + "/tickets", { operationId: crypto.randomUUID(), title: "文档" })
  const card = page.locator('[data-project-card="' + project.id + '"]')
  const original = page.locator('[data-project-card="' + p.id + '"]')
  const ready = page.locator(".portfolio-lanes")
  const mode = async key => {
    await page.locator("#display").click()
    await page.locator(".layout-choices [value=" + key + "]").click()
  }
  await page.goto(url)
  await mode("board")
  await ready.waitFor()
  assert.equal(await card.locator(".tile-open").innerText(), name)
  assert.ok(await card.locator(".tile-open strong").evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.equal(await original.locator("progress").count(), 0)
  assert.doesNotMatch(await original.innerText(), /未设置|0\s*\/\s*0/)
  const moved = page.locator('[data-column="in_progress"]')
  await card.locator(".tile-open").dragTo(moved)
  await moved.locator(".project-tile").waitFor()
  assert.ok(await original.evaluate(el => el.closest("[data-column]").dataset.column === "planned"))
  await card.locator(".tile-priority").click()
  await page.locator(".project-pop .profile-option").getByText("紧急").click()
  await card.locator(".priority.urgent").waitFor()
  await card.locator(".tile-leadId").click()
  await page.locator(".project-pop .profile-option").getByText(credentials.name, { exact: true }).click()
  await card.locator('.tile-leadId[title*="小李"]').waitFor()
  await card.hover()
  await card.locator(".tile-targetDate").click()
  await page.locator(".project-pop input[type=date]").fill("2028-08-01")
  await page.locator(".project-pop").getByText("应用").click()
  await card.locator("time").waitFor()
  const b = await (await page.request.get(url + "/api/board?project=" + project.id)).json()
  assert.equal(b.overview, "保留说明")
  assert.equal(b.profiles[project.id].leadId, member.id)
  assert.equal(b.profiles[project.id].targetDate, "2028-08-01")
  assert.equal(b.profiles[p.id].revision, 1)
  await page.locator("#display").click()
  await page.locator("[name=projectGroup]").selectOption("priority")
  await page.locator('[data-column="urgent"] .project-tile').waitFor()
  await mode("swimlane")
  const lane = page.locator(".portfolio-swimlane").filter({ hasText: "小李" })
  await lane.locator(".portfolio-toggle").click()
  await card.waitFor({ state: "hidden" })
  await lane.locator(".portfolio-toggle").click()
  await lane.locator('[data-column="in_progress"] .project-tile').waitFor()
  await page.locator("#display").click()
  await page.locator("[name=projectRows]").selectOption("priority")
  await page.locator(".portfolio-swimlane").filter({ hasText: "紧急" }).locator('[data-column="in_progress"] .project-tile').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.locator(".portfolio-matrix").waitFor()
  assert.ok(await page.locator("#page").evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await card.locator(".tile-open").click()
  await page.locator("#project-name").waitFor()
  await post("logout", {})
  await post("login", credentials)
  await page.goto(url + "/?layout=board")
  await card.waitFor()
  assert.equal(await card.getAttribute("draggable"), null)
  assert.equal(await card.locator("button.tile-field").count(), 0)
  assert.deepEqual(errors, [])
})
