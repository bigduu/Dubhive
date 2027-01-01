import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("ticket waits preview pinned targets, gate replies, and distinguish CI repair from success continuation", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-wait-ui-"))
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
  const owner = await post("setup", { name: "项目负责人", password: crypto.randomUUID() })
  const project = await post("projects", { name: "客户端开发" })
  const command = (path, data) => post("projects/" + project.id + "/" + path, {
    operationId: crypto.randomUUID(), ...data,
  })
  const { code } = await command("pair")
  const { deviceId } = await post("client/register", { code, name: "研发终端", workspace: "工作区", harness: "Bamboo ACP" })
  const agent = await command("bots", { name: "客户端工程师", instructions: "按验收标准执行", deviceId })
  const ticket = await command("tickets", { title: "准备桌面端交付", acceptance: "提供发布说明与回归结果" })
  await command("tickets", { title: "校对文案", parentId: ticket.id })
  const comment = data => command("tickets/" + ticket.id + "/comment", { version: ticket.version, ...data })
  const ask = await comment({ body: "是否已确认发布窗口？" })
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  await page.goto(url + "/?project=" + project.id + "&view=ticket&ticket=" + ticket.id)
  const modal = page.locator("#modal")
  const wait = page.locator("#ticket-wait")
  const configure = async () => {
    await wait.getByRole("button", { name: "设置等待条件" }).click()
    await modal.locator("[name=automationTarget]").selectOption("bot:" + agent.id)
    await modal.locator(".automation-preview").getByText(/Bamboo ACP/).waitFor()
  }
  const confirm = () => modal.getByRole("button", { name: "确认等待并自动派工" }).click()
  await configure()
  assert.equal(await modal.locator("[name=kind]").inputValue(), "children")
  await confirm()
  await wait.getByText(/子工单全部验收/).waitFor()
  await wait.getByRole("button", { name: "取消等待" }).click()
  await modal.getByRole("button", { name: "确认取消等待" }).click()
  await configure()
  await modal.locator("[name=kind]").selectOption("reply")
  await modal.locator("[name=memberId]").selectOption(owner.id)
  await modal.locator("[name=commentId]").selectOption(ask.id)
  await confirm()
  await wait.getByText(/项目负责人回复指定评论/).waitFor()
  await comment({ body: "这条不是直接回复。" })
  assert.equal((await board()).assignments.length, 0)
  await comment({ body: "确认窗口。", replyTo: ask.id })
  await wait.getByText(/已触发/).waitFor()
  const snapshot = await board()
  assert.equal(snapshot.assignments.length, 1)
  assert.equal(snapshot.assignments[0].botId, agent.id)
  assert.equal(snapshot.assignments[0].ticketId, ticket.id)

  const git = await post("client/register", { code: (await command("pair")).code, name: "Git 终端",
    workspace: "源码", harness: "Bamboo ACP", git: { repository: "app", base: "a".repeat(40), branch:"main",
      publish:{repo:"example/docs",prefix:"ci/",transport:"ssh"} } })
  const dev = await command("bots", { name: "开发", deviceId: git.deviceId, instructions: "实现需求" })
  const flow = await command("workflows", { name: "Git 交付",
    steps: [{ name: "开发", mode: "write", botId: dev.id, botRevision: dev.revision }] })
  const release = await command("tickets", { title: "补充发行说明", acceptance: "提交文档",
    dispatch: { workflowId: flow.id, workflowRevision: flow.revision } })
  const native = { sessions: true, nativeSessions: true }
  const poll = async () => (await post("client/poll", native, git.token)).job
  async function deliver(job, head, sessionMode) {
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await post("client/start", { ...claim, ...native }, git.token)
    const binding = { ...claim, sessionId: "native" }
    await post("client/report", { ...binding, status: "running", sessionMode, resumable: true }, git.token)
    await post("client/report", { ...binding, status: "completed", summary: "已提交",
      git: { head, ref: "refs/heads/dubhive/" + job.git.runId + "/" + job.id } }, git.token)
  }
  const job = await poll()
  const first = "b".repeat(40)
  await deliver(job, first, "new")
  await page.goto(url + "/?project=" + project.id + "&view=connections")
  await page.getByRole("button",{name:"配置映射"}).click()
  await modal.locator("[name=name]").fill("文档站")
  assert.equal(await modal.locator("[name=branch]").inputValue(),"main")
  assert.equal(await modal.locator("[name=deviceIds]").isChecked(),true)
  const deviceChoice=modal.locator("[name=deviceIds]")
  await deviceChoice.uncheck()
  const branch=modal.locator("[name=branch]")
  await branch.fill("release")
  await branch.blur()
  await branch.fill("main")
  await branch.blur()
  assert.equal(await deviceChoice.isChecked(),false)
  await deviceChoice.check()
  await modal.getByRole("button",{name:"保存映射"}).click()
  await page.locator(".repo-entry").getByText("文档站").waitFor()
  const link=await command("connections",{action:"create",kind:"github",name:"站点检查",alias:"app",
    repo:"example/docs",prefix:"ci/",workflow:".github/workflows/build.yml"})
  await page.goto(url + "/?project=" + project.id + "&view=ticket&ticket=" + release.id)
  await wait.getByRole("button", { name: "设置等待条件" }).click()
  await modal.locator("[name=ciMode]").selectOption("repair")
  assert.equal(await modal.locator("[name=autoPublish]").isChecked(),false)
  await modal.locator("[name=autoPublish]").check()
  await modal.getByLabel("打回时的修复要求").fill("修复文档构建")
  await modal.getByRole("button",{name:"开启 CI 自动打回"}).click()
  await wait.getByText(/等待开发机空闲后发布/).waitFor()
  const offer=(await post("client/poll",{...native,canPublish:true},git.token)).publication
  assert.equal(offer.branch,"ci/"+job.git.runId)
  await post("client/publication",{...offer,status:"failed"},git.token)
  await wait.getByRole("button",{name:"重试发布"}).click()
  await modal.getByRole("button",{name:"确认重试"}).click()
  await wait.getByText(/等待开发机空闲后发布/).waitFor()
  await post("client/publication",{...offer,status:"published"},git.token)
  await wait.getByText(/发布已确认/).waitFor()
  await wait.getByRole("button",{name:"取消等待"}).click()
  await modal.getByRole("button",{name:"确认取消等待"}).click()
  await modal.waitFor({state:"hidden"})
  await command("connections",{action:"revoke",id:link.id,revision:1})
  await page.reload()
  await wait.getByRole("button", { name: "设置等待条件" }).click()
  assert.equal(await modal.locator("[name=kind]").inputValue(), "ci")
  const mode = modal.locator("[name=ciMode]")
  assert.equal(await mode.inputValue(), "continue")
  await mode.selectOption("repair")
  await modal.getByLabel("打回时的修复要求").fill("修复文档构建并重新提交")
  await modal.getByRole("button", { name: "开启 CI 自动打回" }).click()
  const repairEndpoint = await modal.getByLabel("POST 地址", { exact: true }).inputValue()
  const secret = await modal.getByLabel("Bearer 密钥", { exact: true }).inputValue()
  await modal.getByRole("button", { name: "完成", exact: true }).click()
  const accept = page.locator("#ticket-detail button[value=accept]")
  await wait.getByText(/等待 CI 结果 · bbbbbbbb/).waitFor()
  assert.equal(await accept.count(), 0)
  const run = "https://github.com/example/docs/actions/runs/"
  const send = async (sha, status, number) => {
    const response = await page.request.post(repairEndpoint, { headers: { authorization: "Bearer " + secret },
      data: { eventId: "actions-" + number, sha, status, runUrl: run + number } })
    assert.equal(response.status(), 200, await response.text())
  }
  await send(first, "failure", 101)
  await wait.getByText(/原会话修复中/).waitFor()
  const repair = await poll()
  assert.equal(repair.thread.previousId, job.id)
  const sha = "c".repeat(40)
  await deliver(repair, sha, "resumed")
  await wait.getByText(/等待 CI 结果 · cccccccc/).waitFor()
  assert.equal(await accept.count(), 0)
  await send(sha, "success", 102)
  await accept.waitFor()
  assert.equal(await poll(), null)
  assert.equal(await wait.getByRole("link", { name: /通过 · GitHub Actions #102/ }).getAttribute("href"), run + 102)
  assert.equal(await wait.getByRole("link", { name: /失败 · GitHub Actions #101/ }).getAttribute("href"), run + 101)

  await wait.getByRole("button", { name: "设置等待条件" }).click()
  await modal.locator("[name=instruction]").fill("测试通过，补充交付摘要")
  await modal.getByRole("button", { name: "确认等待并自动续接" }).click()
  const endpoint = await modal.getByLabel("POST 地址", { exact: true }).inputValue()
  const token = await modal.getByLabel("Bearer 密钥", { exact: true }).inputValue()
  assert.ok(endpoint.startsWith(url + "/api/hooks/"))
  assert.ok(token && !JSON.stringify(await board()).includes(token))
  await modal.getByRole("button", { name: "完成", exact: true }).click()
  const hook = await page.request.post(endpoint, { headers: { authorization: "Bearer " + token },
    data: { eventId: "ci-1", sha, status: "success" } })
  assert.equal(hook.status(), 200)
  await wait.getByText(/已触发/).waitFor()
  assert.equal((await poll()).thread.previousId, repair.id)
  await page.goto(url + "/?project=" + project.id + "&view=automations")
  await page.locator("#automations").getByRole("button", { name: "运行记录" }).click()
  await page.locator(".auto-run").getByRole("link", { name: /#102/ }).waitFor()
  await page.locator(".auto-run").getByRole("link", { name: /#101/ }).waitFor()
  assert.deepEqual(errors, [])
})
