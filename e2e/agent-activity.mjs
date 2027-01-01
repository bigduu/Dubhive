import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("workspace agent history follows visible bindings and project detail scopes", { timeout: 120000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-agent-sharing-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data, token) {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "Owner", password: crypto.randomUUID() })
  const op = (path,data={}) => post(path,{operationId:crypto.randomUUID(),...data})

  const hub=url+"/?view=agents"
  const row=p=>p.locator(".library-item[data-kind=bot]")
  const user={name:"协作者",password:crypto.randomUUID()}
  await post("users",user)
  const {code}=await op("library/pair")
  const {token,deviceId}=await post("client/register",{code,name:"共享运行时",workspace:"私人目录",harness:"ACP"})
  const native={sessions:true,nativeSessions:true,sharedProjects:true}
  await post("client/poll",native,token)
  const agent=await op("library/bots",{deviceId,name:"文案编辑",description:"核对发布文档和工单内容。",workspaceShared:true,
    instructions:"检查内容是否适合目标读者，保留已核实的产品名称和版本。"})
  const el=s=>page.locator(s)
  async function capture(p,name) {
    if (process.env.DUBHIVE_TEST_SHOTS) await p.screenshot({path:join(process.env.DUBHIVE_TEST_SHOTS,name+".png")})
  }
  await page.goto(hub)
  await row(page).click()
  await el("#agent-detail").getByText(/私人对话/).waitFor()
  const detail=page.url()
  assert.equal(new URL(detail).searchParams.get("agent"),agent.id)
  assert.ok(!new URL(detail).searchParams.has("project"))
  await capture(page,"workspace-empty")
  const project=await post("projects",{name:"发布组"})
  const grant=await op("library/grant",{resourceId:agent.id,targetId:project.id,revision:agent.revision})
  const dispatch=async (path,title,botId) => {
    const t=await op(path+"/tickets",{title,acceptance:"检查说明"})
    await op(path+"/tickets/"+t.id+"/dispatch",{version:t.version,botId,botRevision:1})
    return t
  }
  const issue=await dispatch("workspace","校对常见问题",agent.id)
  const {job}=await post("client/poll",native,token)
  const claim={id:job.id,generation:job.generation,bindingId:job.bindingId,claimId:crypto.randomUUID()}
  await post("client/start",{...claim,...native},token)
  const binding={...claim,sessionId:"private-session"}
  await post("client/report",{...binding,status:"running",sessionMode:"new",resumable:true},token)
  await post("client/report",{...binding,status:"completed",summary:"说明已校对"},token)
  await dispatch("projects/"+project.id,"内部发布手册",grant.id)
  await page.reload()
  await el(".agent-current-row").getByText("内部发布手册").waitFor()
  assert.equal(await el(".agent-job").count(),2)
  await capture(page,"workspace-detail")
  await el(".agent-main .agent-part").filter({hasText:"工作指令"}).getByRole("button",{name:"编辑"}).click()
  await el("#modal [name=instructions]:focus").waitFor()
  await page.keyboard.press("Escape")
  await el(".agent-main .agent-part").filter({hasText:"Skills"}).getByRole("button",{name:"管理"}).click()
  await el("#modal .project-grants:focus").waitFor()
  await capture(page,"workspace-settings")
  await page.keyboard.press("Escape")
  await el(".agent-tab[value=runs]").click()
  await capture(page,"workspace-runs")
  await el('[data-agent-run="'+job.id+'"]').click()
  await el("#thread-panel").getByText("说明已校对").waitFor()
  await el("#return-ticket").click()
  await el("#agent-detail").waitFor()
  await el("[data-open-project]").click()
  await el('#agent-detail[data-agent-id="'+grant.id+'"]').waitFor()
  assert.equal(await el(".agent-job").count(),1)
  assert.doesNotMatch(await el("#agent-detail").innerText(),/校对常见问题/)
  await capture(page,"project-detail")
  await page.goBack()
  await el(".workspace-agent").waitFor()
  assert.equal(page.url(),detail)
  await el("#workspace-agent-back").click()
  await row(page).waitFor()
  const peer=await browser.newPage()
  peer.on("pageerror",e=>errors.push(e.message))
  assert.ok((await peer.request.post(url+"/api/login",{data:user})).ok())
  await peer.goto(detail)
  const profile=peer.locator("#agent-detail")
  await profile.getByText("校对常见问题").waitFor()
  await capture(peer,"workspace-peer")
  assert.doesNotMatch(await profile.innerText(),/发布组|内部发布手册|目标读者|私人目录/)
  const res=await peer.request.get(url+"/api/board?scope=workspace&library=1&agent="+agent.id)
  const account=(await res.json()).library
  const [entry]=account.items.filter(i=>i.resourceId===agent.id)
  assert.deepEqual(entry.activity.map(r=>r.ticketId),[issue.id])
  assert.doesNotMatch(JSON.stringify(entry.activity),/private-session|说明已校对|prompt|sessionId|bindingId/)
  assert.deepEqual(errors,[])
})
