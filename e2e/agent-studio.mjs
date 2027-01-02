import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"
import { enableOfficial } from "./helpers/official.mjs"

test("choose an execution environment, recover a personal draft, create, duplicate and edit an agent", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-studio-"))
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
  const page = await browser.newPage({ viewport: { width: 1360, height: 865 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const post = async (path, data, token) => {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "赵然", password: crypto.randomUUID() })
  await enableOfficial(post,"codex","claude")
  const project = await post("projects", { name: "发布工作组" })
  const other = await post("projects", { name: "用户调研" })
  const base = "projects/" + project.id + "/"
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  const open = p => page.goto(url + "/?project=" + p.id + "&view=bots")
  const modal = page.locator("#modal")
  const field = name => modal.locator("[name=" + name + "]")
  const start = () => page.locator("#new-bot").click()
  const save = () => modal.locator("button[type=submit]").click()
  const fits = async () => assert.ok(await modal.evaluate(el =>
    [el, el.querySelector(".dialog-body")].every(node => node.scrollWidth <= node.clientWidth + 1)))
  await open(project)
  await start()
  await modal.locator("#agent-draft").click()
  await modal.locator("#agent-template").selectOption("review")
  await modal.locator("#apply-agent-template").click()
  assert.ok((await field("instructions").inputValue()).length > 40)
  await field("name").fill("发行审校")
  await page.keyboard.press("Escape")
  await open(other)
  await start()
  await modal.locator("#agent-draft").waitFor()
  assert.equal(await modal.locator("#restore-agent-draft").count(), 0)
  await modal.locator("#agent-draft").click()
  await field("name").fill("访谈记录")
  await field("instructions").fill("按访谈对象整理反馈")
  await save()
  await modal.locator("#agent-complete").waitFor()
  assert.equal(await modal.locator("#agent-first-ticket").count(), 0)
  await modal.locator("#agent-next-profile").click()
  await page.locator("#agent-detail").waitFor()
  const profile = new URL(page.url()).searchParams
  assert.equal(profile.get("project"), other.id)
  const directory = await (await page.request.get(url+"/api/board?library=1")).json()
  const entry = directory.library.items.find(item=>item.id===profile.get("agent"))
  assert.equal(entry.projectId,null)
  assert.deepEqual(entry.grants.map(g=>g.projectId),[other.id])

  const harnesses = [
    { id: "bamboo", name: "Bamboo", status: "ready", supportsMcp: false },
    { id: "codex", name: "Codex", status: "ready", version: "1.0", supportsMcp: true },
    { id: "claude", name: "Claude Code", status: "login_required", supportsMcp: false },
  ]
  const registered = await post("client/register", {
    code: (await post(base + "pair", {})).code, name: "构建节点", machine: "Studio", workspace: "桌面应用",
    harness: "Bamboo", defaultHarnessId: "bamboo", harnesses,
    skills: [{ id: "style", name: "写作规范", version: "1.2" }],
    mcp: [{ id: "docs", name: "文档", tools: ["read", "find"] }],
  })
  await post("client/poll", { defaultHarnessId: "bamboo", harnesses }, registered.token)
  await open(project)
  await start()
  await modal.locator("#restore-agent-draft").click()
  assert.equal(await field("name").inputValue(), "发行审校")
  await modal.locator("#agent-change-runtime").click()
  assert.ok(await modal.locator('[data-runtime="claude"] input').isDisabled())
  await modal.locator("#runtime-search").fill("codex")
  assert.ok(await modal.locator('[data-runtime="bamboo"]').isHidden())
  await modal.locator('[data-runtime="codex"]').click()
  await modal.locator("#agent-continue").click()
  assert.equal(await field("harnessId").inputValue(), "codex")
  assert.equal(await field("name").inputValue(), "发行审校")
  await field("description").fill("复核对外发布的文本")
  await field("skill").check()
  await field("mcp").check()
  await fits()
  await save()
  await modal.locator("#agent-complete").waitFor()
  const [bot] = (await board()).bots
  assert.equal(bot.description, "复核对外发布的文本")
  assert.equal(bot.harnessId, "codex")
  assert.deepEqual(bot.skills, [{ id: "style", version: "1.2" }])
  assert.deepEqual(bot.mcp, [{ id: "docs", tools: ["find", "read"] }])
  await modal.locator("#agent-first-ticket").click()
  assert.equal(await field("assigneeId").inputValue(), "bot:" + bot.id)
  assert.equal(await modal.locator("#confirm-create-dispatch").isChecked(), false)
  assert.ok(await modal.locator("#save-ticket").isDisabled())
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 360, height: 760 })
  const original = page.locator('[data-agent-id="' + bot.id + '"]')
  await original.locator('[aria-label="复制智能体"]').click()
  assert.equal(await field("instructions").inputValue(), bot.instructions)
  assert.ok(await field("skill").isChecked())
  assert.equal(await field("mcp").isChecked(), false)
  await fits()
  await save()
  await modal.locator("#agent-complete").waitFor()
  await fits()
  await modal.locator("#agent-back-list").click()
  const copy = (await board()).bots.find(item => item.id !== bot.id)
  assert.deepEqual(copy.mcp, [])
  await original.locator('[aria-label="编辑智能体"]').click()
  await field("instructions").fill("核对所有对外稿件")
  await save()
  await modal.waitFor({ state: "hidden" })
  const updated = await board()
  assert.equal(updated.bots.find(item => item.id === bot.id).revision, 2)
  assert.equal(updated.bots.find(item => item.id === copy.id).instructions, bot.instructions)
  assert.equal(updated.assignments.length, 0)
  assert.equal(updated.tickets.length, 0)
  await original.locator('[aria-label="编辑智能体"]').click()
  await field("instructions").fill("保留本地修改")
  await post(base + "bots", { ...updated.bots.find(item => item.id === bot.id), instructions: "其他成员的版本" })
  await modal.locator("#save-agent:disabled").waitFor()
  assert.equal(await field("instructions").inputValue(), "保留本地修改")
  await page.keyboard.press("Escape")
  await post("client/register", {
    code: (await post(base + "pair", {})).code, name: "测试节点", workspace: "回归", harness: "ACP",
    git: { repository: "reader", base: "d".repeat(40), check: "集成测试" },
  })
  await page.reload()
  await start()
  await modal.locator('[data-runtime="legacy"]').click()
  await fits()
  await modal.locator("#agent-continue").click()
  await field("name").fill("自动测试")
  await field("instructions").fill("汇总回归结果")
  await save()
  await modal.locator("#agent-next-workflow").waitFor()
  assert.equal(await modal.locator("#agent-first-ticket").count(), 0)
  await modal.locator("#agent-next-workflow").click()
  await modal.locator('[data-template="git-delivery"]').waitFor()
  assert.equal((await board()).assignments.length, 0)
  assert.deepEqual(errors, [])
})
