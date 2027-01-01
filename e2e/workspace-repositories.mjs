import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("project Git approvals bind the intended runtime and invalidate workflows on reapproval", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-repositories-"))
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
  const first=await post("projects",{name:"网站研发"})
  const second=await post("projects",{name:"内容中心"})
  const endpoint=p=>"projects/"+p.id+"/"
  const board=async p=>(await page.request.get(url+"/api/board?project="+p.id)).json()
  const open=(p,view)=>page.goto(url+"/?project="+p.id+"&view="+view)
  const {code}=await post("library/pair",{})
  const register=await fetch(url+"/api/client/register",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({code,name:"研发工作站",workspace:"本机目录",harness:"ACP"}),
  })
  assert.equal(register.status,200)
  const {deviceId,token}=await register.json()
  const approval=(p,repository,digit)=>({projectId:p.id,key:crypto.randomUUID(),
    git:{repository,branch:"main",transport:"ssh",base:digit.repeat(40),check:"测试"}})
  const web=approval(first,"web","a")
  const api=approval(first,"api","b")
  const docs=approval(second,"docs","c")
  const poll=async gitPool=>{
    const r=await fetch(url+"/api/client/poll",{method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
      body:JSON.stringify({gitPool,sharedProjects:true,sameProjectBindings:true,sessions:true,nativeSessions:true})})
    assert.equal(r.status,200)
  }
  await poll([web,api,docs])
  assert.deepEqual((await board(first)).gitOptions,[])
  const bot=await post("library/bots",{name:"交付助手",instructions:"核对交付",deviceId})
  const grant=(resourceId,p)=>post("library/grant",{resourceId,targetId:p.id,revision:1,operationId:crypto.randomUUID()})
  const a=await grant(bot.id,first)
  const b=await grant(deviceId,second)
  assert.deepEqual((await board(first)).gitOptions.map(x=>x.key),[web.key,api.key])
  assert.deepEqual((await board(second)).gitOptions.map(x=>x.key),[docs.key])
  const row=alias=>page.locator('[data-repository="'+alias+'"]')
  const edit=alias=>row(alias).getByRole("button").click()
  const option=id=>modal.locator('[name=deviceIds][value="'+id+'"]')
  const submit=async p=>{
    const later=page.waitForResponse(r=>r.url()===url+"/api/"+endpoint(p)+"repositories")
    await modal.locator("#repo-save").click()
    const response=await later
    assert.equal(response.status(),200,await response.text())
    await modal.waitFor({state:"hidden"})
    return response.request().postDataJSON()
  }
  const bind=async (project,id,approval)=>{
    await edit(approval.git.repository)
    await option(id).check()
    const data=await submit(project)
    assert.deepEqual(data.deviceIds,[id])
    assert.deepEqual(data.repositoryKeys,{[id]:approval.key})
    assert.equal(data.base,approval.git.base)
    assert.equal(data.branch,approval.git.branch)
    await row(approval.git.repository).getByText("1 个绑定").waitFor()
  }
  const fits=el=>el.scrollWidth<=el.clientWidth+1
  await open(first,"overview")
  await page.locator("#project-git").click()
  await row("web").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("view"),"repositories")
  assert.equal(await row("docs").count(),0)
  assert.ok(await page.locator("#page").evaluate(fits))
  await page.context().grantPermissions(["clipboard-read","clipboard-write"],{origin:url})
  await page.locator("#copy-project-id").click()
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),first.id)
  await page.locator("#repo-guide").click()
  assert.match(await modal.innerText(),/repositories sync --config/)
  await modal.locator("#repo-copy-example").click()
  assert.equal(JSON.parse(await page.evaluate(()=>navigator.clipboard.readText())).repositories[0].projectId,first.id)
  assert.ok(await modal.evaluate(fits))
  await page.keyboard.press("Escape")

  await page.goto(url+"/?view=runtimes")
  await page.locator(".library-item").click()
  await modal.locator('[data-git-project="'+second.id+'"]').click()
  await bind(second,b.bindingId,docs)
  assert.equal(await row("web").count(),0)
  await open(first,"repositories")
  await edit("web")
  assert.ok(await option(a.bindingId).isEnabled())
  assert.ok(await modal.locator("#repo-save").isDisabled())
  assert.equal(await modal.locator("select:visible").count(),0)
  await modal.getByRole("combobox",{name:"基准提交"}).click()
  await modal.getByRole("option").first().click()
  assert.ok(await modal.evaluate(fits))
  await page.keyboard.press("Escape")
  await bind(first,a.bindingId,web)
  const initial=(await board(first)).devices.find(d=>d.id===a.bindingId)
  assert.equal(initial.repositoryKey,web.key)
  const flow=await post(endpoint(first)+"workflows",{operationId:crypto.randomUUID(),name:"网页交付",
    steps:[{name:"开发",mode:"write",botId:a.id,botRevision:1,instructions:"实现页面"}]})
  assert.equal(flow.steps[0].checkoutId,initial.checkoutId)
  await edit("api")
  assert.ok(await option(a.bindingId).isDisabled())
  assert.match(await modal.innerText(),/解除与 web 的绑定/)
  await page.keyboard.press("Escape")

  await poll([api,docs])
  await open(first,"repositories")
  await row("web").getByText(/撤回或变更/).waitFor()
  await edit("web")
  assert.ok(await option(a.bindingId).isDisabled())
  await modal.locator("#repo-detach").click()
  assert.match(await modal.innerText(),/网页交付/)
  assert.deepEqual((await submit(first)).deviceIds,[])
  await row("web").getByText("等待本机批准").waitFor()
  await bind(first,a.bindingId,api)
  const refreshed=(await board(first)).devices.find(d=>d.id===a.bindingId)
  assert.notEqual(refreshed.checkoutId,initial.checkoutId)
  assert.equal(refreshed.repositoryKey,api.key)
  assert.equal((await board(second)).devices.find(d=>d.id===b.bindingId).repositoryKey,docs.key)
  await open(first,"workflows")
  const saved=modal.locator('[data-workflow="'+flow.id+'"]')
  await saved.getByText("需重新确认仓库").waitFor()
  assert.equal(await saved.locator("[data-action=default]").count(),0)
  await saved.locator("[data-action=edit]").click()
  await modal.getByText(/仓库绑定已变化/).waitFor()
  await modal.locator("[name=botId]").selectOption(a.id)
  const updated=page.waitForResponse(r=>r.url()===url+"/api/"+endpoint(first)+"workflows")
  await modal.locator("#save-workflow").click()
  const response=await updated
  assert.equal(response.status(),200,await response.text())
  assert.ok(!("checkoutId" in response.request().postDataJSON().steps[0]))
  assert.equal((await response.json()).steps[0].checkoutId,refreshed.checkoutId)
  await saved.locator("[data-action=default]").waitFor()

  // Replacing the machine approval for the very same branch and SHA is not
  // automatic. An old browser draft cannot accept the new checkout silently.
  const replacement=approval(first,"api","b")
  await open(first,"repositories")
  await edit("api")
  assert.ok(await option(a.bindingId).isChecked())
  await poll([replacement,docs])
  await modal.getByText(/这项内容已更新/).waitFor()
  assert.ok(await modal.locator("#repo-save").isDisabled())
  await page.keyboard.press("Escape")
  await edit("api")
  assert.ok(!await option(a.bindingId).isChecked())
  await option(a.bindingId).check()
  await submit(first)
  const latest=(await board(first)).devices.find(d=>d.id===a.bindingId)
  assert.notEqual(latest.checkoutId,refreshed.checkoutId)
  assert.equal(latest.repositoryKey,replacement.key)

  // Legacy direct clients still have a fixed checkout and no repositoryKeys.
  const legacy=await post(endpoint(first)+"pair",{})
  const machine=await fetch(url+"/api/client/register",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({code:legacy.code,name:"旧工作站",workspace:"原始目录",harness:"ACP",
      git:{repository:"legacy",branch:"main",base:"f".repeat(40)}})})
  assert.equal(machine.status,200)
  const direct=await machine.json()
  await open(first,"connections")
  await edit("legacy")
  assert.ok(await option(direct.deviceId).isChecked())
  // Both legacy states show an active binding. Wait for the saved name
  // before reopening, since the dialog closes before the board refresh.
  await modal.locator('[name="name"]').fill("兼容工作区")
  const data=await submit(first)
  assert.ok(!("repositoryKeys" in data))
  await row("legacy").getByText("兼容工作区",{exact:true}).waitFor()
  await edit("legacy")
  assert.equal(await modal.locator("#repo-detach").count(),0)
  await option(direct.deviceId).uncheck()
  assert.ok(await modal.locator("#repo-save").isDisabled())

  const reviewer={name:"只读核对",password:crypto.randomUUID()}
  const user=await post("users",reviewer)
  await post(endpoint(first)+"grants",{role:"viewer",subjectType:"user",subjectId:user.id})
  const viewer=await browser.newPage()
  await post("login",reviewer,viewer)
  const readonly=await (await viewer.request.get(url+"/api/board?project="+first.id)).json()
  assert.ok(!readonly.gitOptions)
  await viewer.goto(url+"/?project="+first.id+"&view=repositories")
  await viewer.locator("#page[data-view=overview]").waitFor()
  assert.equal(await viewer.locator("#project-repositories,#project-git").count(),0)
  await viewer.close()
  assert.deepEqual(errors,[])
  await page.close()
})
