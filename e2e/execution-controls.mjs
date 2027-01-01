import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("project intake and exception inbox protect a running round until confirmed resolution", { timeout: 65000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-controls-"))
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
  const page = await browser.newPage({ viewport: { width: 1320, height: 860 } })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.setDefaultTimeout(6500)
  const post = async (path, data, token) => {
    const result = await page.request.post(url + "/api/" + path, { data,
      headers: token ? { authorization: "Bearer " + token } : {} })
    assert.equal(result.status(), 200, await result.text())
    return result.json()
  }
  const owner = await post("setup", { name: "项目主管", password: crypto.randomUUID() })
  const p = await post("projects", { name: "交付计划" })
  const command = (path, data) => post("projects/" + p.id + "/" + path, { operationId: crypto.randomUUID(), ...data })
  const { code } = await command("pair")
  const { deviceId, token } = await post("client/register", { code, name: "工作区", workspace: "DubHive", harness: "ACP" })
  const bot = await command("bots", { name: "开发", deviceId, instructions: "核对工作区" })
  const ticket = await command("tickets", { title: "核对交付记录", assigneeId: owner.id, acceptance: "交付记录齐全" })
  const task = await command("tickets/" + ticket.id + "/dispatch", { version: 1, botId: bot.id, botRevision: bot.revision })
  const board = async () => (await page.request.get(url + "/api/board")).json()
  const confirm = async (button, reason, resolved = false) => {
    await page.locator(button).click()
    await page.locator("#modal textarea[name=reason]").fill(reason)
    if (resolved) {
      await page.locator("#modal [type=submit]").click()
      assert.equal((await board()).tickets[0].status, "running")
      await page.locator("#modal [name=confirmed]").check()
    }
    await page.locator("#modal [type=submit]").click()
    await page.locator("dialog[open]").waitFor({ state: "hidden" })
  }
  await page.goto(url + "/?project=" + p.id + "&view=board")
  await confirm("#intake-control", "核对分支")
  assert.equal((await post("client/poll", {}, token)).job, null)
  await page.locator("#intake-control.intake-paused").waitFor()
  await confirm("#intake-control", "完成维护")
  const job = (await post("client/poll", {}, token)).job
  assert.equal(job.id, task.id)
  const claim = { id: job.id, generation: job.generation, claimId: "run" }
  await post("client/start", claim, token)
  await page.locator('#rail [data-view=mine]').click()
  await page.locator(".index-row").click()
  await confirm("#run-interrupt", "暂停发布")
  assert.equal((await post("client/poll", {}, token)).job.stopRequested, true)
  await page.locator('#rail [data-view=checks]').click()
  await page.locator(".index-row").filter({ hasText: "等待停止" }).click()
  await confirm("#run-resolve", "设备已退出，无文件改动", true)
  await page.getByText("设备已退出，无文件改动", { exact: true }).first().waitFor()
  assert.equal((await board()).tickets[0].status, "backlog")
  await page.locator('#rail [data-view=checks]').click()
  await page.getByText("没有待核对的执行").waitFor()
  assert.deepEqual(errors, [])
})
