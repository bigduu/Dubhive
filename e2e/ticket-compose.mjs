import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("compose from a description, keep an explicit title and support mobile", { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-compose-"))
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
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const post = async (path, data) => {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.ok(response.ok(), await response.text())
    return response.json()
  }
  await post("setup", { name: "顾妍", password: crypto.randomUUID() })
  const project = await post("projects", { name: "移动阅读" })
  await page.goto(url + "/?project=" + project.id + "&view=board")
  const modal = page.locator("#modal")
  const create = page.locator("#new-ticket")
  const description = modal.locator("[name=description]")
  const title = modal.locator("[name=title]")
  const save = modal.locator("#save-ticket")
  const submit = async action => {
    const posted = page.waitForResponse(r => r.url().endsWith("/tickets") && r.request().method() === "POST")
    await action()
    const result = await posted
    assert.ok(result.ok(), await result.text())
    await modal.waitFor({ state: "hidden" })
    return result.json()
  }

  await create.click()
  assert.ok(await description.evaluate(el => el === document.activeElement))
  assert.ok(await title.isVisible())
  await title.fill("  ")
  await description.fill("　\n")
  assert.ok(await save.isDisabled())
  assert.ok(await description.evaluate(el => !el.validity.valid))
  const request = "修复手机横屏时目录遮住正文的问题"
  await description.fill(request)
  await description.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true })
  assert.ok(await save.isEnabled())
  const first = await submit(() => description.press("Control+Enter"))
  assert.equal(first.title, request)
  assert.equal(first.description, request)
  assert.equal(first.acceptance, "")

  await create.click()
  await description.fill("支持调节字号\n重启后记住用户选择")
  await title.fill("阅读偏好")
  const second = await submit(() => title.press("Meta+Enter"))
  assert.equal(second.title, "阅读偏好")
  assert.equal(second.description, "支持调节字号\n重启后记住用户选择")

  await page.setViewportSize({ width: 360, height: 740 })
  await create.click()
  assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await description.fill("添加深色主题")
  const third = await submit(() => save.click())
  assert.equal(third.title, "添加深色主题")
  const board = await (await page.request.get(url + "/api/board?project=" + project.id)).json()
  assert.equal(board.tickets.length, 3)
  assert.ok(board.ticketActions[third.id].needsTriage)
})
