import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("follow isolated ticket sessions, inspect returns and safely continue the author thread", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-thread-ui-"))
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
  const page = await browser.newPage({ viewport: { width: 1220, height: 930 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const post = async (path, data, token) => {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "管理员", password: crypto.randomUUID() })
  const membership = { name: "观察员", password: crypto.randomUUID() }
  const member = await post("users", membership)
  const project = await post("projects", { name: "桌面应用" })
  const base = "projects/" + project.id + "/"
  await post(base + "grants", { subjectType: "user", subjectId: member.id, role: "viewer" })
  const { code } = await post(base + "pair", {})
  const { token, deviceId } = await post("client/register", { code, name: "Studio", workspace: "交付", harness: "Codex" })
  const agent = await post(base + "bots", { name: "工程师", deviceId, instructions: "按要求交付" })
  // Even with the same binding, author and reviewer have separate sessions.
  const flow = await post(base + "workflows", { operationId: crypto.randomUUID(), name: "发布前检查",
    steps: ["开发", "Review"].map((name, i) => ({
      name, instructions: "", botId: agent.id, botRevision: agent.revision, onFailure: i ? 0 : null,
    })) })
  const ticket = await post(base + "tickets", { operationId: crypto.randomUUID(), title: "导出报告时保留中文文件名",
    description: "中文文件名在导出后出现乱码，请检查编码。", acceptance: "在两个系统上都能打开文件" })
  const link = url + "/?project=" + project.id + "&ticket=" + ticket.id
  const path = base + "tickets/" + ticket.id + "/"
  await post(path + "dispatch", { operationId: crypto.randomUUID(), version: ticket.version,
    workflowId: flow.id, workflowRevision: flow.revision })
  const send = (action, body) => post("client/" + action, body, token)
  const native = { sessions: true, nativeSessions: true }
  async function execute(sessionMode, summary, live) {
    const { job } = await send("poll", native)
    assert.equal(job.nativeSessions, true)
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await send("start", { ...claim, ...native })
    const binding = { ...claim, sessionId: "peer-" + job.thread.id }
    await send("report", { ...binding, status: "running", sessionMode, resumable: job.thread.step === 0 })
    if (live) await live(binding)
    await send("report", { ...binding, status: "completed", summary })
    return job
  }
  await page.goto(link)
  await page.locator("#ticket-sessions").click()
  const panel = page.locator("#thread-panel")
  const select = panel.locator("#thread-select")
  const input = panel.locator("[name=instruction]")
  const submit = panel.locator("#continue-thread")
  const author = await execute("new", "已修正文件名编码。", async binding => {
    await send("progress", { ...binding, seq: 1, preview: "正在检查导出流程",
      events: [{ type: "message", at: new Date().toISOString() }] })
    await panel.getByText("正在检查导出流程").waitFor()
    assert.equal(await submit.count(), 0)
  })
  const review = await execute("new", "DUBHIVE_REWORK\n请补充 Windows 回归用例。")
  const repair = await execute("resumed", "补齐两个平台的回归用例，均已通过。")
  await execute("new", "复核通过，已核对测试记录。")
  await input.waitFor()
  assert.equal(await select.inputValue(), author.id)
  assert.equal(await select.locator("option").count(), 3)
  assert.match(await panel.innerText(), /原会话续接/)
  assert.match(await panel.innerText(), /原生持久化/)
  await panel.getByText("请补充 Windows 回归用例。", { exact: true }).waitFor()
  const note = "请在说明中附上测试环境和版本。"
  await input.fill(note)
  await select.selectOption(review.id)
  assert.match(await panel.innerText(), /仅进程内可用/)
  const threadUrl = page.url()
  assert.equal(new URL(threadUrl).searchParams.get("thread"), review.id)
  assert.equal(await input.count(), 0)
  await page.locator("#ticket-summary").click()
  assert.equal(new URL(page.url()).searchParams.has("thread"), false)
  await page.locator("#ticket-sessions").click()
  assert.equal(await select.inputValue(), review.id)
  await select.selectOption(author.id)
  assert.equal(await input.inputValue(), note)

  const viewer = await browser.newPage()
  assert.ok((await viewer.request.post(url + "/api/login", { data: membership })).ok())
  await viewer.goto(threadUrl)
  await viewer.locator("#thread-select").waitFor()
  assert.equal(await viewer.locator("#thread-select").inputValue(), review.id)
  await viewer.locator(".thread-readonly").waitFor()
  assert.equal(await viewer.locator("#continue-thread, #open-continue:visible").count(), 0)
  // Render a pre-upgrade replay in a read-only board snapshot. Its mode
  // must remain visibly distinct from native load on the live board.
  const legacy = await (await viewer.request.get(url + "/api/board?project=" + project.id)).json()
  for (const item of legacy.assignments) {
    delete item.resumable
    if (item.id === repair.id) item.sessionMode = "restored"
  }
  await viewer.route("**/api/board?*", route => route.fulfill({ json: legacy }))
  await viewer.goto(link + "&thread=" + author.id)
  const old = viewer.locator("#thread-panel")
  await old.getByText(/从本地历史恢复（旧版）/).waitFor()
  assert.match(await old.innerText(), /旧记录，不支持原生恢复/)
  assert.doesNotMatch(await old.innerText(), /原生会话恢复|原生持久化/)
  await viewer.close()
  await page.setViewportSize({ width: 360, height: 780 })
  assert.ok(await page.locator("#page").evaluate(el => el.scrollWidth <= el.clientWidth))
  const endpoint = "**/" + path + "continue"
  let attempt
  await page.route(endpoint, route => {
    attempt = route.request().postDataJSON()
    return route.fulfill({ status: 409, json: { error: "连接暂不可用" } })
  }, { times: 1 })
  await submit.click()
  await panel.getByText("连接暂不可用").waitFor()
  assert.equal(await input.inputValue(), note)
  assert.equal(attempt.assignmentId, repair.id)
  const request = page.waitForRequest(endpoint)
  await submit.click()
  assert.deepEqual((await request).postDataJSON(), attempt)
  await panel.getByText(note).waitFor()
  const continued = await execute("loaded", "已记录测试环境。")
  assert.equal(continued.thread.previousId, repair.id)
  await execute("new", "复核通过。")
  await input.waitFor()
  assert.equal(await input.inputValue(), "")
  assert.match(await panel.innerText(), /原生会话恢复/)
  assert.doesNotMatch(await panel.innerText(), /历史恢复/)
  assert.equal(await select.inputValue(), author.id)
  // A second window decides before this draft is sent. Never retarget it.
  await input.fill("原版本的草稿")
  const board = await (await page.request.get(url + "/api/board?project=" + project.id)).json()
  await post(path + "review", { version: board.tickets[0].version, decision: "rework",
    note: "补上复现步骤", operationId: crypto.randomUUID() })
  await panel.getByText("补上复现步骤", { exact: true }).waitFor()
  assert.equal(await panel.locator(".thread-stale textarea").inputValue(), "原版本的草稿")
  assert.equal(await submit.count(), 0)
  await panel.getByText("清除原草稿").click()
  assert.equal(await input.inputValue(), "")
  await input.fill("请写出详细操作顺序。")
  await submit.click()
  await panel.getByText("请写出详细操作顺序。", { exact: true }).waitFor()
  const { job } = await send("poll", native)
  const notice = "执行端找不到原生会话，本轮没有启动。"
  await send("report", { id: job.id, generation: job.generation, claimId: crypto.randomUUID(), ...native,
    status: "not_started", notice })
  await panel.getByText(notice).waitFor()
  await panel.getByText(/请检查本机执行端状态/).waitFor()
  assert.equal(await submit.count(), 0)
  assert.deepEqual(errors, [])
})
