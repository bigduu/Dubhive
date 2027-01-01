import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("workspace agents open without projects and consent does not change independent project grants", { timeout: 120000 }, async t => {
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
  const recipient=await post("users",user)
  const {code}=await op("library/pair")
  const {token,deviceId}=await post("client/register",{code,name:"共享运行时",workspace:"私人目录",harness:"ACP"})
  await post("client/poll",{sessions:true,nativeSessions:true,sharedProjects:true},token)
  const agent=await op("library/bots",{deviceId,name:"编辑助手",description:"核对发版文档",workspaceShared:true,instructions:"仅所有者可见的内部指令"})

  const peer=await browser.newPage()
  peer.setDefaultTimeout(8000)
  peer.on("pageerror",error=>errors.push(error.message))
  assert.ok((await peer.request.post(url+"/api/login",{data:user})).ok())
  await peer.goto(hub)
  assert.match(await row(peer).innerText(),/工作空间/)
  assert.match(await row(peer).innerText(),/在线/)
  await row(peer).click()
  const preview=peer.locator("#modal")
  const profile=peer.locator("#agent-detail")
  assert.match(await profile.innerText(),/核对发版文档/)
  assert.match(await profile.innerText(),/Owner/)
  assert.doesNotMatch(await profile.innerText(),/私人目录|内部指令|工作指令|尚未授权|模型/)
  assert.equal(await peer.locator("#profile-edit,#profile-grant").count(),0)
  await peer.locator("#profile-create-ticket").click()
  await preview.locator("#save-ticket").waitFor()
  assert.equal(await preview.locator("select[name=assigneeId]").inputValue(),"bot:"+agent.id)
  await peer.keyboard.press("Escape")
  await peer.goto(url+"/?view=myAgents")
  await peer.locator("#library-create").waitFor()
  assert.equal(await row(peer).count(),0)

  const project=await post("projects",{name:"发布组"})
  const grant=await op("library/grant",{resourceId:agent.id,targetId:project.id,revision:agent.revision})
  await peer.goto(hub)
  await row(peer).click()
  await peer.locator("#profile-create-ticket").waitFor()
  assert.doesNotMatch(await profile.innerText(),/发布组/)
  await page.goto(hub)
  await row(page).click()
  const modal=page.locator("#modal")
  await page.locator("#agent-grants").click()
  const toggle=async enabled=>{
    await modal.locator("#library-edit").click()
    await modal.locator("input[name=workspaceShared]").setChecked(enabled)
    const saved=page.waitForResponse(r=>r.url()===url+"/api/library/bots")
    await modal.locator("#save-agent").click()
    const response=await saved
    assert.equal(response.status(),200,await response.text())
    const result=await response.json()
    assert.equal(result.revision,agent.revision)
    assert.equal(result.workspaceShared,enabled)
    await modal.locator("#library-edit").waitFor()
    assert.match(await modal.innerText(),/发布组/)
    assert.equal(await modal.locator("[data-revoke]").getAttribute("data-revoke"),grant.id)
  }
  await toggle(false)
  await profile.waitFor({state:"hidden"})
  await peer.getByText("智能体不可用",{exact:true}).waitFor()
  await peer.locator("#workspace-agent-back").click()
  await toggle(true)
  await row(peer).waitFor()
  assert.match(await row(peer).innerText(),/编辑助手/)
  await modal.locator("#library-edit").click()
  await modal.locator("input[name=allowChat]").check()
  await modal.locator("#save-agent").click()
  await modal.locator("#library-chat").waitFor()
  await peer.reload()
  await row(peer).click()
  await peer.locator("#profile-chat").click()
  await peer.locator("#chat-message").waitFor()
  assert.match(await peer.locator("#project-chat").innerText(),/编辑助手/)
  assert.equal(new URL(peer.url()).searchParams.has("project"),false)
  await page.goto(url+"/?view=runtimes")
  await page.locator(".library-item[data-kind=runtime]").first().click()
  await modal.locator("#library-member-use").click()
  await modal.locator(".triage-picker-trigger").click()
  await page.getByRole("option",{name:recipient.name}).click()
  await modal.locator("button[type=submit]").click()
  await modal.getByText("撤销使用权").waitFor()
  await peer.goto(url+"/?view=runtimes")
  const borrowed=peer.locator(".library-item[data-kind=runtime]")
  assert.match(await borrowed.innerText(),/已获使用权/)
  await borrowed.click()
  assert.equal(await preview.locator("#library-grant,#library-member-use,#library-disconnect").count(),0)
  assert.doesNotMatch(await preview.innerText(),/私人目录/)
  await preview.locator("#library-bot").click()
  await preview.locator("#save-agent").waitFor()
  assert.equal(await preview.locator("input[name=workspaceShared]").isVisible(),false)
  assert.deepEqual(errors,[])
})
