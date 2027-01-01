import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("personal agents, private chat history and explicitly shared tickets", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-chat-ui-"))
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
  const membership = { name: "合作者", password: crypto.randomUUID() }
  const member = await post("users", membership)
  const project = await post("projects", { name: "桌面应用" })
  const base = "projects/" + project.id + "/"
  await post(base + "grants", { subjectType: "user", subjectId: member.id, role: "dispatcher" })
  await page.goto(url + "/?project=" + project.id + "&view=chat")
  await page.locator(".chat-history").getByText("项目对话",{exact:true}).waitFor()
  assert.equal(await page.locator("#chat-new").count(),0)
  await page.getByRole("button",{name:"查看项目智能体"}).click()
  await page.locator("#page[data-view=bots]").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("project"),project.id)
  const { code } = await post(base + "pair", {})
  const { token, deviceId } = await post("client/register", { code, name: "Studio", workspace: "交付", harness: "Codex" })
  const agent = await post(base + "bots", { name: "工程师", deviceId, instructions: "按要求交付" })
  const link = url + "/?project=" + project.id + "&view=chat"
  const board = async actor => (await actor.request.get(url + "/api/board?project=" + project.id)).json()
  const advance = async (summary, previousId) => {
    const send = (action, body) => post("client/" + action, body, token)
    const native = { sessions: true, nativeSessions: true }
    const { job } = await send("poll", native)
    const claim = { id: job.id, generation: job.generation, claimId: crypto.randomUUID() }
    await send("start", { ...claim, ...native })
    const binding = { ...claim, sessionId: "chat-" + job.thread.id }
    await send("report", { ...binding, status: "running", sessionMode: previousId ? "resumed" : "new", resumable: true })
    if (!previousId) {
      await send("progress", { ...binding, seq: 1, preview: "检查个人计划",
        events: [{ type: "tool", name: "read", status: "completed", at: new Date().toISOString() }] })
      await page.locator("#project-chat").getByText("检查个人计划").waitFor()
    }
    await send("report", { ...binding, status: "completed", summary })
    return job
  }
  await page.goto(link)
  const view = page.locator("#project-chat")
  const action = name => view.getByRole("button", { name, exact: true })
  const message = view.locator("#chat-message")
  const sendMessage = async text => {
    await message.fill(text)
    await message.press("Enter")
    await view.getByRole("article").getByText(text, { exact: true }).waitFor()
  }
  await action("你能帮我做什么？").click()
  assert.match(await message.inputValue(), /简要介绍/)
  await message.fill("")
  await action("设为首选").click()
  await action("我的首选").waitFor()
  assert.equal((await board(page)).leadBotId, agent.id)
  await sendMessage("私人方案讨论")
  const first = await advance("先确认发布窗口。")
  await view.getByText("先确认发布窗口。").waitFor()
  const privateLink = page.url()
  assert.equal(new URL(privateLink).searchParams.get("chat"), (await board(page)).chats[0].id)
  await page.reload()
  await view.getByText("先确认发布窗口。").waitFor()
  await view.getByText("本轮活动 · 1").click()
  await view.getByText("读取 · 已完成").waitFor()
  await action("置顶对话").click()
  await action("取消置顶").waitFor()
  await action("归档对话").click()
  await action("恢复对话").waitFor()
  assert.equal(await message.count(), 0)
  await action("恢复对话").click()
  await action("归档对话").waitFor()
  await action("新建对话").click()
  await message.fill("未发送的私人草稿")
  await action("切换对话记录").click()
  const query = view.getByRole("searchbox")
  await query.fill("无匹配标题")
  assert.equal(await view.locator(".chat-item").count(), 0)
  await query.fill("方案")
  await view.locator(".chat-item").click()
  assert.equal(await message.inputValue(), "")
  await action("项目巡检").click()
  await view.getByText(/发送时附上/).waitFor()
  assert.equal((await board(page)).tickets.length, 0)
  assert.equal(await view.locator(".chat-turn").count(), 1)
  await message.fill("请检查风险")
  await action("发送消息").click()
  await view.locator(".chat-turn").nth(1).waitFor()
  const second = await advance("确认测试设备后再开始发布。", first.id)
  assert.equal(second.thread.previousId, first.id)
  assert.match(second.prompt, /项目巡检/)
  await view.getByText("确认测试设备后再开始发布。").waitFor()
  const other = await browser.newPage()
  assert.ok((await other.request.post(url + "/api/login", { data: membership })).ok())
  await other.goto(privateLink)
  await other.locator("#project-chat").waitFor()
  const privateBoard = await board(other)
  assert.deepEqual(privateBoard.chats, [])
  assert.equal(privateBoard.leadBotId, null)
  assert.equal(await other.locator(".chat-item").count(), 0)
  assert.equal(await other.locator("#chat-message").inputValue(), "")

  await action("转为工单").last().click()
  const modal = page.locator("#modal")
  await modal.getByText("取消", { exact: true }).click()
  assert.equal((await board(page)).tickets.length, 0)
  await action("新建对话").click()
  assert.equal(await message.inputValue(), "未发送的私人草稿")
  await view.locator(".chat-item").click()
  await action("转为工单").last().click()
  await modal.locator("[name=title]").fill("确认测试设备")
  await modal.locator("[name=description]").fill("记录设备版本")
  await modal.locator("[name=acceptance]").fill("上传清单")
  await modal.getByText("确认创建并分享", { exact: true }).click()
  await page.locator("#ticket-detail").waitFor()
  const shared = await board(other)
  assert.equal(shared.tickets.length, 1)
  assert.equal(shared.tickets[0].title, "确认测试设备")
  assert.equal(shared.tickets[0].description, "记录设备版本")
  assert.equal(shared.tickets[0].acceptance, "上传清单")
  assert.doesNotMatch(JSON.stringify(shared), /私人方案讨论|确认测试设备后再开始发布|未发送的私人草稿|检查个人计划/)
  assert.deepEqual(errors, [])
})
