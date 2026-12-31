import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("edit project details, protect a stale draft and respect read-only grants", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-detail-"))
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
  const page = await browser.newPage({ viewport: { width: 874, height: 992 } })
  page.setDefaultTimeout(7500)
  const query = page.request
  async function post(path, data) {
    const res = await query.post(url + "/api/" + path, { data })
    assert.equal(res.status(), 200, await res.text())
    return res.json()
  }
  const password = crypto.randomUUID()
  await post("setup", { name: "Owner", password })
  const reader = await post("users", { name: "Reader", password })
  const project = await post("projects", { name: "交付管理", overview: "原始范围" })
  const base = "projects/" + project.id + "/"
  await post(base + "grants", { role: "viewer", subjectType: "user", subjectId: reader.id })
  const goal = await post(base + "goals", { title: "验收界面" })
  await post(base + "tickets", { goalId: goal.id, title: "校验进度", acceptance: "符合预期", operationId: crypto.randomUUID() })
  const projectURL = url + "/?project=" + project.id
  await page.goto(projectURL)
  const name = page.locator(".overview input[name=name]")
  await page.locator(".overview h1 button").click()
  await name.fill("交付周报")
  await name.press("Enter")
  await page.locator(".overview h1 button").filter({ hasText: "交付周报" }).waitFor()
  const change = async (key, value) => {
    const open = page.locator("#project-" + key)
    await open.click()
    await page.locator(".property .pop-body button").filter({ hasText: value }).click()
    await open.filter({ hasText: value }).waitFor()
  }
  await change("status", "进行中")
  await change("priority", "紧急")
  await change("leadId", "Reader")
  await page.locator("#project-targetDate").click()
  await page.locator(".properties input[name=targetDate]").fill("2028-04-17")
  await page.locator(".properties").getByRole("button", { name: "应用" }).click()
  await page.locator("#project-targetDate").filter({ hasText: "2028" }).waitFor()
  const description = page.locator(".overview textarea[name=overview]")
  await page.locator("#project-overview").click()
  await description.fill("新的交付范围")
  await description.press("Control+Enter")
  await page.locator("#project-overview").filter({ hasText: "新的交付范围" }).waitFor()
  await page.reload()
  await page.locator(".properties .priority.urgent").waitFor()
  const data = await (await query.get(url + "/api/board")).json()
  const profile = data.profiles[project.id]
  assert.equal(profile.status, "in_progress")
  assert.equal(profile.targetDate, "2028-04-17")
  assert.equal(profile.leadId, reader.id)
  assert.equal(data.overview, "新的交付范围")
  await page.locator("#project-overview").click()
  await description.fill("不要覆盖别人的内容")
  await post(base + "profile", { ...profile, name: "另一窗口", overview: "服务器版本" })
  const conflict = page.waitForResponse(res => res.url().endsWith("/profile") && res.status() === 409)
  await description.press("Control+Enter")
  await conflict
  assert.equal(await description.inputValue(), "不要覆盖别人的内容")
  await page.locator("[data-project-editing]").getByRole("button", { name: /取消/ }).click()
  await page.locator(".overview h1").filter({ hasText: "另一窗口" }).waitFor()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-tab="board"]').click()
  await page.locator("#properties-toggle").click()
  await page.locator("#modal #project-overview").click()
  await page.locator("#modal textarea[name=overview]").fill("移动端修改")
  await page.locator("#modal [data-project-editing]").getByRole("button", { name: "保存" }).click()
  await page.locator("#modal #project-overview").filter({ hasText: "移动端修改" }).waitFor()
  assert.equal(await page.locator("#modal").evaluate(el => el.scrollWidth > el.clientWidth), false)
  await page.setViewportSize({ width: 874, height: 992 })
  await post("logout", {})
  await post("login", { name: "Reader", password })
  await page.goto(projectURL)
  await page.locator(".overview").getByText("移动端修改").waitFor()
  assert.equal(await page.locator("#edit-project, #project-status, #project-overview, .overview h1 button").count(), 0)
  await page.locator(".goal-line").click()
  await page.locator(".ticket").filter({ hasText: "校验进度" }).waitFor()
})
