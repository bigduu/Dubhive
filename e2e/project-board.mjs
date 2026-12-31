import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("a project owner can drag into a custom column and cancel dispatch without moving the ticket", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-board-"))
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
  const page = await browser.newPage({ viewport: { width: 1920, height: 960 } })
  page.setDefaultTimeout(7500)
  async function post(path, data) {
    const res = await page.request.post(url + "/api/" + path, { data })
    assert.equal(res.status(), 200, await res.text())
    return res.json()
  }
  await post("setup", { name: "Owner", password: crypto.randomUUID() })
  const project = await post("projects", { name: "发布" })
  const base = "projects/" + project.id + "/"
  const { code } = await post(base + "pair", {})
  const { deviceId } = await post("client/register", { code, name: "测试机", workspace: home, harness: "ACP" })
  const bot = await post(base + "bots", { name: "测试员", instructions: "核对版本", deviceId })
  const ticket = await post(base + "tickets", { operationId: crypto.randomUUID(), title: "检查版本", acceptance: "提交结果" })

  await page.goto(url + "/?project=" + project.id + "&view=board")
  const backlog = page.locator("[data-lane=backlog]")
  await backlog.locator(".column-options").click()
  await page.locator("#add-column").click()
  const row = page.locator('[data-column^="custom-"]')
  await row.locator("[name=columnName]").fill("待确认")
  const columnId = await row.getAttribute("data-column")
  await page.locator("#modal button[type=submit]").click()
  const custom = page.locator('[data-lane="' + columnId + '"]')
  const card = '[data-ticket="' + ticket.id + '"]'
  async function drag(source, target) {
    await source.locator(card).hover()
    await page.mouse.down()
    await target.locator(".lane-head h3").hover()
    await page.locator(".ticket-ghost").waitFor()
    await page.mouse.up()
  }
  await custom.locator(".lane-head").getByText("待确认", { exact: true }).waitFor()
  await drag(backlog, custom)
  await custom.locator(card).waitFor()
  await page.reload()
  await drag(custom, page.locator("[data-lane=queued]"))
  await page.locator("#modal [name=botId]").selectOption(bot.id)
  assert.equal(await page.locator("#modal #dispatch").isEnabled(), true)
  await page.keyboard.press("Escape")
  await page.locator("#modal").waitFor({ state: "hidden" })
  await custom.locator(card).waitFor()
  await page.locator("#project-more").click()
  await page.locator("#project-workflow").click()
  await page.locator(".workflow-step").filter({ hasText: "待确认" }).waitFor()
  await page.locator("#workflow-settings").click()
  assert.equal(await row.locator("[name=columnName]").inputValue(), "待确认")
  await page.keyboard.press("Escape")
  await page.locator("#tabs [data-tab=overview]").click()
  await page.locator(".metric").filter({ hasText: "待确认" }).click()
  await custom.locator(card).waitFor()
  assert.equal(await page.locator(".lane").count(), 1)
  await custom.locator(card).click()
  await page.locator("#issue-workflow").click()
  assert.equal(await page.locator('.workflow-step[aria-current=step]').getAttribute("data-step"), columnId)
  await page.keyboard.press("Escape")
  await page.locator("#ticket-detail #dispatch-agent").click()
  await page.locator("#modal [name=name]").fill("复核专员")
  await page.locator("#modal [name=instructions]").fill("确认发布条件")
  await page.locator("#modal [name=deviceId]").selectOption(deviceId)
  await page.locator("#modal button[type=submit]").click()
  await page.locator("#modal").waitFor({ state: "hidden" })
  await page.locator("#ticket-detail #dispatch:enabled").waitFor()
  assert.match(await page.locator("#ticket-detail [name=botId] option:checked").innerText(), /复核专员/)
  const board = await (await page.request.get(url + "/api/board?project=" + project.id)).json()
  assert.equal(board.tickets[0].columnId, columnId)
  assert.equal(board.tickets[0].status, "backlog")
  assert.deepEqual(board.assignments, [])

  // Keep the preview in sync when the destination changes after deletion.
  await page.goto(url + "/?project=" + project.id + "&view=board")
  await custom.locator(".column-options").click()
  await row.getByRole("button", { name: "删除列" }).click()
  const notice = page.locator("#modal [role=status]")
  await notice.filter({ hasText: "移到「待办」" }).waitFor()
  await page.locator('[data-column=backlog] input[type=checkbox]').uncheck()
  await notice.filter({ hasText: "移到「待规划」" }).waitFor()
  await page.locator('[data-column=planning] [name=columnName]').fill("需要规划")
  await notice.filter({ hasText: "移到「需要规划」" }).waitFor()
  await page.locator("#modal button[type=submit]").click()
  await page.locator("[data-lane=planning]").locator(card).waitFor()
  assert.equal(await backlog.count(), 0)
})
