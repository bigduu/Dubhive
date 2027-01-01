import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("edit a workflow to require review, return the first delivery, then approve and verify independently",
  { timeout:90000 }, t => scenario(t,false))

test("group by pinned stages, require a named human contribution and return to the same agent",
  { timeout:90000 }, t => scenario(t,true))

async function scenario(t,named) {
  const home = await mkdtemp(join(tmpdir(), "dubhive-review-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { PATH: process.env.PATH, HOME: home, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 910 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  async function post(path, data, token) {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "项目负责人", password: crypto.randomUUID() })
  const user = { name: "审查员", password: crypto.randomUUID() }
  const { id } = await post("users", user)
  const project = await post("projects", { name: "周报" })
  const base = "projects/" + project.id + "/"
  const command = (path, data) => post(base + path, { operationId: crypto.randomUUID(), ...data })
  await command("grants", { subjectId: id, subjectType: "user", role: "reviewer" })
  const { code } = await command("pair")
  const { token, deviceId } = await post("client/register", { code, name: "编辑器", workspace: "文档", harness: "ACP" })
  const bot = await command("bots", { name: "文档助手", instructions: "负责文字编辑", deviceId })
  const ticket = await command("tickets", { title: "整理周报", acceptance: "概览与后续计划" })
  const addr = url + "/?project=" + project.id
  const flow = await command("workflows", { name: "发布前审查", steps: ["撰写", "QA"].map(name =>
    ({ name, botId: bot.id, botRevision: 1 })) })
  await page.goto(addr + "&view=workflows")
  const edit = page.locator('#modal [data-workflow] [data-action=edit]')
  await edit.click()
  const gates = page.locator("#modal [name=reviewRequired]")
  await gates.first().selectOption(named?"human":"manual")
  if (named) {
    await page.locator("[name=boardStage]").first().fill("实现")
    await page.locator("[name=humanName]").first().fill("发布清单")
    await page.locator("[name=humanMember]").first().selectOption(id)
    await page.locator("[name=humanTask]").first().fill("请补充发布时间")
  }
  assert.ok(await gates.last().isHidden())
  if (process.env.DUBHIVE_TEST_SHOTS) await page.screenshot({ path:join(process.env.DUBHIVE_TEST_SHOTS,"gate-config.png") })
  await page.locator("#save-workflow").click()
  await edit.click()
  assert.equal(await gates.first().inputValue(), named?"human":"manual")
  if (named) assert.equal(await page.locator("[name=humanMember]").first().inputValue(),id)
  await page.keyboard.press("Escape")
  await command("tickets/" + ticket.id + "/dispatch", { version: 1, workflowId: flow.id, workflowRevision: 2 })
  const protocol = { sessions: true, nativeSessions: true }
  async function deliver(sessionId, summary, previousId) {
    const { job } = await post("client/poll", protocol, token)
    assert.equal(job.thread.previousId, previousId ?? null)
    const key = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await post("client/start", { ...key, ...protocol }, token)
    await post("client/report", { ...key, sessionId, status: "running", sessionMode: previousId ? "loaded" : "new", resumable: true }, token)
    await post("client/report", { ...key, sessionId, status: "completed", summary }, token)
    return job.id
  }
  const lane = key => page.locator('[data-lane="'+key+'"] [data-ticket="'+ticket.id+'"]')
  if (named) {
    await page.goto(addr+"&view=board&layout=board")
    await page.locator("#display").click()
    await page.locator("[name=issueGroup]").selectOption("stage")
    await lane("step:实现").waitFor()
    assert.equal(await page.locator(".ticket-grip").count(),0)
  }
  const first = await deliver("author", "首稿")
  if (named) {
    await lane("human:发布清单").waitFor()
    await page.goto(addr + "&view=ticket&ticket=" + ticket.id)
    await page.getByText("请补充发布时间",{exact:true}).first().waitFor()
    assert.equal(await page.locator("#ticket-detail button[value=approve]").count(),0)
  }
  await post("login", user)
  await page.goto(addr + "&view=ticket&ticket=" + ticket.id)
  const sheet = page.locator("#ticket-detail")
  const action = value => sheet.locator("button[value=" + value + "]")
  await action("approve").waitFor()
  assert.equal(await action("accept").count(), 0)
  assert.equal((await post("client/poll", protocol, token)).job, null)
  if (named) {
    assert.equal(await action("approve").innerText(),"提交结果并交给 QA")
    assert.equal(await sheet.locator("[name=note]").evaluate(el=>el.required),true)
  }
  await sheet.locator("[name=note]").fill("补上交付时间")
  if (process.env.DUBHIVE_TEST_SHOTS) {
    await action("approve").scrollIntoViewIfNeeded()
    await page.screenshot({ path:join(process.env.DUBHIVE_TEST_SHOTS,"gate-pending.png") })
  }
  await action("return").click()
  await action("approve").waitFor({state:"hidden"})
  await deliver("author", "明日交付", first)
  await action("approve").waitFor()
  await sheet.locator("[name=note]").fill("交期已复核")
  await action("approve").click()
  await action("approve").waitFor({state:"hidden"})
  await deliver("check", "检查通过")
  await action("accept").waitFor()
  await action("accept").click()
  await action("accept").waitFor({state:"hidden"})
  await page.reload()
  await sheet.locator(".run-stage.done").getByText("已通过", { exact:true }).waitFor()
  const board = await (await page.request.get(url + "/api/board?project=" + project.id)).json()
  assert.equal(board.tickets[0].status, "accepted")
  assert.deepEqual(board.assignments.map(a => [a.decision,a.reviewerId]), [["return",id],["approve",id],["accept",id]])
  assert.deepEqual(errors, [])
}
