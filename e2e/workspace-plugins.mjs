import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("workspace plugin install, consent and configuration remain independent of project ownership", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-plugin-ui-"))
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const modal = page.locator("#modal")
  async function post(path, data) {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name:"Owner", password:crypto.randomUUID() })
  await page.goto(url + "/?view=agents")
  await page.locator("#rail").getByText("插件管理").click()
  const rows = page.locator("#page [data-plugin]")
  await rows.first().waitFor()
  assert.equal(await rows.count(),6)
  const open = () => page.getByRole("button",{name:"安装插件",exact:true}).click()
  const save = () => modal.locator('[type="submit"]').click()
  await open()
  const entry = { apiVersion:1, id:"x-opencode", name:"OpenCode", version:"1.0.0", description:"处理项目工单" }
  const form = modal.locator("[name=manifest]")
  await form.fill('{"id"')
  await save()
  await modal.getByText(/检查插件清单/).waitFor()
  await form.fill(JSON.stringify({...entry,command:"disallowed"}))
  await save()
  await modal.getByText(/只接受公开/).waitFor()
  await modal.locator('[type="file"]').setInputFiles({
    name:"plugin.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(entry)),
  })
  await page.waitForFunction(() => document.querySelector("[name=manifest]")?.value.includes("处理项目工单"))
  await save()
  const plugin = page.locator('[data-plugin="x-opencode"]')
  await plugin.getByText("已停用").waitFor()
  await modal.getByRole("heading",{name:"OpenCode"}).waitFor()
  await modal.getByText("在执行设备上接入").click()
  assert.deepEqual(JSON.parse(await modal.locator("pre").innerText()).harness.manifest,entry)
  assert.equal(await modal.locator("[name=enabled]").isChecked(),false)
  await modal.locator("[name=allowMcp]").check()
  await modal.locator("[name=allowModel]").uncheck()
  await modal.locator("[name=allowNativeProjects]").check()
  await modal.locator("[name=enabled]").check()
  await save()
  await plugin.getByText("已启用").waitFor()
  await page.reload()
  await plugin.getByText("MCP · 原生项目").waitFor()
  await page.getByRole("searchbox",{name:"搜索插件"}).fill("x-open")
  assert.equal(await rows.count(),1)
  await plugin.getByRole("button",{name:"停用",exact:true}).click()
  await modal.getByText("确认停用").click()
  await plugin.getByText("已停用").waitFor()
  await open()
  await form.fill(JSON.stringify({...entry,id:"x-reader",name:"Reader"}))
  await save()
  await modal.getByRole("heading",{name:"Reader"}).waitFor()
  await page.keyboard.press("Escape")
  const bamboo = page.locator('[data-plugin="bamboo"]')
  await bamboo.getByRole("button",{name:"配置 Bamboo"}).click()
  await modal.locator("[name=allowModel]").uncheck()
  await save()
  await bamboo.getByText("MCP · 原生项目").waitFor()

  const project = await post("projects",{name:"研发"})
  const login = {name:"项目管理员",password:crypto.randomUUID()}
  const member = await post("users",login)
  await post("projects/"+project.id+"/grants",{subjectType:"user",subjectId:member.id,role:"owner"})
  const user = await browser.newPage()
  const response = await user.request.post(url+"/api/login",{data:login})
  assert.ok(response.ok())
  await user.goto(url+"/?view=plugins&project="+project.id)
  await user.locator('#page[data-view=projects]').waitFor()
  await user.goto(url+"/?view=agents")
  await user.locator('#page[data-view=agents]').waitFor()
  assert.equal(await user.locator("#rail").getByText("插件管理").count(),0)
  assert.equal((await user.request.post(url+"/api/plugins",{data:{action:"install",manifest:entry}})).status(),403)
  assert.deepEqual(errors,[])
})
