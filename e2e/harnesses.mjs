import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"
import { enableOfficial } from "./helpers/official.mjs"

test("pair one device, select a harness, rebind MCP safely and preserve dispatched steps", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-harness-ui-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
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
  const page = await browser.newPage({ viewport: { width: 360, height: 760 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const modal = page.locator("#modal")
  async function post(path, data, token) {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "Owner", password: crypto.randomUUID() })
  await enableOfficial(post,"codex","claude","kimi","qoder","zcode")
  const project = await post("projects", { name: "研发交付" })
  const base = "projects/" + project.id + "/"
  const route = url + "/?project=" + project.id
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  const save = () => modal.locator("button[type=submit]").click()
  await page.goto(route + "&view=devices")
  await page.locator("#pair-device").click()
  await save()
  const code = await modal.locator(".pair-code code").textContent()
  const harnesses = [
    { id: "bamboo", name: "Bamboo", status: "ready", supportsMcp: false, version: "1.0" },
    { id: "codex", name: "Codex", status: "ready", supportsMcp: true, version: "2.0" },
    { id: "claude", name: "Claude Code", status: "login_required", supportsMcp: false },
    { id: "kimi", name: "Kimi", status: "missing_adapter", supportsMcp: false },
    { id: "qoder", name: "Qoder CLI", status: "unavailable", supportsMcp: false },
    { id: "zcode", name: "ZCode", status: "missing", supportsMcp: false },
  ]
  const { token, deviceId } = await post("client/register", {
    code, name: "Mac Studio", workspace: "产品研发", harness: "Bamboo", supportsMcp: false,
    defaultHarnessId: "bamboo", harnesses, mcp: [{ id: "docs", name: "Docs", tools: ["read"] }],
  })
  const poll = refreshed => post("client/poll", { defaultHarnessId: "bamboo", harnesses, supportsRefresh: true, refreshed }, token)
  await poll()
  await modal.locator(".connect-state.online").waitFor()
  assert.equal(await modal.locator("[data-harness]").count(), harnesses.length)
  assert.equal(await page.locator(".device [data-harness]").count(), harnesses.length)
  assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth))
  await modal.locator("#paired-bot").click()
  const picker = modal.locator("[name=harnessId]")
  assert.equal(await picker.inputValue(), "bamboo")
  assert.equal(await picker.locator("option:disabled").count(), 4)
  await modal.locator("[name=name]").fill("交付助手")
  await modal.locator("[name=instructions]").fill("准备变更说明")
  const mcp = modal.locator("[name=mcp]")
  assert.equal(await mcp.count(), 0)
  await picker.selectOption("codex")
  await mcp.check()
  await picker.selectOption("bamboo")
  assert.equal(await mcp.count(), 0)
  await picker.selectOption("codex")
  assert.equal(await mcp.isChecked(), true)
  assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth))
  await save()
  const card = page.locator(".agent-card")
  await card.getByText("Codex", { exact: true }).waitFor()
  const [agent] = (await board()).bots
  assert.equal(agent.deviceId, deviceId)
  assert.equal(agent.harnessId, "codex")
  assert.deepEqual(agent.mcp.map(m => m.id), ["docs"])

  const ticket = await post(base + "tickets", { title: "变更说明", acceptance: "包含兼容性说明", operationId: crypto.randomUUID() })
  const flow = await post(base + "workflows", {
    operationId: crypto.randomUUID(), name: "准备交付", steps: [{ name: "撰写", instructions: "", botId: agent.id, botRevision: agent.revision }],
  })
  await page.goto(route + "&view=workflows")
  const saved = modal.locator("[data-workflow]").filter({ hasText: "准备交付" })
  await saved.locator("summary").click()
  assert.match(await saved.locator(".wf-preview li").innerText(), /Codex/)
  await saved.locator("[data-action=edit]").click()
  assert.match(await modal.locator(".wf-device").innerText(), /Codex/)
  await page.goto(route + "&ticket=" + ticket.id)
  const detail = page.locator("#ticket-detail")
  await detail.locator("[name=botId]").selectOption(agent.id)
  assert.match(await detail.locator(".preview").innerText(), /Codex/)
  await detail.locator("[name=workflowId]").selectOption(flow.id)
  assert.match(await detail.locator(".dispatch-plan").innerText(), /Codex/)
  await detail.locator("#dispatch").click()
  await detail.locator(".run-stage").filter({ hasText: "Codex" }).waitFor()
  const { job } = await poll()
  assert.equal(job.harnessId, "codex")
  const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
  await post("client/start", claim, token)
  const session = { ...claim, sessionId: crypto.randomUUID() }
  await post("client/report", { ...session, status: "running" }, token)
  await post("client/report", { ...session, status: "completed", summary: "已包含兼容性说明" }, token)
  await detail.locator("[name=note]").waitFor()

  await page.goto(route + "&view=bots")
  await card.locator('[aria-label="编辑智能体"]').click()
  assert.equal(await picker.inputValue(), "codex")
  assert.equal(await mcp.isChecked(), true)
  await picker.selectOption("bamboo")
  assert.equal(await mcp.count(), 0)
  await save()
  await card.getByText("Bamboo", { exact: true }).waitFor()
  assert.deepEqual((await board()).bots[0].mcp, [])
  // Losing readiness must not silently switch the agent to a different harness.
  harnesses[0].status = "login_required"
  await poll()
  await card.getByText("需登录", { exact: true }).waitFor()
  await card.locator('[aria-label="编辑智能体"]').click()
  assert.equal(await picker.inputValue(), "")
  assert.equal(await picker.evaluate(el => el.checkValidity()), false)
  await page.keyboard.press("Escape")
  await page.goto(route + "&ticket=" + ticket.id)
  assert.match(await detail.locator(".evidence .byline").innerText(), /Codex/)
  await page.goto(route + "&view=devices&device=" + deviceId)
  await page.locator("#refresh-harnesses").click()
  await page.getByText("等待 Client 空闲").waitFor()
  const { refreshId } = await poll()
  assert.ok(refreshId)
  await poll(refreshId)
  await page.locator("#device-detail").getByText("上次刷新").waitFor()
  await page.goto(route + "&view=cli")
  await page.getByText("在同一台机器连接多个项目").click()
  await page.getByText("./dubhive --profile qa service status", { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
