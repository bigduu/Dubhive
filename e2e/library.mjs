import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("workspace resources open without a project, allow scoped grants and honor revocation", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-library-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME:home, PATH:process.env.PATH, DUBHIVE_HOME:home, DUBHIVE_PORT:"0" },
    stdio:["ignore","pipe","inherit"],
  })
  let browser
  t.after(async () => {
    try { await browser?.close() } finally {
      if (server.kill()) await once(server, "close")
      await rm(home, { recursive:true, force:true })
    }
  })
  const [line] = await once(server.stdout, "data", { signal:AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const errors = []
  const page = await browser.newPage({ viewport:{ width:1280, height:860 } })
  page.setDefaultTimeout(10000)
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data, context=page) {
    const response = await context.request.post(url+"/api/"+path, {data})
    assert.equal(response.status(),200,"POST "+path)
    return response.json()
  }
  await post("setup", { name:"团队管理员", password:crypto.randomUUID() })
  const origin = await post("projects", { name:"研发中心" })
  const target = await post("projects", { name:"发布工作室" })
  const reviewer = { name:"发布访客", password:crypto.randomUUID() }
  const viewer = await post("users",reviewer)
  await post("projects/"+target.id+"/grants", { role:"viewer", subjectType:"user", subjectId:viewer.id })
  const base = "projects/"+origin.id+"/"
  const {code} = await post(base+"pair",{})
  const skills = [{ id:"check", version:"1.0", name:"本地检查" }]
  const mcp = [{ id:"docs", name:"文档检索", tools:["read","search"] }]
  const registration = await fetch(url+"/api/client/register", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({code,name:"测试机器",workspace:"项目目录",harness:"ACP",supportsMcp:true,skills,mcp}),
  })
  assert.equal(registration.status,200)
  const {deviceId,token} = await registration.json()
  const poll = await fetch(url+"/api/client/poll", {
    method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
    body:JSON.stringify({sharedProjects:true,sessions:true,nativeSessions:true}),
  })
  assert.equal(poll.status,200)
  const skill = await post(base+"skills",{name:"发版手册",text:"# 核对发版记录"})
  const agent = await post(base+"bots",{
    name:"发版助手", instructions:"按清单核对", deviceId,
    projectSkills:[{id:skill.id,revision:skill.revision}],
    skills:[{id:"check",version:"1.0"}],mcp:[{id:"docs",tools:mcp[0].tools}],
  })
  const targetBoard = async ()=>(await page.request.get(url+"/api/board?project="+target.id)).json()
  const modal = page.locator("#modal")
  const row = kind => page.locator('.library-item[data-kind="'+kind+'"]')
  const interior = el => el.scrollWidth <= el.clientWidth+1
  const choose = async (scope,name,option)=>{
    await scope.getByRole("combobox",{name,exact:true}).click()
    await scope.getByRole("option",{name:option,exact:true}).click()
  }
  const open = async (view,kind)=>{
    await page.goto(url+"/?view="+view)
    await row(kind).waitFor()
    assert.ok(await page.locator("#topbar").evaluate(interior))
    assert.ok(await page.locator("#page").evaluate(interior))
  }
  const share = async (kind,names)=>{
    await row(kind).click()
    await modal.locator("#library-grant").click()
    const confirm = modal.locator("#library-confirm-grant")
    assert.ok(await confirm.isDisabled())
    const description = await modal.innerText()
    assert.match(description,/隔离会话/)
    assert.match(description,/Git/)
    for(const name of names) assert.ok(description.includes(name),name)
    await choose(modal,"目标项目",target.name)
    const response = page.waitForResponse(r=>r.url()===url+"/api/library/grant")
    await confirm.click()
    assert.equal((await response).status(),200)
    await modal.waitFor({state:"hidden"})
    await row(kind).getByText("+1",{exact:true}).waitFor()
    assert.equal(await row(kind).count(),1)
  }

  await page.goto(url)
  await page.locator("#dock-bots").click()
  await row("bot").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("view"),"agents")
  assert.equal(new URL(page.url()).searchParams.get("project"),null)
  assert.equal(await modal.isVisible(),false)
  await page.locator("#library-create").click()
  await modal.locator(".runtime-group").filter({hasText:"测试机器"}).waitFor()
  await page.keyboard.press("Escape")
  await page.locator("#library-search").fill("不存在的名称")
  await page.getByRole("button",{name:"清除筛选"}).click()
  await row("bot").waitFor()
  await page.locator("#library-search").fill("本地检查")
  assert.equal(await row("bot").count(),1)
  await choose(page,"筛选项目",target.name)
  assert.equal(await row("bot").count(),0)
  await choose(page,"筛选项目",origin.name)
  await share("bot",[agent.name,skill.name,skills[0].name,mcp[0].name,"测试机器"])
  await choose(page,"筛选项目",target.name)
  assert.equal(await row("bot").count(),1)
  const destination = await targetBoard()
  assert.ok(!destination.library)
  const shared = destination.bots.find(b=>b.name===agent.name)
  assert.ok(shared && shared.id!==agent.id)
  await row("bot").click()
  await modal.locator('[data-open-project="'+target.id+'"]').click()
  await page.locator('#agent-detail[data-agent-id="'+shared.id+'"]').waitFor()
  assert.equal(new URL(page.url()).searchParams.get("project"),target.id)
  assert.equal(new URL(page.url()).searchParams.get("agent"),shared.id)
  await open("myAgents","bot")
  await open("runtimes","runtime")
  await share("runtime",["测试机器"])
  await open("librarySkills","skill")
  await share("skill",[skill.name])
  await share("localSkill",[skills[0].name,"测试机器"])
  await open("mcp","mcp")
  await share("mcp",["文档检索","read","search","测试机器"])

  // An independent browser that can only view the destination project.
  const reader = await browser.newPage()
  reader.setDefaultTimeout(9000)
  reader.on("pageerror",error=>errors.push(error.message))
  await post("login",reviewer,reader)
  await reader.goto(url+"/?view=mcp")
  await reader.locator(".library-item").click()
  assert.equal(await reader.locator("#library-grant,#library-create,[data-revoke]").count(),0)
  assert.ok(!(await reader.locator("body").innerText()).includes(origin.name))
  // Target-only managers can return a grant but cannot share it further.
  await post("projects/"+target.id+"/grants", { role:"owner", subjectType:"user", subjectId:viewer.id })
  await reader.goto(url+"/?view=agents")
  await reader.locator(".library-item").click()
  assert.equal(await reader.locator("#library-grant").count(),0)
  await reader.locator("#modal [data-revoke]").click()
  await reader.locator("#library-confirm-revoke").click()
  await reader.locator("#modal").waitFor({state:"hidden"})
  assert.equal((await targetBoard()).bots.length,0)
  await reader.close()

  await row("mcp").click()
  await modal.locator("[data-revoke]").click()
  await modal.locator("#library-confirm-revoke").click()
  await modal.waitFor({state:"hidden"})
  await row("mcp").locator("[data-action=grant]").waitFor()
  const after = await targetBoard()
  const runtime = after.devices.find(d=>!d.revoked && !d.botOnly)
  assert.ok(runtime)
  assert.deepEqual(runtime.mcp,[])
  assert.equal(runtime.skills[0].id,"check")
  assert.ok(after.projectSkills.some(s=>s.name===skill.name))
  // A workspace creation selects the machine before entering the configuration.
  await open("agents","bot")
  await page.locator("#library-create").click()
  await modal.locator(".runtime-group[open] [data-runtime=legacy]").click()
  await modal.locator("#agent-continue").click()
  await modal.locator("input[name=name]").fill("团队新成员")
  await modal.locator("textarea[name=instructions]").fill("按交付规范整理说明")
  await modal.locator("#save-agent").click()
  await modal.locator("#agent-complete").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("project"),origin.id)
  assert.deepEqual(errors,[])
})
