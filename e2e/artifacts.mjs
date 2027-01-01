import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("upload, preview, share and download exact ticket file revisions", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-files-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME:home, PATH:process.env.PATH, DUBHIVE_HOME:home, DUBHIVE_PORT:"0" },
    stdio:["ignore","pipe","inherit"],
  })
  let browser
  t.after(async () => {
    await browser?.close()
    if (server.kill()) await once(server, "close")
    await rm(home, { recursive:true, force:true })
  })
  const [line] = await once(server.stdout, "data", { signal:AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport:{ width:1280, height:950 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const el = selector => page.locator(selector)
  const post = async (path, data) => {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name:"负责人", password:crypto.randomUUID() })
  const project = await post("projects", { name:"交付记录" })
  const base = "projects/" + project.id + "/tickets"
  const ticket = await post(base, { operationId:"create", title:"复核发布清单", acceptance:"提交初稿与定稿" })
  const delivery = await post(base + "/" + ticket.id + "/submit", { operationId:"submit", version:1, summary:"已完成人工复核" })
  const link = url + "/?project=" + project.id + "&view=ticket&ticket=" + ticket.id
  await page.goto(link)
  const capture = async name => {
    if (process.env.DUBHIVE_TEST_SHOTS) await page.screenshot({ path:join(process.env.DUBHIVE_TEST_SHOTS, name + ".png") })
  }
  const modal = el("#modal")
  const filename = "发布清单.md"
  const first = "<strong>应当显示为文本</strong>"
  const upload = async (body, revision) => {
    await el("#upload-artifact").click()
    assert.equal(await modal.locator("[name=assignmentId]").inputValue(), delivery.id)
    await modal.locator("input[type=file]").setInputFiles({ name:filename, mimeType:"text/markdown", buffer:Buffer.from(body) })
    await modal.locator("button[type=submit]").click()
    await modal.waitFor({ state:"hidden" })
    await el('[data-source=upload] .artifact-open').getByText(filename).waitFor()
    if (revision > 1) await el(".artifact-versions").filter({hasText:"v" + revision}).waitFor()
  }
  await upload(first,1)
  await upload("发布清单定稿",2)
  await capture("ticket-files")
  await el('[data-source=upload] .artifact-open').click()
  await el(".artifact-content").getByText("发布清单定稿").waitFor()
  await modal.locator("[name=revision]").selectOption({ index:1 })
  await el(".artifact-content").getByText(first).waitFor()
  assert.equal(await el(".artifact-content strong").count(),0)
  const key = await modal.locator("[name=revision]").inputValue()
  await capture("file-revision")
  await page.keyboard.press("Escape")
  await page.goto(link + "&artifact=" + key)
  await el(".artifact-content").getByText(first).waitFor()
  const [download] = await Promise.all([page.waitForEvent("download"), modal.locator("a[download]").click()])
  assert.equal(download.suggestedFilename(), filename)
  assert.equal(await readFile(await download.path(),"utf8"), first)
  await page.keyboard.press("Escape")
  await el('[data-source=delivery] .artifact-open').click()
  await el(".artifact-content").getByText("已完成人工复核").waitFor()
  await page.keyboard.press("Escape")
  const image = await post(base + "/" + ticket.id + "/artifacts", {
    operationId:"screenshot", name:"示例.png",
    base64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  })
  await page.goto(link + "&artifact=" + image.id)
  const img = modal.locator("img")
  await img.waitFor()
  assert.equal(await img.evaluate(async node => { await node.decode(); return node.naturalWidth }), 1)
  assert.deepEqual(errors, [])
})
