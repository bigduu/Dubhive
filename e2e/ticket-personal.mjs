import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("private draft recovery and personal detail panels respect the current scope across reloads", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-preferences-"))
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
  page.setDefaultTimeout(12000)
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
  const errors = []
  page.on("pageerror",e => errors.push(e.message))
  const project = await post("projects",{ name:"客户端" })
  const local = await post("projects/"+project.id+"/tickets",{title:"调整安装步骤",operationId:crypto.randomUUID()})
  const shared = await post("workspace/tickets",{title:"准备发布说明",operationId:crypto.randomUUID()})
  const open = async ticket => {
    await page.goto(url + "/?view=ticket&ticket=" + ticket.id)
    await el("#customize-sidebar").waitFor()
  }
  const modal = el("#modal")
  const restore = modal.getByRole("button",{name:"恢复文字草稿"})
  const write = modal.locator("[name=description]")
  await page.goto(url + "/?view=issues")
  await el("#compose").click()
  await write.fill("核对 macOS 与 Windows 安装路径")
  await modal.getByText(/文字草稿已保存/).waitFor()
  await page.reload()
  await page.getByRole("button",{name:"在「客户端」中新建工单"}).click()
  await modal.getByText("仅项目成员可见").waitFor()
  assert.equal(await write.inputValue(),"")
  await write.fill("仅供客户端项目使用")
  await page.reload()
  await el("#compose").click()
  await restore.click()
  await page.waitForFunction(() => document.querySelector("#modal [name=description]")?.value.startsWith("核对 macOS"))
  await el("#save-ticket").click()
  await modal.waitFor({state:"hidden"})
  await page.reload()
  await el("#compose").click()
  await modal.getByText("工作空间所有成员可见").waitFor()
  assert.equal(await write.inputValue(),"")
  await page.keyboard.press("Escape")
  await page.getByRole("button",{name:"在「客户端」中新建工单"}).click()
  await restore.click()
  await page.waitForFunction(() => document.querySelector("#modal [name=description]")?.value === "仅供客户端项目使用")
  await page.keyboard.press("Escape")

  await open(local)
  const sidebar = el(".issue-side")
  const controls = el("#customize-sidebar")
  const layout = () => sidebar.locator("[data-section]").evaluateAll(rows=>rows.map(r=>r.dataset.section))
  await controls.click()
  assert.ok(await sidebar.getByRole("switch",{name:"属性"}).isDisabled())
  await sidebar.getByRole("switch",{name:"智能体与工作流"}).click()
  const row = k=>sidebar.locator('[data-key="'+k+'"]')
  await row("metadata").dragTo(row("properties"))
  const saveLayout = async () => {
    const result = page.waitForResponse(r => r.url().endsWith("/account/preferences"))
    await el("#save-sidebar").click()
    assert.equal((await result).status(),200)
  }
  await saveLayout()
  await sidebar.locator('[data-section="metadata"]:first-child').waitFor()
  await open(shared)
  const sections = await layout()
  assert.equal(sections[0],"metadata")
  assert.ok(!sections.includes("workflow"))
  await controls.click()
  await sidebar.getByRole("button",{name:"恢复默认"}).click()
  await saveLayout()
  await sidebar.locator('[data-section="properties"]:first-child').waitFor()
  await page.reload()
  await controls.waitFor()
  assert.ok((await layout()).includes("workflow"))
  assert.deepEqual(errors,[])
})
