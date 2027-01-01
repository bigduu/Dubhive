import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("squad opt-in, linked child acceptance, native leader summary, manual stop and invalid plans", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-autonomy-ui-"))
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
  const project = await post("projects", { name: "桌面应用" })
  const base = "projects/" + project.id + "/"
  const { code } = await post(base + "pair", {})
  const { token, deviceId } = await post("client/register", { code, name: "Studio", workspace: "交付", harness: "Codex" })
  const agent = await post(base + "bots", { name: "工程师", deviceId, instructions: "按要求交付" })
  const board = async actor => (await actor.request.get(url + "/api/board?project=" + project.id)).json()

  const memberAgent = await post(base+"bots",{name:"设计师",deviceId,instructions:"核对附件"})
  const ticket = await post(base+"tickets",{operationId:"create",title:"菜单显示",acceptance:"可以点击"})
  const go = view=>page.goto(url+"/?project="+project.id+"&view="+view)
  const modal = page.locator("#modal")
  const btn = (area,name)=>area.getByRole("button",{name,exact:true})
  const reference = bot=>({ botId:bot.id, botRevision:bot.revision })
  const squad = await post(base+"collaboration/squads",{
    operationId:crypto.randomUUID(),name:"桌面小队",leader:reference(agent),
    members:[{...reference(memberAgent),role:"核对菜单布局"}],
  })
  const progress = page.locator(".squad-progress")
  const childButton = page.locator(".squad-child").filter({hasText:"核对布局"})
  const native = { sessions:true,nativeSessions:true }
  async function start(parent) {
    await go("ticket&ticket="+parent.id)
    await page.locator("#assign-squad").click()
    await btn(modal,"指派").click()
    assert(await modal.getByRole("radio",{name:"仅队长执行"}).isChecked())
    await modal.getByRole("radio",{name:"队长自动拆单"}).check()
    assert.match(await modal.locator(".squad-scope").innerText(),/授权范围.*1 名成员/)
    assert.match(await modal.locator(".squad-scope").innerText(),/核对菜单布局/)
    await btn(modal,"授权并自动拆单").click()
    await page.locator('[data-phase="planning"]').waitFor()
  }
  async function complete(summary,previous) {
    const send = (action,body)=>post("client/"+action,body,token)
    const {job} = await send("poll",native)
    assert(job)
    if(previous) assert.equal(job.thread.previousId,previous.id)
    const claim = { id:job.id,generation:job.generation,claimId:crypto.randomUUID() }
    await send("start",{...claim,...native})
    const sessionId = previous?.sessionId ?? crypto.randomUUID()
    await send("report",{...claim,sessionId,status:"running",sessionMode:previous?"loaded":"new",resumable:true})
    await send("report",{...claim,sessionId,status:"completed",summary})
    return {id:job.id,sessionId}
  }
  const plan = JSON.stringify({tasks:[{
    botId:memberAgent.id,title:"核对布局",description:"检查菜单",acceptance:"无错位",
  }]})
  await start(ticket)
  const two = JSON.parse(plan)
  two.tasks.push({botId:memberAgent.id,title:"检查点击",description:"依次展开菜单",acceptance:"点击可用"})
  const leader = await complete(JSON.stringify(two))
  await childButton.getByText("核对布局").waitFor()
  assert.match(await progress.innerText(),/等待子单验收/)
  assert.equal(await btn(page,"验收通过").count(),0)
  await complete("布局通过")
  await childButton.getByText("待验收").waitFor()
  await childButton.click()
  await page.locator("#ticket-detail h1").getByText("核对布局").waitFor()
  await page.locator(".ticket-family").getByText(/由「桌面小队」拆分/).waitFor()
  await btn(page,"验收通过").click()
  await page.locator("#ticket-detail .issue-labels").getByText("已验收").waitFor()
  await page.locator(".ticket-family .related-ticket").click()
  await page.locator('[data-phase="waiting"]').waitFor()
  assert.match(await progress.innerText(),/1 \/ 2 已验收/)
  const second = page.locator(".squad-child").filter({hasText:"检查点击"})
  await complete("所有菜单均可点击")
  await second.getByText("待验收").waitFor()
  assert.equal((await post("client/poll",native,token)).job,null)
  await second.click()
  await btn(page,"验收通过").click()
  await page.locator("#ticket-detail .issue-labels").getByText("已验收").waitFor()
  await page.locator(".ticket-family .related-ticket").click()
  await page.locator('[data-phase="summarizing"]').waitFor()
  assert.match(await progress.innerText(),/2 \/ 2 已验收/)
  await complete("汇总通过",leader)
  await progress.getByText("汇总待验收").waitFor()
  await btn(page,"验收通过").click()
  await progress.getByText("小队交付已验收").waitFor()
  const state = await board(page)
  assert.equal(state.tickets.filter(t=>t.status==="accepted").length,3)
  assert.equal(state.assignments.at(-1).squad.id,squad.id)
  const next = title=>post(base+"tickets",{operationId:crypto.randomUUID(),title,acceptance:"核对"})
  await start(await next("人工中止"))
  await complete(plan)
  await page.locator("#squad-stop").click()
  await btn(modal,"确认停止汇总").click()
  await progress.getByText(/已由人工停止/).waitFor()
  assert.equal(await btn(page,"验收通过").count(),0)
  await page.locator("#ticket-detail [name=note]").fill("改为人工安排")
  await btn(page,"退回返工").click()
  await page.locator("#assign-squad").waitFor()
  await start(await next("异常计划"))
  await complete("无效计划")
  await progress.getByText(/JSON/).waitFor()
  assert.equal(await btn(page,"验收通过").count(),0)
  const codePair=await post(base+"pair",{})
  const git=await post("client/register",{code:codePair.code,name:"开发机",workspace:"代码",harness:"Codex",
    git:{repository:"source",base:"a".repeat(40)}})
  const dev=await post(base+"bots",{name:"代码工程师",deviceId:git.deviceId,instructions:"写入文件"})
  const flow=await post(base+"workflows",{operationId:"publish",name:"开发流程",steps:[{name:"写入",mode:"write",...reference(dev)}]})
  const repoTicket=await next("工作流授权")
  await go("ticket&ticket="+repoTicket.id)
  await page.locator("#assign-squad").click()
  await btn(modal,"指派").click()
  await modal.getByRole("radio",{name:"队长自动拆单"}).check()
  const opt=modal.locator("[name=gitWorkflow]")
  assert.equal(await opt.inputValue(),"")
  await opt.selectOption(flow.id)
  await modal.locator(".dispatch-plan").getByText("代码工程师",{exact:true}).waitFor()
  await btn(modal,"授权并自动拆单").click()
  await progress.waitFor()
  await complete(JSON.stringify({tasks:[{workflowId:flow.id,title:"修改菜单",acceptance:"检查提交"}]}))
  await page.locator(".squad-child").filter({hasText:"修改菜单"}).click()
  await page.getByText(/本轮授权工作流/).first().waitFor()
  await post(base+"bots",{...memberAgent,instructions:"调整布局说明"})
  const stale = await next("更新授权")
  await go("ticket&ticket="+stale.id)
  await page.locator("#assign-squad").click()
  await btn(modal,"指派").click()
  assert(await modal.getByRole("radio",{name:"队长自动拆单"}).isDisabled())
  assert(await modal.getByRole("radio",{name:"仅队长执行"}).isChecked())
  assert.match(await modal.innerText(),/核对小队配置/)
  assert.deepEqual(errors,[])
})
