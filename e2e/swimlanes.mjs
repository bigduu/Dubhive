import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("group project tickets into aligned swimlanes, filter and move with confirmation", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-swimlane-"))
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
  const desktop = { width: 1280, height: 900 }
  const page = await browser.newPage({ viewport: desktop })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data) {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "项目主管", password: crypto.randomUUID() })
  const project = await post("projects", { name: "发布" })
  const base = "projects/" + project.id + "/"
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  const owner = (await board()).user
  const goal = await post(base + "goals", { title: "灰度" })
  const { code } = await post(base + "pair", {})
  const { deviceId } = await post("client/register", { code, name: "测试机", workspace: home, harness: "ACP" })
  const bot = await post(base + "bots", { name: "测试员", instructions: "核对版本", deviceId })
  const create = (title, extra) => post(base + "tickets", { title, acceptance: "核对完成", operationId: crypto.randomUUID(), ...extra })
  const free = await create("待认领")
  const task = await create("核对桌面版本", { assigneeId: owner.id, priority: "urgent", goalId: goal.id })
  const queued = await create("检查更新")
  await post(base + "tickets/" + queued.id + "/dispatch", { operationId: crypto.randomUUID(),
    version: queued.version, botId: bot.id, botRevision: bot.revision })

  await page.goto(url + "/?project=" + project.id + "&view=board")
  await page.locator("#tabs [data-tab=board]").click()
  await page.locator('#tabs [value="swimlane"]').click()
  const group = page.locator("#swimlane-group")
  const row = id => page.locator('[data-swimlane="' + id + '"]')
  const card = ticket => '[data-ticket="' + ticket.id + '"]'
  const unassigned = row("none")
  const member = row("member:" + owner.id)
  const agent = row("bot:" + bot.id)
  await unassigned.locator(card(free)).waitFor()
  assert.equal(new URL(page.url()).searchParams.get("layout"), "swimlane")
  await page.reload()
  await member.locator(card(task)).waitFor()
  await agent.locator('[data-lane=queued]').locator(card(queued)).waitFor()
  assert.equal(await page.locator(".swimlanes [data-ticket]").count(), 3)
  const columns = scope => scope.locator("[data-lane]").evaluateAll(cells => cells.map(c => c.getBoundingClientRect().x))
  assert.deepEqual(await columns(member), await columns(page.locator(".swim-head")))
  await member.locator(".swim-toggle").click()
  await member.locator(card(task)).waitFor({ state: "hidden" })
  await group.selectOption("priority")
  await row("urgent").locator(card(task)).waitFor()
  await row("urgent").locator("[data-lane=planning] > .tool").click()
  assert.equal(await page.locator("#modal [name=priority]").inputValue(), "urgent")
  assert.equal(await page.locator("#modal [name=columnId]").inputValue(), "planning")
  await page.keyboard.press("Escape")
  await group.selectOption("goal")
  await row(goal.id).locator(card(task)).waitFor()
  await page.locator("#filter-issues").click()
  const search = page.locator("input[name=ticketSearch]")
  await search.fill("桌面")
  assert.equal(await page.locator(".swimlanes [data-ticket]").count(), 1)
  await search.fill("")
  await page.keyboard.press("Escape")
  await group.selectOption("assignee")
  assert.equal(await member.locator(".swim-toggle").getAttribute("aria-expanded"), "false")
  await member.locator(".swim-toggle").click()
  const drag = async (source, target) => {
    await source.hover()
    await page.mouse.down()
    await target.hover()
    await page.locator(".ticket-ghost").waitFor()
    await page.mouse.up()
  }
  await drag(unassigned.locator(card(free)), member.locator(card(task)))
  await page.locator("#modal button[type=submit]").waitFor()
  assert.equal((await board()).tickets.find(item => item.id === free.id).assigneeId, null)
  await page.locator("#modal button[type=submit]").click()
  await member.locator(card(free)).waitFor()
  assert.equal((await board()).tickets.find(item => item.id === free.id).assigneeId, owner.id)
  await drag(member.locator(card(free)), member.locator("[data-lane=planning]"))
  await member.locator("[data-lane=planning]").locator(card(free)).waitFor()
  assert.equal((await board()).tickets.find(item => item.id === free.id).columnId, "planning")
  await page.setViewportSize({ width: 390, height: 844 })
  await member.locator(card(task)).waitFor()
  // Breakpoint changes redraw the board. Check the mounted grid after layout.
  await page.waitForFunction(() => {
    const grid = document.querySelector(".swimlanes")
    return innerWidth === 390 && grid?.clientWidth > 0 && grid.scrollWidth > grid.clientWidth
  })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await member.locator(card(task)).click()
  await page.locator("#ticket-detail").waitFor()
  await page.goBack()
  await member.locator(card(task)).waitFor()
  // A manual placement in a lane must survive a switch to the project list.
  await page.goto(url + "/?project=" + project.id + "&view=board&layout=list")
  await page.locator(".index-row" + card(free)).waitFor()
  const snapshot = await board()
  const expected = snapshot.boardColumns.flatMap(c => snapshot.ticketOrder[c.id].ids)
  assert.deepEqual(await page.locator(".index-row").evaluateAll(rows => rows.map(r => r.dataset.ticket)), expected)
  assert.deepEqual(errors, [])
})
