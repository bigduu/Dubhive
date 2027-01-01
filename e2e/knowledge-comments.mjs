import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("knowledge comments target older versions and show edit history to readers", { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-comments-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { PATH: process.env.PATH, HOME: home, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    if (server.kill()) await once(server, "close")
    await browser?.close()
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const owner = await browser.newPage(), reader = await browser.newPage()
  const errors = []
  for (const page of [owner, reader]) {
    page.setDefaultTimeout(8000)
    page.on("pageerror", error => errors.push(error.message))
  }
  async function post(page, path, data) {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  const password = crypto.randomUUID()
  await post(owner, "setup", { name: "项目负责人", password })
  const user = await post(owner, "users", { name: "查看者", password })
  await post(reader, "login", { name: user.name, password })
  const project = await post(owner, "projects", { name: "交付" })
  const grant = role => post(owner, "projects/" + project.id + "/grants", { role, subjectType: "user", subjectId: user.id })

  await grant("viewer")
  const path = "projects/" + project.id + "/knowledge"
  const first = await post(owner,path,{title:"发布规范",content:"第一版规范"})
  await post(owner,path,{...first,content:"第二版规范"})
  const link = url+"/?project="+project.id+"&view=knowledge&doc="+first.id
  await owner.goto(link)
  await owner.getByText("暂无评论",{exact:true}).waitFor()
  await owner.locator("#new-doc-comment").click()
  const modal = owner.locator("#modal")
  await modal.getByRole("combobox").click()
  await modal.getByRole("option",{name:"v1",exact:true}).click()
  await modal.locator("textarea").fill("请补充说明")
  await modal.locator("button[type=submit]").click()
  await owner.locator(".kb-comment").getByText("请补充说明").waitFor()
  await owner.getByRole("button",{name:"编辑评论"}).click()
  await modal.locator("textarea").fill("请补充验证截图")
  await modal.locator("button[type=submit]").click()
  await owner.locator(".kb-comment").getByText("请补充验证截图").waitFor()
  await reader.goto(link)
  await reader.locator(".kb-comment").getByText("请补充验证截图").waitFor()
  assert.equal(await reader.locator("#new-doc-comment").count(),0)
  assert.equal(await reader.getByRole("button",{name:"编辑评论"}).count(),0)
  await reader.locator(".kb-comment summary").click()
  await reader.locator(".kb-comment details").getByText("请补充说明").waitFor()
  await reader.locator(".kb-comment").getByRole("button",{name:"v1"}).click()
  await reader.locator("#modal .kb-text").getByText("第一版规范").waitFor()
  assert.deepEqual(errors,[])
})
