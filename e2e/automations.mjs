import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("schedule, pause, rotate webhook and inspect exactly one linked ticket after retry", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-automation-"))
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
  const page = await browser.newPage({ viewport: { width: 1370, height: 910 } })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const post = async (path, data) => {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "项目管理员", password: crypto.randomUUID() })
  const project = await post("projects", { name: "桌面应用" })
  const base = "projects/" + project.id + "/"
  const { code } = await post(base + "pair", {})
  const { deviceId } = await post("client/register", { code, name: "研发机", workspace: "工作区", harness: "Bamboo" })
  const bot = await post(base + "bots", { name: "交付助手", deviceId, instructions: "核对工单和交付物" })
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  const modal = page.locator("#modal")
  const view = page.locator("#automations")
  const button = (scope, name) => scope.getByRole("button", { name, exact: true })
  const field = name => modal.locator("[name=" + name + "]")
  const link = url + "/?project=" + project.id + "&view=automations"
  await page.goto(link)

  async function create(kind, name) {
    await button(view, "新建规则").click()
    await field("name").fill(name)
    await field("kind").selectOption(kind)
    if (kind === "schedule") await field("interval").selectOption("weekly")
    else assert.ok(await field("nextAt").isHidden())
    await field("title").fill("检查本次交付")
    await field("acceptance").fill("附上结果与风险说明")
    await field("automationTarget").selectOption("bot:" + bot.id)
    await modal.getByText("交付助手 · v1").waitFor()
    await button(modal, "创建并开启").click()
    await view.getByText(name, { exact: true }).waitFor()
  }
  await create("schedule", "每周发布复盘")
  const toggle = view.getByRole("switch", { name: /每周发布复盘/ })
  await toggle.click()
  await view.locator('[data-status="paused"]').waitFor()
  await toggle.click()
  await view.locator('[data-status="waiting"]').waitFor()
  const [schedule] = (await board()).automations
  assert.equal(schedule.interval, "weekly")
  assert.equal(schedule.status, "waiting")
  assert.ok(schedule.nextAt)

  await create("webhook", "收到构建通知")
  const token = modal.getByLabel("Bearer 密钥", { exact: true })
  const first = await token.inputValue()
  const address = await modal.getByLabel("POST 地址", { exact: true }).inputValue()
  await button(modal, "完成").click()
  await view.getByText("收到构建通知", { exact: true }).click()
  await button(modal, "重新生成密钥").click()
  await button(modal, "确认重新生成密钥").click()
  const next = await token.inputValue()
  assert.notEqual(first, next)
  await button(modal, "完成").click()
  const notify = key => page.request.post(address, {
    headers: { authorization: "Bearer " + key }, data: { eventId: "build-19" },
  })
  assert.equal((await notify(first)).status(), 401)
  assert.equal((await notify(next)).status(), 200)
  assert.ok((await (await notify(next)).json()).duplicate)
  await page.reload()
  const result = await board()
  assert.equal(result.tickets.length, 1)
  assert.equal(result.assignments.length, 1)
  assert.ok(!JSON.stringify(result).includes(next))
  await button(view, "运行记录").click()
  await view.getByText("事件 build-19").waitFor()
  assert.equal(await view.getByText("事件 build-19").count(), 1)
  await view.getByText("检查本次交付", { exact: true }).click()
  await page.locator("#ticket-detail").waitFor()
  await page.goto(link)
  await view.getByText("每周发布复盘", { exact: true }).click()
  await button(modal, "编辑规则").click()
  await field("interval").selectOption("cron")
  await field("timezone").fill("Asia/Shanghai")
  await field("cron").fill("0 9 * * 1-5")
  await button(modal,"保存修改").click()
  await modal.waitFor({state:"hidden"})
  await view.getByText("每周发布复盘", { exact: true }).click()
  await modal.getByText(/接下来三次/).waitFor()
  await button(modal,"立即运行").click()
  await button(modal,"确认运行").click()
  await modal.waitFor({state:"hidden"})
  assert.equal((await board()).tickets.length,2)
  await view.getByText("每周发布复盘", { exact: true }).click()
  await button(modal, "删除规则").click()
  await button(modal, "确认删除规则").click()
  await view.getByText("每周发布复盘", { exact: true }).waitFor({ state: "detached" })
  await page.goto(link.replace("automations","connections"))
  await button(page,"添加GitHub").click()
  await field("name").fill("源仓库")
  await field("repo").fill("demo/repo")
  await field("alias").fill("source")
  await button(modal,"生成连接").click()
  assert.match(await modal.getByLabel("POST 地址", {exact:true}).inputValue(),/\/api\/links\//)
  await button(modal,"完成").click()
  await button(page,"停用").click()
  await button(modal,"确认停用").click()
  await modal.waitFor({state:"hidden"})
  assert.equal((await board()).connections.length,0)
  await page.goto(link.replace("automations","usage"))
  await page.getByText("交付助手",{exact:true}).first().waitFor()
  await page.locator("select[name=by]").selectOption("deviceId")
  await page.getByText("研发机",{exact:true}).first().waitFor()
  assert.deepEqual(errors, [])
})
