import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("bind Git steps, publish a portable template and inspect cross-machine delivery on mobile", { timeout: 120000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-git-ui-"))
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
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data, token) {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const res = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(res.status(), 200, await res.text())
    return res.json()
  }
  const board = async p => (await page.request.get(url + "/api/board?project=" + p.id)).json()
  await post("setup", { name: "Owner", password: crypto.randomUUID() })
  const project = await post("projects", { name: "内部研发" })
  const base = "projects/" + project.id + "/"
  const agents = []
  const clients = new Map()
  const repository = "private-repo"
  const check = "本机专用回归检查"
  for (const name of ["工程师", "审查员", "测试员"]) {
    const { code } = await post(base + "pair", {})
    const { deviceId, token } = await post("client/register", {
      code, name, workspace: "工作目录", harness: "ACP",
      machine: name === "工程师" ? "Dev-Mac" : "Build-Node",
      git: { repository, base: "a".repeat(40), check: name === "测试员" ? check : null,
        transport: name === "审查员" ? "ssh" : undefined },
    })
    agents.push(await post(base + "bots", { name, instructions: "项目专用职责", deviceId }))
    clients.set(deviceId, (action, data = {}) => post("client/" + action, data, token))
  }

  await page.goto(url + "/?project=" + project.id + "&view=workflows")
  const modal = page.locator("#modal")
  const step = i => modal.locator('[data-workflow-step="' + i + '"]')
  const failure = i => step(i).locator("[name=onFailure]")
  const bind = (i, agent) => step(i).locator("[name=botId]").selectOption(agent.id)
  const fits = async () => assert.ok(await modal.evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width <= innerWidth))
  await modal.locator("[data-template=git-delivery] [data-action=use]").click()
  assert.equal(await modal.locator("[name=workflowMode]").inputValue(), "git")
  assert.equal(await modal.locator("[name=maxReworks]").inputValue(), "2")
  await modal.locator("[name=maxReworks]").selectOption("4")
  await modal.locator("[name=name]").fill("双重开发")
  await bind(1, agents[0])
  await bind(2, agents[1])
  await bind(3, agents[1])
  assert.equal(await step(3).locator("[name=botId]").evaluate(el => el.checkValidity()), false)
  await bind(3, agents[2])
  await step(3).locator(".wf-device").filter({ hasText: check }).waitFor()

  // Route QA to an additional write step, then move that step across the reviewer.
  await modal.locator("#add-workflow-step").click()
  await step(4).locator("[name=stepName]").fill("补充变更")
  await step(4).locator("[name=mode]").selectOption("write")
  await bind(4, agents[0])
  await step(4).locator("[data-action=up]").click()
  await failure(4).selectOption("2")
  await step(3).locator("[data-action=up]").click()
  assert.equal(await failure(4).inputValue(), "1")
  await step(2).locator("[name=mode]").selectOption("read")
  assert.equal(await failure(4).evaluate(el => el.checkValidity()), false)
  await step(2).locator("[name=mode]").selectOption("write")
  // A new device or transport on the same machine is not a machine switch.
  async function checkRoute(container) {
    assert.deepEqual(await container.locator(".execution-location:visible").evaluateAll(nodes =>
      nodes.map(n => [n.dataset.machine, n.dataset.gitTransport, !!n.querySelector(".machine-switch")])), [
      ["Dev-Mac", "local", false], ["Dev-Mac", "local", false], ["Build-Node", "ssh", true], ["Build-Node", "local", false],
    ])
  }
  await checkRoute(modal)
  await fits()
  await modal.locator("#save-workflow").click()
  const saved = modal.locator("[data-workflow]").filter({ hasText: "双重开发" })
  await saved.locator("[data-action=default]").click()
  await modal.locator(".wf-default").getByText("双重开发", { exact: true }).waitFor()
  const current = await board(project)
  const [flow] = current.workflows
  assert.equal(current.workflowSettings.defaultId, flow.id)
  assert.equal(flow.maxReworks, 4)
  assert.deepEqual(flow.steps.map(s => s.mode), ["write", "write", "read", "test"])
  assert.deepEqual(flow.steps.map(s => s.onFailure), [null, null, 0, 1])
  assert.deepEqual(flow.steps.map(s => s.botId), [agents[0].id, agents[0].id, agents[1].id, agents[2].id])

  await saved.locator("[data-action=publish]").click()
  assert.equal(await modal.locator("[name=botId]").count(), 0)
  await modal.locator("[name=name]").fill("通用 Git 交付")
  const reviewed = modal.locator("[name=reviewTemplate]")
  await reviewed.check()
  await modal.locator("[name=maxReworks]").selectOption("3")
  assert.equal(await reviewed.isChecked(), false)
  await reviewed.check()
  await fits()
  await modal.locator("#save-workflow").click()
  await modal.locator("[data-template]").getByText("通用 Git 交付", { exact: true }).waitFor()
  const other = await board(await post("projects", { name: "独立项目" }))
  assert.deepEqual(other.workflows, [])
  const copy = other.workflowTemplates.find(t => t.name === "通用 Git 交付")
  assert.equal(copy.maxReworks, 3)
  assert.deepEqual(copy.steps, flow.steps.map(({ name, instructions, mode, onFailure }) => ({ name, instructions, mode, onFailure })))
  for (const value of [project.id, repository, check, "Dev-Mac", "Build-Node", ...agents.map(a => a.deviceId)]) {
    assert.ok(!JSON.stringify(copy).includes(value))
  }

  const projectUrl = url + "/?project=" + project.id
  await page.goto(projectUrl + "&view=devices")
  await page.locator('.device [data-machine="Build-Node"][data-git-transport=ssh]').filter({ hasText: "SSH" }).waitFor()
  const ticket = await post(base + "tickets", { operationId: crypto.randomUUID(), title: "修复导出", acceptance: "回归通过" })
  await page.goto(projectUrl + "&ticket=" + ticket.id)
  const sheet = page.locator("#ticket-detail")
  await sheet.locator(".dispatch-plan").waitFor()
  await checkRoute(sheet.locator(".dispatch-plan"))
  await sheet.locator("#dispatch").click()
  const run = sheet.locator(".run-overview[data-run]")
  await run.waitFor()
  await checkRoute(run)
  for (const [i, step] of flow.steps.entries()) {
    const client = clients.get(agents.find(a => a.id === step.botId).deviceId)
    const { job } = await client("poll")
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await client("start", claim)
    const session = { ...claim, sessionId: crypto.randomUUID() }
    await client("report", { ...session, status: "running" })
    const git = step.mode === "write"
      ? { head: (i ? "c" : "b").repeat(40), ref: "refs/heads/dubhive/" + job.git.runId + "/" + job.id }
      : { head: job.git.input, ref: null }
    if (step.mode === "test") git.check = { name: check, exitCode: 0, durationMs: 42, output: "回归通过" }
    await client("report", { ...session, status: "completed", summary: step.name + "完成", git })
  }
  await run.locator(".run-stage:last-child[aria-current=step]").waitFor()
  await checkRoute(run)
  const dev = run.locator("[data-step-index='1']")
  await dev.locator(".run-info > summary").click()
  await dev.locator(".git-commit > summary").click()
  for (const sha of ["b", "c"]) await dev.locator(".git-commit > code").filter({ hasText: sha.repeat(40) }).waitFor()
  await sheet.locator(".git-check > summary").filter({ hasText: check }).click()
  await sheet.locator(".git-check pre").filter({ hasText: "回归通过" }).waitFor()
  assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(errors, [])
})
