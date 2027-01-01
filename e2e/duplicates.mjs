import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("mark and restore a duplicate across scopes without exposing the original", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-duplicate-"))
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
  const reader = {name:"林青", password:crypto.randomUUID()}
  await post("users", reader)
  const original = await command(docs,"tickets",{title:"修复桌面客户端更新失败"})
  const duplicate = await post("workspace/tickets",{title:"桌面客户端更新失败",operationId:crypto.randomUUID()})
  const other = await command(docs,"tickets",{title:"校对发布计划"})
  const byName = name => page.getByRole("button",{name,exact:true})
  const modal = page.locator("#modal")
  const open = t => url + "/?view=ticket&ticket=" + t.id
  const banner = page.locator(".duplicate-banner")
  const mark = async () => {
    const search = modal.getByRole("searchbox",{name:"搜索原工单"})
    await search.fill("找不到的内容")
    await modal.getByText("没有匹配的工单").waitFor()
    await search.fill("D-001")
    await modal.locator(".duplicate-option").click()
    await byName("确认标记").click()
    await banner.waitFor()
    assert.match(await banner.innerText(),/修复桌面客户端更新失败/)
    assert.equal(await page.locator("#edit-ticket,#dispatch-agent,#change-columnId").count(),0)
  }
  await page.goto(open(duplicate))
  await page.locator("#ticket-more").click()
  await byName("标记为重复").click()
  assert.equal(await modal.locator(".duplicate-option").count(),2)
  assert.ok(await byName("确认标记").isDisabled())
  await mark()
  await page.reload()
  await banner.locator("button.related-ticket").click()
  const backlink = page.locator(".duplicate-links button")
  await backlink.waitFor()
  assert.equal(new URL(page.url()).searchParams.get("ticket"),original.id)
  await backlink.click()
  await banner.waitFor()
  const peer = await browser.newPage()
  assert.ok((await peer.request.post(url + "/api/login",{data:reader})).ok())
  await peer.goto(open(duplicate))
  await peer.locator(".duplicate-banner").filter({hasText:/原工单不可见/}).waitFor({timeout:3000})
  assert.doesNotMatch(await peer.locator("body").innerText(), /修复桌面客户端|产品文档|D-001/)
  await byName("不是重复").click()
  await page.locator("#edit-ticket").waitFor()
  await page.goto(open(other))
  await page.locator("#change-columnId").click()
  await page.getByRole("option",{name:"标记为重复…"}).click()
  await mark()
  await page.goto(url + "/?view=board&project="+docs.id)
  const card = page.locator('[data-lane=duplicate] [data-ticket="'+other.id+'"]')
  await card.waitFor()
  assert.match(await card.innerText(), /→ D-001/)
  assert.deepEqual(errors,[])
})
