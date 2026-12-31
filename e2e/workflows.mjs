import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("configure a default workflow from a template, inspect three deliveries and accept the run", { timeout: 120000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-workflows-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { ...process.env, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    try { await browser?.close() } finally {
      if (server.kill()) await once(server, "close")
      await rm(home, { recursive: true, force: true })
    }
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data, token) {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "Owner", password: crypto.randomUUID() })
  const project = await post("projects", { name: "桌面端交付" })
  const base = "projects/" + project.id + "/"
  const agents = []
  for (const name of ["工程师", "审查员", "测试员"]) {
    const { code } = await post(base + "pair", {})
    const { token, deviceId } = await post("client/register", { code, name, workspace: name, harness: "ACP" })
    const bot = await post(base + "bots", { name, instructions: "执行本步任务", deviceId })
    agents.push({ id: bot.id, client: (path, data = {}) => post("client/" + path, data, token) })
  }
  const ticket = await post(base + "tickets", { operationId: crypto.randomUUID(), title: "修复导出", acceptance: "附回归结果" })
  await page.goto(url + "/?project=" + project.id)
  await page.locator("#project-more").click()
  await page.locator("#project-workflow").click()
  await page.locator("#workflow-library").click()
  const modal = page.locator("#modal")
  await modal.locator("[data-template=development] [data-action=use]").click()
  const name = "发布前检查"
  await modal.locator("[name=name]").fill(name)
  for (const [i, bot] of agents.entries()) {
    await modal.locator('[data-workflow-step="' + (i + 1) + '"] [name=botId]').selectOption(bot.id)
  }
  await modal.locator("#save-workflow").click()
  const saved = modal.locator("[data-workflow]").filter({ hasText: name })
  const workflowId = await saved.getAttribute("data-workflow")
  await saved.locator("[data-action=default]").click()
  await modal.locator(".wf-default").getByText(name, { exact: true }).waitFor()
  await page.keyboard.press("Escape")
  await page.locator("#tabs [data-tab=board]").click()
  await page.locator('[data-ticket="' + ticket.id + '"]').click()
  const sheet = page.locator("#ticket-detail")
  assert.equal(await sheet.locator("[name=workflowId]").inputValue(), workflowId)
  await sheet.locator("#dispatch").click()
  const run = sheet.locator(".run-overview[data-run]")
  const runId = await run.getAttribute("data-run")
  const results = ["导出修复 R-107", "审查记录 R-108", "验证记录 R-109"]
  for (const [i, { client }] of agents.entries()) {
    await run.locator('[data-step-index="' + i + '"][aria-current=step]').waitFor()
    assert.equal(await sheet.locator("button[value=accept]").count(), 0)
    const { job } = await client("poll")
    assert.equal(job.generation, i + 1)
    for (const summary of results.slice(0, i)) assert.ok(job.prompt.includes(summary))
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await client("start", claim)
    const session = { ...claim, sessionId: crypto.randomUUID() }
    await client("report", { ...session, status: "running" })
    await client("report", { ...session, status: "completed", summary: results[i] })
  }
  await sheet.locator("[name=note]").waitFor()
  assert.equal(await run.locator(".run-stage.done").count(), agents.length)
  await run.locator(".run-stage:last-child[aria-current=step]").waitFor()
  assert.equal(await run.locator(".execution-location").count(), 0) // Legacy devices carry no machine labels.
  for (const [i, summary] of results.slice(0, 2).entries()) {
    const step = run.locator('[data-step-index="' + i + '"]')
    await step.locator(".run-info > summary").click()
    await step.getByText(summary, { exact: true }).waitFor()
  }
  await sheet.getByText(results[2], { exact: true }).waitFor()
  const note = "已核对全部交付"
  await sheet.locator("[name=note]").fill(note)
  await sheet.locator("button[value=accept]").click()
  await sheet.getByText(note, { exact: true }).waitFor()
  await page.reload()
  await sheet.getByText(note, { exact: true }).waitFor()
  assert.equal(await run.getAttribute("data-run"), runId)
  assert.equal(await run.locator(".run-stage.done").count(), agents.length + 1)
  const board = await (await page.request.get(url + "/api/board?project=" + project.id)).json()
  assert.equal(board.tickets[0].status, "accepted")
  assert.deepEqual(board.assignments.map(a => a.status), ["handed_off", "handed_off", "accepted"])
  assert.deepEqual(board.assignments.map(a => a.botId), agents.map(a => a.id))
  assert.deepEqual(board.assignments.map(a => a.summary), results)
  assert.ok(board.assignments.every(a => a.workflow.id === workflowId && a.workflow.runId === runId))
  await page.goto(url + "/?project=" + project.id + "&view=workflows")
  await modal.locator(".wf-default").getByText(name, { exact: true }).waitFor()
  assert.equal(await modal.locator("[data-workflow]").count(), 1)
  await modal.locator("[data-action=publish]").click()
  assert.equal(await modal.locator("[name=botId]").count(), 0)
  await modal.locator("[name=reviewTemplate]").check()
  await modal.locator("[name=name]").fill("通用交付流程")
  assert.equal(await modal.locator("[name=reviewTemplate]").isChecked(), false)
  await modal.locator("[name=reviewTemplate]").check()
  await modal.locator("#save-workflow").click()
  await modal.locator("[data-template]").getByText("通用交付流程", { exact: true }).waitFor()
  const copy = await post("projects", { name: "并行项目" })
  const other = await (await page.request.get(url + "/api/board?project=" + copy.id)).json()
  assert.equal(other.workflows.length, 0)
  assert.equal(other.workflowSettings.defaultId, null)
  const shared = other.workflowTemplates.find(t => t.name === "通用交付流程")
  assert.equal(shared.steps.length, 3)
  assert.ok(shared.steps.every(step => !("botId" in step)))
  assert.deepEqual(errors, [])
})
