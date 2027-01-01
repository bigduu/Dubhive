import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("shared board links, independent copies and fallback after loss of access", { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-view-sharing-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { PATH: process.env.PATH, HOME: home, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    if (browser) {
      await Promise.all(browser.contexts().map(context => context.close()))
      await browser.close()
    }
    if (server.kill()) await once(server, "close")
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
  const other = await post(reader, "projects", { name: "规划" })
  const grant = role => post(owner, "projects/" + project.id + "/grants", { role, subjectType: "user", subjectId: user.id })
  const ticket = (page, p, title) => post(page, "projects/" + p.id + "/tickets", { title, operationId: crypto.randomUUID() })
  await ticket(owner, project, "复核交付物")
  await ticket(reader, other, "整理需求")

  const board = p => url + "/?project=" + p.id + "&view=board"
  const params = page => new URL(page.url()).searchParams
  const button = (root, name) => root.getByRole("button", { name, exact: true })
  const row = (page, name) => page.locator(".saved-row").filter({ has: page.getByText(name, { exact: true }) })
  const active = (page, name) => page.locator(".active-view").getByText(name, { exact: true })
  const center = async page => {
    await page.locator("#rail [data-view=views]").click()
    await page.locator(".view-library").waitFor()
  }
  const menu = async (page, action) => {
    await page.locator("#display").click()
    await button(page.locator(".view-actions"), action).click()
  }
  const submit = async page => {
    await page.locator("#modal [type=submit]").click()
    await page.locator("#modal").waitFor({ state: "hidden" })
  }
  const save = async (page, name, visibility) => {
    await page.locator("#modal [name=name]").fill(name)
    const select = page.locator("#modal [name=visibility]")
    if (visibility) await select.selectOption(visibility)
    else assert.equal(await select.count(), 0)
    await submit(page)
  }
  const shared = "交付核对", copy = "个人副本", renamed = "发布核对"
  await owner.goto(board(project) + "&layout=list")
  await owner.locator(".ticket-list").getByText("复核交付物").waitFor()
  await menu(owner, "保存为新视图")
  await save(owner, shared, "shared")
  await active(owner, shared).waitFor()
  const link = owner.url()
  const id = params(owner).get("saved")
  assert.ok(id)
  assert.equal(params(owner).has("layout"), false)
  await owner.reload()
  await active(owner, shared).waitFor()
  await owner.locator(".ticket-list").waitFor()
  await owner.goto(url + "/?view=issues")
  await menu(owner, "保存为新视图")
  assert.equal(await owner.locator("#modal [name=visibility]").inputValue(),"private")
  await save(owner, "空间私有", "private")
  await active(owner, "空间私有").waitFor()

  await reader.goto(board(other))
  await center(reader)
  assert.equal(await reader.locator("#rail [data-saved]").count(), 0)
  assert.equal(await row(reader, shared).count(), 0)
  await grant("viewer")
  const original = row(reader, shared)
  await original.waitFor()
  await original.getByText(project.name, { exact: true }).waitFor()
  assert.equal(await row(reader, "空间私有").count(), 0)
  for (const action of ["编辑视图", "删除视图"]) assert.equal(await button(original, action).count(), 0)
  await button(original, "复制视图").click()
  await save(reader, copy)
  await row(reader, copy).getByText("仅自己").waitFor()
  await button(row(reader, copy), "编辑视图").waitFor()
  await original.locator(".saved-title").click()
  await active(reader, shared).waitFor()
  assert.equal(params(reader).get("project"), project.id)
  assert.equal(params(reader).get("saved"), id)
  await reader.reload()
  await reader.locator(".ticket-list").getByText("复核交付物").waitFor()
  assert.equal(await reader.locator("#page").getByText("整理需求").count(), 0)
  await reader.goto(board(other) + "&saved=" + id)
  await reader.locator(".lanes").getByText("整理需求").waitFor()
  assert.equal(params(reader).has("saved"), false)
  await reader.goto(link)
  await active(reader, shared).waitFor()

  await center(owner)
  assert.equal(await row(owner, copy).count(), 0)
  await button(row(owner, shared), "编辑视图").click()
  await save(owner, renamed, "shared")
  await active(reader, renamed).waitFor()
  await owner.goto(link)
  await active(owner, renamed).waitFor()
  await menu(owner, "保存更改")
  await save(owner, renamed, "private")
  await reader.locator(".lanes").getByText("复核交付物").waitFor()
  assert.equal(params(reader).has("saved"), false)
  await center(reader)
  assert.equal(await row(reader, renamed).count(), 0)
  await row(reader, copy).locator(".saved-title").click()
  await active(reader, copy).waitFor()
  await reader.locator(".ticket-list").waitFor()
  const copyLink = reader.url()
  assert.notEqual(params(reader).get("saved"), id)
  await owner.goto(copyLink)
  await owner.locator(".lanes").getByText("复核交付物").waitFor()
  assert.equal(params(owner).has("saved"), false)
  await grant(null)
  await reader.locator("#page[data-view=projects]").getByText(other.name, { exact: true }).first().waitFor()
  assert.equal(params(reader).has("project"), false)
  assert.equal(params(reader).has("saved"), false)
  await reader.goto(copyLink)
  await reader.locator("#page[data-view=projects]").waitFor()
  assert.equal(await reader.locator("#rail [data-saved]").count(), 0)
  assert.equal(await reader.getByText("复核交付物").count(), 0)

  await center(owner)
  await button(row(owner, renamed), "删除视图").click()
  await submit(owner)
  await row(owner, renamed).waitFor({ state: "detached" })
  await owner.goto(link)
  await owner.locator(".lanes").getByText("复核交付物").waitFor()
  assert.equal(params(owner).has("saved"), false)
  const paired = await post(owner,"projects",{ name:"研发" })
  await ticket(owner,paired,"校对提交")
  await grant("viewer")
  await post(owner, "projects/"+paired.id+"/grants",{role:"viewer",subjectType:"user",subjectId:user.id})
  await owner.goto(url+"/?view=issues&layout=list")
  await menu(owner, "保存为新视图")
  await owner.locator("#modal [name=name]").fill("联合复核")
  await owner.locator("#modal [name=visibility]").selectOption("shared")
  for (const p of [project,paired]) await owner.locator('#modal [name=sharedProjects][value="'+p.id+'"]').check()
  await submit(owner)
  await active(owner,"联合复核").waitFor()
  await reader.goto(owner.url())
  await active(reader,"联合复核").waitFor()
  await reader.locator("#page").getByText("校对提交",{exact:true}).first().waitFor()
  assert.equal(await reader.locator("#page").getByText("整理需求",{exact:true}).count(),0)
  assert.deepEqual(errors, [])
})
