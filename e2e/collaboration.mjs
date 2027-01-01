import { pick } from "./helpers/picker.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("mention an agent, run a saved action and send the ticket to a squad leader", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-assist-ui-"))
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
  const { code } = await post(base + "pair", {})
  const { token, deviceId } = await post("client/register", { code, name: "Studio", workspace: "交付", harness: "Codex" })
  const agent = await post(base + "bots", { name: "工程师", deviceId, instructions: "按要求交付" })
  const board = async actor => (await actor.request.get(url + "/api/board?project=" + project.id)).json()

  const memberAgent = await post(base+"bots",{name:"设计师",deviceId,instructions:"核对附件"})
  const ticket = await post(base+"tickets",{operationId:"create",title:"菜单显示",acceptance:"可以点击"})
  const go = view=>page.goto(url+"/?project="+project.id+"&view="+view)
  const modal = page.locator("#modal")
  const btn = (scope,name)=>scope.getByRole("button",{name,exact:true})
  const complete = async summary=>{
    const send = (action,body)=>post("client/"+action,body,token)
    const native={sessions:true,nativeSessions:true}
    const {job}=await send("poll",native)
    assert(job)
    const claim={id:job.id,generation:job.generation,claimId:crypto.randomUUID()}
    await send("start",{...claim,...native})
    const run={...claim,sessionId:crypto.randomUUID()}
    await send("report",{...run,status:"running",sessionMode:"new",resumable:true})
    await send("report",{...run,status:"completed",summary})
    return job
  }
  await go("bots")
  await page.locator("#agent-squads").click()
  await btn(modal,"新建小队").click()
  await modal.locator('[name=name]').fill("产品小队")
  await pick(modal,"队长","工程师 · Studio")
  await modal.getByLabel("选择 设计师").check()
  await modal.getByLabel("设计师 的职责").fill("检查菜单布局")
  await btn(modal,"创建小队").click()
  await modal.getByText("产品小队",{exact:true}).waitFor()
  await page.keyboard.press("Escape")
  await page.locator("#agent-actions").click()
  await btn(modal,"新建快捷操作").click()
  await modal.locator('[name=name]').fill("验收清单")
  await pick(modal,"执行者","工程师 · 智能体 · Studio")
  await modal.locator('[name=prompt]').fill("列出验收清单")
  await btn(modal,"创建操作").click()
  await modal.getByText("验收清单",{exact:true}).waitFor()
  await page.keyboard.press("Escape")
  await go("ticket&ticket="+ticket.id)
  const composer=page.getByLabel("工单评论")
  await composer.fill("@设计")
  await page.locator(".mention-menu").getByRole("button",{name:/设计师/}).click()
  await composer.pressSequentially("给些建议")
  await btn(page,"发送并邀请").click()
  await page.getByText("协助排队中").waitFor()
  assert((await complete("菜单需要对齐")).prompt.includes("给些建议"))
  await page.getByText("菜单需要对齐",{exact:true}).waitFor()
  await page.locator("#ticket-actions-list").click()
  await btn(modal,"执行").click()
  await btn(modal,"执行并公开回复").click()
  await page.getByText("协助排队中").waitFor()
  assert((await complete("两条清单")).prompt.includes("列出验收清单"))
  await page.getByText("两条清单",{exact:true}).waitFor()
  const state=await board(page)
  assert.equal(state.assignments.length,0)
  assert.equal(state.chats.length,0)
  assert.equal(state.tickets[0].version,ticket.version)
  await page.locator("#assign-squad").click()
  await btn(modal,"指派").click()
  await btn(modal,"确认指派").click()
  await page.locator("#ticket-squad").click()
  await btn(modal,"邀请协助").click()
  assert.equal(await composer.inputValue(),"@设计师 ")
  assert.equal((await board(page)).assignments[0].squad.members[0].botId,memberAgent.id)
  assert.deepEqual(errors,[])
})
