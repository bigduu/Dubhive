import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("batch creation, local links, recovery and context switches stay scoped to their parent", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-ticket-children-"))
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
  const existing = await command(docs, "tickets", {title:"更新发行说明"})
  await post("workspace/tickets", {title:"开放反馈",operationId:crypto.randomUUID()})
  const byName = name => page.getByRole("button", {name, exact:true})
  const modal = page.locator("#modal")
  const lines = modal.getByRole("textbox",{name:"子工单标题"})
  const summary = modal.locator(".child-editor > summary")
  const add = page.locator("#add-children")
  const links = page.locator(".ticket-family .related-ticket")
  await page.goto(url + "/?view=issues")
  await byName("在「产品文档」中新建工单").click()
  await modal.locator("[name=title]").fill("安装指南")
  await summary.click()
  await lines.fill("下载客户端\n\n验证签名")
  await modal.locator(".child-existing summary").click()
  await modal.locator(".child-existing").getByText(existing.title,{exact:false}).click()
  assert.doesNotMatch(await modal.locator(".child-editor").innerText(), /开放反馈/)
  await modal.locator("#save-ticket").click()
  await byName("查看工单").click()
  await links.filter({hasText:"下载客户端"}).waitFor()
  assert.equal(await links.count(),3)
  await add.click()
  await lines.fill("整理常见问题\n整理常见问题")
  await byName("添加 2 张子工单").click()
  await modal.getByText(/标题不能重复/).waitFor()
  await lines.fill("整理常见问题\n核对旧版本升级路径")
  await modal.getByText(/文字草稿已保存/).waitFor()
  await page.reload()
  await add.click()
  await byName("恢复文字草稿").click()
  await byName("添加 2 张子工单").waitFor()
  assert.equal(await lines.inputValue(),"整理常见问题\n核对旧版本升级路径")
  await byName("添加 2 张子工单").click()
  await links.filter({hasText:"整理常见问题"}).waitFor()
  assert.equal(await links.count(), 5)
  const toggle = page.locator(".child-toggle")
  await toggle.click()
  assert.ok(await links.first().isHidden())
  await toggle.click()
  await links.filter({hasText:"核对旧版本升级路径"}).click()
  await links.filter({hasText:"安装指南"}).waitFor()
  await page.goto(url + "/?view=issues")
  await byName("在「产品文档」中新建工单").click()
  await summary.click()
  await lines.fill("项目内草稿")
  await modal.getByRole("combobox",{name:"所属项目"}).click()
  await modal.getByRole("option",{name:"无项目",exact:true}).click()
  await modal.getByText("工作空间所有成员可见",{exact:true}).waitFor()
  await summary.click()
  assert.equal(await lines.inputValue(), "")
  await modal.locator(".child-existing summary").click()
  assert.match(await modal.locator(".child-editor").innerText(),/开放反馈/)
  assert.doesNotMatch(await modal.locator(".child-editor").innerText(),/安装指南/)
  assert.deepEqual(errors, [])
})
