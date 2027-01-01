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
  const modal = page.locator("#modal")
  const row = kind => page.locator('.library-item[data-kind="'+kind+'"]')
  const library = async ()=>(await (await page.request.get(url+"/api/board?library=1")).json()).library
  const save = async (endpoint,button)=>{
    const response = page.waitForResponse(r=>r.url()===url+"/api/library/"+endpoint)
    await button.click()
    const result = await response
    assert.equal(result.status(),200,endpoint)
    return result.json()
  }
  await page.goto(url)
  await page.locator("#dock-bots").click()
  await page.locator("#library-create").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("view"),"agents")
  assert.equal(new URL(page.url()).searchParams.get("project"),null)
  assert.equal(await modal.isVisible(),false)
  await page.locator("#library-create").click()
  await modal.locator("#agent-draft").waitFor()
  await page.keyboard.press("Escape")

  await page.goto(url+"/?view=runtimes")
  await page.locator("#library-create").waitFor()
  assert.equal(await page.getByRole("button",{name:"连接设备",exact:true}).count(),1)
  assert.match(await page.locator(".lib-intro").innerText(),/Client.*Bamboo.*Codex/s)
  await page.locator("#library-cli").click()
  assert.match(await modal.innerText(),/--config/)
  assert.match(await modal.innerText(),/不会自动授权给项目/)
  await page.keyboard.press("Escape")
  await page.locator("#library-create").click()
  const {code} = await save("pair",modal.locator("button[type=submit]"))
  await modal.locator("#connect-command").waitFor()
  const skills = [{ id:"check", version:"1.0", name:"本地检查" }]
  const mcp = [{ id:"docs", name:"文档检索", tools:["read","search"] }]
  const inventory = { defaultHarnessId:"codex",harnesses:[{id:"codex",name:"Codex",status:"ready",supportsMcp:true}] }
  const registration = await fetch(url+"/api/client/register", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({code,name:"测试机器",workspace:"工作空间目录",harness:"Codex",...inventory,skills,mcp}),
  })
  assert.equal(registration.status,200)
  const {deviceId,token} = await registration.json()
  const poll = (harnesses=inventory.harnesses) => fetch(url+"/api/client/poll", {
    method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
    body:JSON.stringify({...inventory,harnesses,sharedProjects:true,sessions:true,nativeSessions:true,supportsRefresh:true}),
  })
  assert.equal((await poll()).status,200)
  await modal.locator("#paired-runtime").click()
  await modal.locator("#library-disconnect").waitFor()
  assert.equal(await modal.locator("#library-grant").count(),0)
  await save("devices/"+deviceId+"/refresh",modal.getByRole("button",{name:"重新发现执行端"}))
  await modal.getByText("等待 Client 空闲时刷新。").waitFor()
  await page.keyboard.press("Escape")

  await page.goto(url+"/?view=librarySkills")
  await page.locator("#library-create").click()
  await modal.locator("input[name=name]").fill("发版手册")
  await modal.locator("textarea[name=text]").fill("# 核对发版记录")
  const skill = await save("skills",modal.locator("button[type=submit]"))
  await modal.locator("#library-edit").waitFor()
  assert.match(await modal.innerText(),/尚未授权/)
  await page.keyboard.press("Escape")

  await page.goto(url+"/?view=agents")
  await page.locator("#library-create").click()
  await modal.locator(".runtime-group[open] [data-runtime=codex]").click()
  await modal.locator("#agent-continue").click()
  await modal.locator("input[name=name]").fill("发版助手")
  await modal.locator("textarea[name=instructions]").fill("按清单核对")
  for (const name of ["projectSkill","skill","mcp"]) await modal.locator("input[name="+name+"]").check()
  const agent = await save("bots",modal.locator("#save-agent"))
  await modal.locator("#agent-next-grant").click()
  await modal.locator("#library-edit").waitFor()
  assert.match(await modal.innerText(),/尚未授权/)
  assert.equal(new URL(page.url()).searchParams.get("project"),null)
  const before = await library()
  assert.equal(before.managers.length,0)
  assert.equal(before.items.length,5)
  assert.ok(before.items.every(item=>item.projectId===null && item.canEdit && !item.grants.length))
  assert.equal(new Set(before.items.map(item=>item.resourceId)).size,5)
  assert.equal(before.bots[0].deviceId,deviceId)

  const other = await post("projects", { name:"研发中心" })
  const target = await post("projects", { name:"发布工作室" })
  const reviewer = { name:"发布访客", password:crypto.randomUUID() }
  const viewer = await post("users",reviewer)
  await post("projects/"+target.id+"/grants", { role:"viewer", subjectType:"user", subjectId:viewer.id })
  const projectBoard = async project=>(await page.request.get(url+"/api/board?project="+project.id)).json()
  assert.equal((await projectBoard(target)).bots.length,0)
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
  const share = async (kind,names,project=target)=>{
    await row(kind).click()
    await page.locator(kind==="bot" ? "#profile-grant" : "#modal #library-grant").click()
    const confirm = modal.locator("#library-confirm-grant")
    assert.ok(await confirm.isDisabled())
    const description = await modal.innerText()
    assert.match(description,/隔离会话/)
    assert.match(description,/Git/)
    for(const name of names) assert.ok(description.includes(name),name)
    await choose(modal,"目标项目",project.name)
    const response = page.waitForResponse(r=>r.url()===url+"/api/library/grant")
    await confirm.click()
    assert.equal((await response).status(),200)
    await modal.waitFor({state:"hidden"})
    if (kind==="bot") await page.locator("#workspace-agent-back").click()
    await row(kind).getByText(project===target ? target.name : "+1",{exact:true}).waitFor()
    assert.equal(await row(kind).count(),1)
  }

  await open("agents","bot")
  await page.locator("#library-search").fill("不存在的名称")
  await page.getByRole("button",{name:"清除筛选"}).click()
  await row("bot").waitFor()
  await page.locator("#library-search").fill("本地检查")
  assert.equal(await row("bot").count(),1)
  await choose(page,"筛选项目",target.name)
  assert.equal(await row("bot").count(),0)
  await choose(page,"筛选项目","全部项目")
  await share("bot",[agent.name,skill.name,skills[0].name,mcp[0].name,"测试机器"])
  await choose(page,"筛选项目",target.name)
  assert.equal(await row("bot").count(),1)
  const destination = await projectBoard(target)
  assert.ok(!destination.library)
  const shared = destination.bots.find(b=>b.name===agent.name)
  assert.ok(shared && shared.id!==agent.id)
  await row("bot").click()
  await page.locator('#agent-detail [data-open-project="'+target.id+'"]').click()
  await page.locator('#agent-detail[data-agent-id="'+shared.id+'"]').waitFor()
  assert.equal(new URL(page.url()).searchParams.get("project"),target.id)
  assert.equal(new URL(page.url()).searchParams.get("agent"),shared.id)
  await open("myAgents","bot")
  await open("mcp","mcp")
  await row("mcp").click()
  assert.equal(await modal.locator("#library-grant").count(),0)
  await modal.locator("#library-prerequisite").waitFor()
  await open("runtimes","runtime")
  assert.match(await row("runtime").innerText(),/Codex/)
  await share("runtime",["测试机器"])
  await open("librarySkills","skill")
  await share("skill",[skill.name])
  await share("localSkill",[skills[0].name,"测试机器"])
  await open("mcp","mcp")
  await share("mcp",["文档检索","read","search","测试机器"])

  await page.goto(url+"/?view=skills&project="+target.id)
  await page.getByRole("button",{name:"工作空间授权",exact:true}).click()
  const copies=page.locator(".skill-row").filter({hasText:skill.name})
  assert.equal(await copies.count(),2)
  await copies.filter({hasText:"专用"}).click()
  await page.locator("#skill-detail").getByText("智能体专用",{exact:true}).waitFor()
  assert.equal(await page.locator("#use-skill,#edit-skill").count(),0)
  await page.locator("#skill-back").click()
  await copies.filter({hasText:"固定版本"}).click()
  await page.locator("#skill-detail").getByText("工作空间授权",{exact:true}).waitFor()
  assert.equal(await page.locator("#edit-skill").count(),0)
  await page.locator("#skill-back").click()
  await page.locator(".skill-row").first().waitFor()
  await page.goto(url+"/?view=cli&project="+target.id)
  await page.locator("#cli-runtimes").click()
  await row("runtime").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("project"),null)

  // An independent browser that can only view the destination project.
  const reader = await browser.newPage()
  reader.setDefaultTimeout(9000)
  reader.on("pageerror",error=>errors.push(error.message))
  await post("login",reviewer,reader)
  await reader.goto(url+"/?view=mcp")
  await reader.locator(".library-item").click()
  assert.equal(await reader.locator("#library-grant,#library-edit,[data-revoke]").count(),0)
  assert.ok(!(await reader.locator("body").innerText()).includes(other.name))
  // Target-only managers can return a grant but cannot share it further.
  await post("projects/"+target.id+"/grants", { role:"owner", subjectType:"user", subjectId:viewer.id })
  await reader.goto(url+"/?view=agents")
  await reader.locator(".library-item").click()
  assert.equal(await reader.locator("#library-grant").count(),0)
  await reader.locator("#agent-grants").click()
  await reader.locator("#modal [data-revoke]").click()
  await reader.locator("#library-confirm-revoke").click()
  await reader.locator("#modal").waitFor({state:"hidden"})
  assert.equal((await projectBoard(target)).bots.length,0)
  await reader.close()

  await open("mcp","mcp")
  await row("mcp").click()
  await modal.locator("[data-revoke]").click()
  await modal.locator("#library-confirm-revoke").click()
  await modal.waitFor({state:"hidden"})
  await row("mcp").locator("[data-action=grant]").waitFor()
  const after = await projectBoard(target)
  const runtime = after.devices.find(d=>!d.revoked && !d.botOnly)
  assert.ok(runtime)
  assert.deepEqual(runtime.mcp,[])
  assert.equal(runtime.skills[0].id,"check")
  assert.ok(after.projectSkills.some(s=>s.name===skill.name))
  // Editing a workspace bot never leaves an old project grant active.
  await open("agents","bot")
  await share("bot",[agent.name])
  assert.equal((await projectBoard(other)).devices.length,0)
  await share("bot",[agent.name],other)
  const second = (await projectBoard(other)).bots[0]
  const first = (await projectBoard(target)).bots[0]
  assert.notEqual(first.id,second.id)
  assert.notEqual(first.deviceId,second.deviceId)
  await row("bot").click()
  await page.locator("#agent-grants").click()
  assert.equal(await modal.locator("[data-open-project]").count(),2)
  await modal.locator("#library-edit").click()
  assert.match(await modal.innerText(),/重新授权/)
  await modal.locator("textarea[name=instructions]").fill("修订发布步骤")
  const shareTasks = modal.locator("[name=workspaceShared]")
  assert.equal(await shareTasks.isChecked(),false)
  await modal.locator("[name=accessMode][value=private]").check()
  assert.ok(await shareTasks.isDisabled())
  await modal.locator("[name=accessMode][value=members]").check()
  await shareTasks.check()
  await modal.locator('[name=accessMember][value="'+viewer.id+'"]').check()
  await save("bots",modal.locator("#save-agent"))
  await modal.locator("#library-grant").waitFor()
  assert.equal((await projectBoard(target)).bots.length,0)
  assert.equal((await library()).bots[0].revision,2)
  assert.equal((await library()).bots[0].workspaceShared,true)
  assert.deepEqual((await library()).bots[0].access.memberIds,[viewer.id])
  assert.equal((await projectBoard(other)).bots.length,0)
  // Device heartbeats can continue even if the default harness needs a login.
  assert.equal((await poll([{...inventory.harnesses[0],status:"login_required"}])).status,200)
  await open("runtimes","runtime")
  assert.match(await row("runtime").innerText(),/在线.*暂无可用执行端/s)
  await row("runtime").click()
  await modal.locator("#library-disconnect").click()
  await save("devices/"+deviceId+"/revoke",modal.locator("button[type=submit]"))
  await row("runtime").waitFor({state:"detached"})
  assert.ok((await library()).items.every(row=>!["mcp","runtime","localSkill"].includes(row.kind)))
  assert.deepEqual(errors,[])
  await page.close()
})
