import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("suggest, take over and auto-assign tickets, bypassing Triage for explicit dispatch", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-routing-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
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
  const desktop = { width: 1280, height: 900 }
  const page = await browser.newPage({ viewport: desktop })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data) {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  // The device never receives the administrator's browser session.
  async function client(action, body = {}) {
    const headers = { "Content-Type": "application/json" }
    if (action !== "register") headers.Authorization = "Bearer " + token
    const response = await fetch(url + "/api/client/" + action, {
      method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    })
    assert.equal(response.status, 200, "client/" + action)
    return response.json()
  }
  await post("setup", { name: "项目主管", password: crypto.randomUUID() })
  const member = await post("users", { name: "周遥", password: crypto.randomUUID() })
  const project = await post("projects", { name: "桌面应用" })
  const base = "projects/" + project.id + "/"
  const projectURL = url + "/?project=" + project.id
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  await post(base + "grants", { role: "dispatcher", subjectType: "user", subjectId: member.id })
  const { code } = await post(base + "pair", {})
  const { token, deviceId } = await client("register", { code, name: "测试设备", workspace: "发布中心", harness: "ACP" })
  const bot = await post(base + "bots", { deviceId, name: "分配助手", instructions: "核对工单要求" })
  const modal = page.locator("#modal")
  const choose = async (name, value) => {
    await modal.getByRole("combobox", { name, exact:true }).click()
    await modal.getByRole("option", { name:value, exact:true }).click()
  }
  const target = modal.locator('[data-target-kind="member"][data-target-id="' + member.id + '"]')
  const hint = "熟悉发布记录和版本核对"
  const reason = "成员擅长发布核对"
  const inbox = page.locator("#rail [data-view=triage]")
  const run = (scope, status) => scope.locator('.routing-run[data-routing-status="' + status + '"]')
  const fits = element => element.scrollWidth <= element.clientWidth + 1

  await page.goto(projectURL + "&view=bots")
  await page.locator("#triage-settings").click()
  await choose("分配方式", "仅建议")
  await choose("分配智能体", bot.name + " · v" + bot.revision)
  const labels = modal.locator("input[name=labelOptions]")
  await labels.fill("发版，桌面")
  await labels.press("Enter")
  await labels.fill("文档")
  const priorityBox = modal.locator("input[name=autoPriority]")
  const round = el => parseFloat(getComputedStyle(el).borderTopLeftRadius)
  await priorityBox.press("Space")
  assert.ok(await priorityBox.isChecked())
  assert.ok(await priorityBox.evaluate(el => {
    const style = getComputedStyle(el)
    return style.appearance === "none" && style.padding === "0px" && style.outlineStyle !== "none" &&
      getComputedStyle(el, "::before").content !== "none"
  }))
  assert.ok(await priorityBox.evaluate(round) >= 4)
  assert.ok(await modal.locator(".routing-label-chip").first().evaluate(round) >= 12)
  await page.emulateMedia({ forcedColors: "active" })
  assert.notEqual(await priorityBox.evaluate(el => getComputedStyle(el).appearance), "none")
  await page.emulateMedia({ forcedColors: "none" })
  await modal.locator("textarea[name=instructions]").fill("优先考虑发布经验")
  await target.locator("input[type=checkbox]").check()
  assert.ok(await target.evaluate(round) >= 8)
  assert.ok(await target.locator("textarea[name=hint]").evaluate(round) >= 8)
  await target.locator("textarea[name=hint]").fill(hint)
  await modal.locator("#save-triage-settings").click()
  await modal.waitFor({ state: "hidden" })
  const settings = (await board()).triageSettings
  assert.equal(settings.mode, "suggest")
  assert.equal(settings.botId, bot.id)
  assert.deepEqual(settings.labelOptions, ["发版", "桌面", "文档"])
  assert.equal(settings.autoPriority, true)
  assert.deepEqual(settings.targets.map(t => [t.kind, t.id, t.hint]), [["member", member.id, hint]])

  async function begin(title) {
    await page.goto(projectURL + "&view=board")
    await page.locator("#new-ticket").click()
    await modal.locator("input[name=title]").fill(title)
    assert.equal(await modal.locator("select[name=assigneeId]").inputValue(), "")
    await modal.locator("#save-ticket").click()
    await page.locator("#page [data-ticket]").filter({ hasText: title }).waitFor()
    const initial = await board()
    const ticket = initial.tickets.find(item => item.title === title)
    assert.equal(ticket.assigneeId, null)
    assert.equal(ticket.status, "backlog")
    assert.equal(initial.routing[ticket.id].status, "queued")
    await inbox.click()
    const row = page.locator('#page [data-triage="' + ticket.id + '"]')
    await run(row, "queued").waitFor()
    const { job } = await client("poll")
    assert.ok(job.prompt.includes(title))
    assert.ok(job.prompt.includes("T1"))
    assert.ok(job.prompt.includes(hint))
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await client("start", claim)
    const binding = { ...claim, sessionId: crypto.randomUUID() }
    await client("report", { ...binding, status: "running" })
    await run(row, "running").waitFor()
    const complete = () => client("report", {
      ...binding, status: "completed", summary: JSON.stringify({ choice: "T1", reason, labels:["发版","桌面"], priority:"high" }),
    })
    return { id: ticket.id, row, complete }
  }

  async function verify(id, status, owner) {
    const state = await board()
    const ticket = state.tickets.find(t => t.id === id)
    assert.equal(ticket.assigneeId, owner)
    assert.equal(ticket.status, "backlog")
    assert.equal(state.routing[id].status, status)
    if (status === "suggested") {
      assert.equal(state.routing[id].canApply, true)
      assert.equal(state.routing[id].target.id, member.id)
      assert.equal(state.routing[id].reason, reason)
    }
    const pending = state.triage.find(row => row.id === id)
    if (owner) assert.equal(pending, undefined)
    else assert.equal(pending.routing.status, status)
    assert.equal((await client("poll")).job, null)
  }

  const classified = await begin("发布日程待定")
  await classified.complete()
  await classified.row.locator("[data-routing-action=classify]").click()
  await modal.locator("#confirm-routing").click()
  await modal.waitFor({ state:"hidden" })
  await verify(classified.id, "manual", null)
  const held = (await board()).tickets.find(t => t.id === classified.id)
  assert.deepEqual(held.labels, ["发版","桌面"])
  assert.equal(held.priority, "high")
  const suggestion = await begin("核对发布计划")
  await suggestion.complete()
  await run(suggestion.row, "suggested").filter({ hasText: reason }).waitFor()
  await verify(suggestion.id, "suggested", null)
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.locator("#page").evaluate(fits))
  await suggestion.row.locator(".triage-open").click()
  const detail = page.locator("#ticket-detail")
  await run(detail, "suggested").filter({ hasText: reason }).waitFor()
  await detail.locator("[data-routing-action=apply]").click()
  await modal.locator("#confirm-routing").waitFor()
  assert.ok(await modal.evaluate(fits))
  await verify(suggestion.id, "suggested", null)
  const untouched = (await board()).tickets.find(t => t.id === suggestion.id)
  assert.equal(untouched.priority, "none")
  assert.deepEqual(untouched.labels, [])
  assert.ok(await modal.locator(".routing-checks label").first().evaluate(round) >= 16)
  await modal.getByRole("checkbox", {name:"桌面"}).uncheck()
  await choose("优先级", "中")
  await modal.locator("#confirm-routing").click()
  await modal.waitFor({ state: "hidden" })
  await verify(suggestion.id, "applied", member.id)
  const adjusted = (await board()).tickets.find(t => t.id === suggestion.id)
  assert.equal(adjusted.priority, "medium")
  assert.deepEqual(adjusted.labels, ["发版"])
  await page.setViewportSize(desktop)
  await inbox.click()
  await page.getByRole("combobox", {name:"筛选项目"}).click()
  await page.getByRole("option", {name:project.name,exact:true}).click()
  await page.locator("#triage-configure").click()
  await choose("分配方式", "自动执行")
  assert.equal(await modal.locator(".routing-label-chip").count(), 3)
  assert.ok(await modal.locator("input[name=autoPriority]").isChecked())
  assert.ok(await target.locator("input[type=checkbox]").isChecked())
  await modal.locator("#save-triage-settings").click()
  await modal.waitFor({ state: "hidden" })
  assert.equal((await board()).triageSettings.mode, "auto")

  const taken = await begin("人工核对发布风险")
  await taken.row.locator("[data-routing-action=takeover]").click()
  await run(taken.row, "manual").waitFor()
  await taken.complete()
  await page.reload()
  await run(taken.row, "manual").waitFor()
  await verify(taken.id, "manual", null)

  const automatic = await begin("复核下一版变更")
  await automatic.complete()
  await automatic.row.waitFor({ state: "detached" })
  await verify(automatic.id, "applied", member.id)
  const after = await board()
  const auto = after.tickets.find(t => t.id === automatic.id)
  assert.deepEqual(auto.labels, ["发版","桌面"])
  assert.equal(auto.priority, "high")
  assert.deepEqual(after.tickets.find(t => t.id === taken.id).labels, [])
  await verify(taken.id, "manual", null)

  // Explicit dispatch must bypass automatic Triage, even with a default workflow.
  const author = await post(base + "bots", { deviceId, name: "发布编辑", instructions: "核对发布说明" })
  const repo = await client("register", {
    code: (await post(base + "pair", {})).code, name: "构建设备", workspace: "阅读器", harness: "Codex",
    git: { repository: "reader", base: "1".repeat(40), check: "回归测试" },
  })
  const dev = await post(base + "bots", { deviceId: repo.deviceId, name: "研发", instructions: "按验收标准交付" })
  const flow = await post(base + "workflows", { operationId: crypto.randomUUID(), name: "研发与测试",
    steps: ["write", "test"].map(mode => ({ name: mode, mode, botId: dev.id, botRevision: dev.revision })) })
  await post(base + "workflows/default", { operationId: crypto.randomUUID(), defaultId: flow.id, revision: 0 })
  await page.goto(projectURL + "&view=board")
  const owner = modal.locator("select[name=assigneeId]")
  const plan = modal.locator("#create-dispatch-plan")
  const confirm = modal.locator("#confirm-create-dispatch")
  const acceptance = modal.locator("[name=acceptance]")
  const save = modal.locator("#save-ticket")
  for (const [selection, title] of [["bot:" + author.id, "整理发布说明"], ["workflow:" + flow.id, "修复阅读器"]]) {
    const workflow = selection.startsWith("workflow:")
    if (workflow) await page.setViewportSize({ width: 360, height: 740 })
    await page.locator("#new-ticket").click()
    await modal.locator("input[name=title]").fill(title)
    assert.equal(await owner.inputValue(), "")
    assert.equal(await owner.locator('option[value="bot:' + dev.id + '"]').count(), 0)
    await owner.selectOption("bot:" + author.id)
    assert.ok(await modal.locator(".routing-notice").isHidden())
    assert.match(await plan.innerText(), /测试设备/)
    assert.ok(await acceptance.evaluate(el => el.required))
    assert.ok(await save.isDisabled())
    if (!workflow) {
      await modal.locator(".dependency-picker summary").click()
      const dependency = modal.locator('[name=dependencyIds][value="' + taken.id + '"]')
      await dependency.check()
      assert.ok(await confirm.isDisabled())
      assert.match(await plan.innerText(), /前置工单/)
      await dependency.uncheck()
    }
    await confirm.check()
    await save.click()
    assert.ok(await acceptance.evaluate(el => !el.validity.valid))
    if (workflow) {
      await owner.selectOption(member.id)
      assert.ok(await plan.isHidden())
      assert.ok(await acceptance.evaluate(el => !el.required))
      await owner.selectOption(selection)
      assert.equal(await confirm.isChecked(), false)
      assert.match(await plan.innerText(), /回归测试/)
      assert.equal(await plan.locator(".run-stage").count(), 3)
      assert.ok(await modal.evaluate(fits))
      await confirm.check()
    }
    await acceptance.fill("附复核结果")
    await save.click()
    await modal.waitFor({ state: "hidden" })
    const state = await board()
    const ticket = state.tickets.find(row => row.title === title)
    assert.equal(ticket.status, "queued")
    assert.equal(ticket.assigneeId, null)
    assert.equal(state.routing[ticket.id], undefined)
    const job = state.assignments.find(row => row.id === ticket.assignmentId)
    assert.equal(job.botId, workflow ? dev.id : author.id)
    assert.equal(job.workflow?.id, workflow ? flow.id : undefined)
  }
  assert.deepEqual(errors, [])
})
