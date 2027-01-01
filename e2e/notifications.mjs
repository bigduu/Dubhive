import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("comment reply, mention and notification navigation from the inbox", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-notices-"))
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
  const admin = { name:"项目负责人", password:crypto.randomUUID() }
  await post("setup",admin)
  const user = { name:"QA 负责人", password:crypto.randomUUID() }
  const {id}=await post("users",user)
  const project=await post("projects",{ name:"桌面端发布" })
  const base="projects/"+project.id+"/"
  await post(base+"grants",{subjectType:"user",subjectId:id,role:"reviewer"})
  const ticket=await post(base+"tickets",{operationId:crypto.randomUUID(),title:"核实新增版本的兼容性"})
  const detail=url+"/?project="+project.id+"&view=ticket&ticket="+ticket.id
  const el=s=>page.locator(s)
  const note=el('#notifications .notice-row[data-kind=mention]')
  const address=url+"/?view=notifications"
  const shoot=async name=>{
    if(process.env.DUBHIVE_TEST_SHOTS) await page.screenshot({path:join(process.env.DUBHIVE_TEST_SHOTS,"notifications-"+name+".png")})
  }
  await page.goto(detail)
  const editor=el("#ticket-comment textarea")
  await editor.fill("@QA")
  await el(".mention-menu").getByText(user.name).click()
  await editor.pressSequentially(" 请复核交付物")
  await el("#post-comment").click()
  await el(".activity-entry .notice-mention").waitFor()
  for(let i=0;i<9;i++)await post(base+"tickets/"+ticket.id+"/comment",{operationId:crypto.randomUUID(),version:1,body:"更新记录 "+i})
  await post("login",user)
  await page.goto(address)
  await note.waitFor()
  assert.equal(await el(".notice-row").count(),1)
  assert.equal(await note.getAttribute("data-unread"),"true")
  await shoot("inbox")
  await note.hover()
  await note.locator('[aria-label="延后提醒"]').click()
  await note.getByText("1 小时后").click()
  await note.waitFor({ state:"hidden" })
  await el(".notice-bar").getByText("已延后").click()
  await note.hover()
  await note.locator('[aria-label="取消延后"]').click()
  await note.waitFor({ state:"hidden" })
  await el(".notice-bar").getByText("收件箱").click()
  await note.locator("a").click()
  await el(".activity-entry .notice-mention").waitFor()
  assert.ok(new URL(page.url()).searchParams.get("activity"))
  await el(".activity-entry").filter({has:el(".notice-mention")}).getByText("回复").click()
  await editor.fill("已复核，见第二轮测试报告。")
  await shoot("reply")
  await el("#post-comment").click()
  await el(".reply-quote").waitFor()
  await el('#rail [data-view="notifications"]').click()
  await el(".notice-row[data-unread=false]").waitFor()
  await note.hover()
  await note.locator('[aria-label="归档"]').click()
  await note.waitFor({state:"hidden"})
  await el(".notice-bar").getByText("已归档").click()
  await note.waitFor()
  await post("login",admin)
  await page.goto(address)
  await el(".notice-row[data-kind=reply]").waitFor()
  await el(".notice-bar").getByText("全部已读").click()
  await el(".notice-row[data-unread=false]").waitFor()
  await el(".notice-bar").getByText("仅未读").click()
  await el(".notice-list").getByText("查看全部通知").click()
  await el(".notice-row[data-unread=false]").waitFor()
  await el(".notice-bar").getByText("已延后").click()
  await el(".notice-list").getByText("没有已延后的通知").waitFor()
  assert.deepEqual(errors,[])
})
