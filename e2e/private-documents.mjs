import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("private documents can be written with no project and never enter a shared list", { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-private-"))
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
  const open=page=>page.goto(url+"/?view=documents")
  const modal=owner.locator("#modal")
  const field=name=>modal.locator("[name="+name+"]")
  const click=async name=>owner.getByRole("button",{name,exact:true}).click()
  const submit=async()=>modal.locator("[type=submit]").click()
  await open(owner)
  await owner.locator("#kb-private-create").click()
  assert.equal(await field("destination").count(),0)
  await field("title").fill("我的构思")
  await field("content").fill("只有本人能看到的初稿")
  await submit()
  const preview=owner.locator(".kb-preview")
  await preview.getByText("只有本人能看到的初稿").waitFor()
  const privateUrl=owner.url()
  assert.equal(new URL(privateUrl).searchParams.has("project"),false)
  assert.equal(new URL(privateUrl).searchParams.get("private"),"1")
  assert.equal(await owner.locator(".kb-discussion").count(),0)
  await owner.reload()
  await owner.locator("#edit-note").click()
  await field("content").fill("修订后的版本")
  await submit()
  await preview.getByText("修订后的版本").waitFor()
  await owner.locator("#knowledge-history").click()
  await modal.locator(".kb-version").last().click()
  await modal.getByText("只有本人能看到的初稿").waitFor()
  await submit()
  await preview.getByText("只有本人能看到的初稿").waitFor()
  await reader.goto(privateUrl)
  await reader.getByText("找不到私人文档").waitFor()
  assert.equal(await reader.getByText(/我的构思/).count(),0)
  await click("工作区")
  await owner.locator(".kb-intro").waitFor()
  await click("仅自己")
  await click("新建私人文件夹")
  await field("title").fill("备忘录")
  await submit()
  await owner.locator(".kb-directory").getByText("此文件夹为空").waitFor()
  await click("新建文档")
  assert.ok(await field("folderId").inputValue())
  await owner.keyboard.press("Escape")
  await click("返回目录")
  await owner.locator(".kb-entry").filter({hasText:"我的构思"}).click()
  await preview.getByText("只有本人能看到的初稿").waitFor()
  await owner.locator("#publish-note").click()
  await modal.getByText("确认发布副本").click()
  await owner.locator(".kb-discussion").waitFor()
  const sharedUrl=owner.url()
  assert.equal(new URL(sharedUrl).searchParams.has("private"),false)
  assert.notEqual(sharedUrl,privateUrl)
  await reader.goto(sharedUrl)
  await reader.locator(".kb-preview").getByText("只有本人能看到的初稿").waitFor()
  await reader.locator("#knowledge-history").click()
  await reader.locator("#modal .kb-version").first().waitFor()
  assert.equal(await reader.locator("#modal .kb-version").count(),1)
  assert.deepEqual(errors,[])
})
