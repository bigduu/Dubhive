import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("dispatch to workspace agents, continue a session, configure Triage and override inherited routing", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-dispatch-ui-"))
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
  const command = (path,data={}) => post(path,{operationId:crypto.randomUUID(),...data})
  const board = async (p = page, project = null) => {
    const res = await p.request.get(url + "/api/board?" + (project ? "project="+project.id : "scope=workspace"))
    assert.ok(res.ok(), await res.text())
    return res.json()
  }
  const {code} = await command("library/pair")
  const {token,deviceId} = await post("client/register",{code,name:"工作站",workspace:home,harness:"Bamboo"})
  const client = (action,data) => post("client/"+action,data,token)
  const native = {sharedProjects:true,sessions:true,nativeSessions:true}
  await client("poll",native)
  const bot = (name,workspaceShared) => command("library/bots",
    {name,deviceId,instructions:"仅运行时可见 · "+name,workspaceShared})
  const own = await bot("个人助手",false)
  const shared = await bot("交付助手",true)
  const router = await bot("分流助手",true)
  const peer = await browser.newPage()
  peer.setDefaultTimeout(10000)
  peer.on("pageerror",error=>errors.push(error.message))
  assert.ok((await peer.request.post(url+"/api/login",{data:membership})).ok())
  const peerBoard = await board(peer)
  assert.deepEqual(peerBoard.projects,[])
  assert.deepEqual(peerBoard.bots.map(b=>b.id).sort(), [shared.id,router.id].sort())
  assert.ok(peerBoard.bots.every(b=>!b.instructions))

  const modal = page.locator("#modal")
  const field = key => modal.locator("[name="+key+"]")
  const select = async (container,label,name) => {
    await container.getByRole("combobox",{name:label,exact:true}).click()
    await container.getByRole("option",{name,exact:true}).click()
  }
  const open = (p,ticket) => p.goto(url+"/?scope=workspace&view=ticket&ticket="+ticket.id)
  const compose = async (title,selection) => {
    await page.locator("#compose").click()
    await modal.getByText("工作空间所有成员可见").waitFor()
    await field("title").fill(title)
    await field("acceptance").fill("说明验证结果")
    if (selection) {
      await field("assigneeId").selectOption(selection)
      const save = modal.locator("#save-ticket")
      assert.ok(await save.isDisabled())
      await modal.locator("#confirm-create-dispatch").check()
      assert.ok(await save.isEnabled())
    }
    const receipt = page.waitForResponse(url+"/api/workspace/tickets")
    await modal.locator("#save-ticket").click()
    const response = await receipt
    assert.ok(response.ok(),await response.text())
    await modal.waitFor({state:"hidden"})
    return response.json()
  }
  // Exercise Client protocol receipts, without launching an external model.
  async function execute(summary,sessionMode="new") {
    const {job} = await client("poll",native)
    assert.ok(job?.bindingId && job.bindingId !== deviceId)
    const claim = {id:job.id,generation:job.generation,bindingId:job.bindingId,claimId:crypto.randomUUID()}
    await client("start",{...claim,...native})
    const binding = {...claim,sessionId:"session-"+job.thread.id}
    await client("report",{...binding,status:"running",sessionMode,...(job.nativeSessions && {resumable:true})})
    await client("report",{...binding,status:"completed",summary})
    return job
  }

  await page.goto(url+"/?view=issues")
  const privateRun = await compose("核对缺失的列","bot:"+own.id)
  await open(page,privateRun)
  await page.locator(".issue-side").getByRole("button",{name:"个人助手",exact:true}).click()
  await modal.getByText("智能体详情",{exact:true}).waitFor()
  assert.doesNotMatch(await modal.innerText(),/仅运行时可见/)
  await page.keyboard.press("Escape")
  const first = await execute("缺失列已补充")
  await page.locator("#open-continue").click()
  await page.locator("#thread-panel [name=instruction]").fill("核对索引")
  await page.locator("#continue-thread").click()
  await page.locator("#thread-panel").getByText("核对索引",{exact:true}).waitFor()
  const second = await execute("索引已核对","resumed")
  assert.equal(first.thread.id,second.thread.id)
  await page.locator("#thread-panel").getByText("索引已核对",{exact:true}).waitFor()
  assert.equal(new URL(page.url()).searchParams.has("scope"),false)
  assert.equal(new URL(page.url()).searchParams.get("ticket"),privateRun.id)
  await open(peer,privateRun)
  await peer.locator("#ticket-sessions").click()
  assert.equal(await peer.locator("#continue-thread").count(),0)
  assert.equal(await peer.locator("#open-continue").isVisible(),false)
  await peer.locator("#compose").click()
  await peer.locator("#modal").getByText("工作空间所有成员可见").waitFor()
  const peerOwner = peer.locator("#modal [name=assigneeId]")
  assert.equal(await peerOwner.locator('option[value="bot:'+own.id+'"]').count(),0)
  await peerOwner.selectOption("bot:"+shared.id)
  assert.doesNotMatch(await peer.locator("#create-dispatch-plan").innerText(),/仅运行时可见/)
  await peer.keyboard.press("Escape")
  await page.locator("#ticket-summary").click()
  await page.locator('[value="accept"]').click()
  await page.locator(".issue-labels .accepted").waitFor()

  const flow = await command("workspace/workflows",{ name:"发布交接",steps:["整理","核对"].map(name=>({
    name,botId:shared.id,botRevision:shared.revision,instructions:"核对发布说明"})) })
  await command("workspace/workflows/default",{ revision:0,defaultId:flow.id })
  await page.goto(url+"/?view=issues")
  const run = await compose("工作流直接派工","workflow:"+flow.id)
  await open(page,run)
  await page.locator("#issue-workflow").getByText(flow.name).waitFor()
  await execute("整理完成")
  await execute("核对通过")
  await page.locator('[value="accept"]').click()
  await page.locator(".issue-labels .accepted").waitFor()

  const manual = await command("workspace/tickets",{title:"定时派工",acceptance:"检查发版说明"})
  await open(page,manual)
  const detail = page.locator("#ticket-detail")
  await page.locator("#issue-workflow").click()
  await modal.locator(".project-plan").getByText(/发布交接/).waitFor()
  assert.equal(await modal.locator("#workflow-settings").count(),0)
  await page.keyboard.press("Escape")
  const workflowSelect = detail.locator("[name=workflowId]")
  assert.equal(await workflowSelect.inputValue(),flow.id)
  assert.match(await workflowSelect.locator("option:checked").innerText(),/工作空间默认/)
  await workflowSelect.selectOption("")
  await detail.locator("[name=botId]").selectOption(shared.id)
  assert.equal(await detail.locator("[name=overview],#ticket-wait").count(),0)
  await detail.locator("[name=scheduled]").check()
  await detail.locator("[name=runAt]").fill("2099-09-01T10:00")
  await detail.locator("#dispatch").click()
  await detail.locator('[value="cancel"]').click()
  await detail.locator("#dispatch").waitFor()
  assert.equal((await board()).tickets.find(t=>t.id===manual.id).status,"backlog")

  const triage = url+"/?view=triage"
  await page.goto(triage)
  await page.locator("#triage-configure").click()
  await modal.getByText(/工作空间.*Triage Agent/).waitFor()
  await select(modal,"分配方式","仅建议")
  assert.equal(await field("botId").locator('option[value="'+own.id+'"]').count(),0)
  await select(modal,"分配智能体",router.name+" · v"+router.revision)
  await modal.locator('[data-target-kind="member"][data-target-id="'+member.id+'"] input').check()
  await modal.locator("#save-triage-settings").click()
  await modal.waitFor({state:"hidden"})
  assert.equal((await board()).triageSettings.mode,"suggest")
  const pending = await compose("确认交付时间")
  const row = page.locator('[data-triage="'+pending.id+'"]')
  await row.locator('[data-routing-status="queued"]').waitFor()
  await execute(JSON.stringify({choice:"T1",reason:"负责发布日程"}))
  await row.locator('[data-routing-action="apply"]').click()
  await modal.locator("#confirm-routing").click()
  await row.waitFor({state:"hidden"})
  assert.equal((await board()).tickets.find(t=>t.id===pending.id).assigneeId,member.id)

  const project = await post("projects",{name:"桌面客户端"})
  const blocked = (await board(page,project)).triageSettings
  assert.equal(blocked.inherited,true)
  assert.equal(blocked.mode,"off")
  assert.ok(blocked.problem)
  await post("projects/"+project.id+"/grants",{subjectType:"user",subjectId:member.id,role:"dispatcher"})
  await command("library/grant",{resourceId:router.id,revision:router.revision,targetId:project.id})
  assert.equal((await board(page,project)).triageSettings.mode,"suggest")
  await page.goto(triage)
  await select(page,"筛选项目",project.name)
  const configure = page.locator("#triage-configure")
  const override = async mode => {
    await configure.click()
    await select(modal,"分配方式",mode)
    await modal.locator("#save-triage-settings").click()
    await modal.waitFor({state:"hidden"})
    return (await board(page,project)).triageSettings
  }
  assert.equal((await board(page,project)).triageSettings.inherited,true)
  const local = await override("关闭")
  assert.equal(local.mode,"off")
  assert.ok(!local.inherited)
  assert.equal((await board()).triageSettings.mode,"suggest")
  const inherited = await override("跟随工作空间")
  assert.equal(inherited.inherited,true)
  assert.equal(inherited.mode,"suggest")
  const {revision}=(await board()).triageSettings
  await command("workspace/tickets/triage-settings",{mode:"auto",revision,botId:router.id,botRevision:router.revision,
    targets:[{kind:"project",id:project.id,hint:"桌面问题"},{kind:"member",id:member.id}]})
  await page.goto(triage)
  const proposed=await compose("桌面输入异常")
  await execute(JSON.stringify({choice:"T1",reason:"桌面问题"}))
  const proposal=page.locator('[data-triage="'+proposed.id+'"]')
  await proposal.locator('[data-routing-action="apply"]').click()
  assert.equal(await field("projectId").inputValue(),project.id)
  await field("triage").check()
  await modal.locator("#confirm-routing").click()
  await modal.waitFor({state:"hidden"})
  const moved=await board(page,project)
  assert.equal(moved.tickets.find(t=>t.id===proposed.id).number,proposed.number)
  assert.equal(moved.routing[proposed.id].status,"queued")
  assert.deepEqual(errors,[])
})
