import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("workspace statistics aggregate visible ticket runs and preserve scope on drilldown", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-statistics-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    for (const ctx of browser?.contexts() ?? []) await ctx.close()
    await browser?.close()
    if (server.kill()) await once(server, "close")
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 } })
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
  const hub = url+"/?view=statistics"
  const get = async p=>(await p.request.get(url+"/api/board?hub=statistics&scope=workspace")).json()
  const hit = (name,root=page)=>root.getByRole("button",{name,exact:true})
  const body = page.locator(".statistics")
  const scope = page.getByRole("combobox",{name:"筛选项目"})
  const pick = async name=>{
    await scope.click()
    await page.getByRole("option",{name,exact:true}).click()
  }
  await page.goto(url+"/?view=agents")
  await page.locator("#rail [data-view=statistics]").click()
  await body.getByText("所选时间范围内没有智能体运行").waitFor()
  await hit("错误").click()
  await body.getByText("所选时间范围内没有异常运行").waitFor()
  const shared=await bot("验收助手",true)
  const project=await post("projects",{name:"桌面体验"})
  const grant=await command("library/grant",{resourceId:shared.id,targetId:project.id,revision:shared.revision})
  async function run(p,title,usage) {
    const base=p ? "projects/"+project.id : "workspace"
    const ticket=await command(base+"/tickets",{title,acceptance:"核对记录",
      dispatch:{botId:p?grant.id:shared.id,botRevision:shared.revision}})
    const {job} = await client("poll",native)
    assert.ok(job)
    const claim = {id:job.id,generation:job.generation,bindingId:job.bindingId,claimId:crypto.randomUUID()}
    await client("start",{...claim,...native})
    const binding = {...claim,sessionId:"private-session-"+job.id}
    if(!usage) await client("report",{...claim,status:"not_started",notice:"仅工单内可见的失败详情"})
    else {
      await client("report",{...binding,status:"running",sessionMode:"new",...(job.nativeSessions && {resumable:true})})
      await client("report",{...binding,status:"completed",usage,summary:"仅工单内可见的交付正文"})
    }
    return ticket
  }
  await run(false,"核对更新说明",{totalTokens:1540,cost:{amount:0.61,currency:"USD"}})
  await run(true,"校对筛选标签",{totalTokens:710,cost:{amount:0.14,currency:"EUR"}})
  const failed=await run(true,"修复返回路径")
  const runs=(await get(page)).statistics
  assert.equal(runs.length,3)
  assert.equal(new Set(runs.map(r=>r.agent)).size,1)
  assert.doesNotMatch(JSON.stringify(runs), /private-session|仅工单内|仅运行时|deviceId|sessionId|summary/)
  assert.equal((await board()).statistics,undefined)
  await page.goto(hub)
  await hit("用量").click()
  const cards=body.locator(".usage-summary strong")
  await body.getByText("2.3K").first().waitFor()
  assert.equal(await cards.first().innerText(),"EUR 0.14")
  assert.equal(await cards.last().innerText(),"3")
  await page.getByRole("combobox",{name:"费用币种"}).click()
  await page.getByRole("option",{name:"USD"}).click()
  assert.equal(await cards.first().innerText(),"USD 0.61")
  await page.getByRole("combobox",{name:"统计范围"}).click()
  await page.getByRole("option",{name:"7 天",exact:true}).click()
  assert.equal(await body.locator(".usage-plot [role=img]").count(),7)
  await hit("按周",body).click()
  await hit("运行数",body.locator(".usage-segment").first()).click()
  await hit("项目",body).click()
  assert.equal(await body.locator("button.usage-rank").count(),2)
  await body.locator("button.usage-rank").filter({hasText:project.name}).click()
  assert.equal(await body.locator(".usage-run").count(),2)
  await pick("无项目")
  assert.equal(await cards.last().innerText(),"1")
  await pick(project.name)
  await hit("错误").click()
  assert.equal(await cards.first().innerText(),"1")
  await body.locator(".usage-run").click()
  await page.locator("#ticket-detail").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("ticket"),failed.id)
  assert.ok(new URL(page.url()).searchParams.get("assignment"))
  await page.locator("#return-ticket").click()
  await body.locator(".usage-run").waitFor()
  assert.equal(await scope.innerText(),project.name)

  const reader=await browser.newPage({viewport:{width:1440,height:930}})
  await reader.request.post(url+"/api/login",{data:membership})
  assert.equal((await get(reader)).statistics.length,1)
  await reader.goto(hub)
  await reader.locator("button.usage-rank").waitFor()
  assert.doesNotMatch(await reader.locator("body").innerText(),/桌面体验/)
  await command("projects/"+project.id+"/grants",{subjectType:"user",subjectId:member.id,role:"viewer"})
  assert.equal((await get(reader)).statistics.length,3)
  await reader.reload()
  await reader.getByRole("combobox",{name:"筛选项目"}).click()
  await reader.getByRole("option",{name:project.name,exact:true}).click()
  await reader.getByRole("button",{name:"错误",exact:true}).click()
  await reader.locator(".usage-run").waitFor()
  await command("projects/"+project.id+"/grants",{subjectType:"user",subjectId:member.id,role:null})
  await reader.getByText("无法查看该项目",{exact:true}).waitFor()
  assert.equal((await get(reader)).statistics.length,1)
  assert.doesNotMatch(await reader.locator("body").innerText(),/修复返回路径|桌面体验/)
  const visitor={name:"访客",password:crypto.randomUUID()}
  await post("users",{...visitor,guest:true,projectId:project.id})
  const guest=await browser.newPage()
  await guest.request.post(url+"/api/login",{data:visitor})
  assert.equal((await guest.request.get(url+"/api/board?hub=statistics")).status(),403)
  await guest.goto(hub)
  await guest.locator("#page[data-view=overview]").waitFor()
  assert.equal(await guest.locator(".statistics,#rail [data-view=statistics]").count(),0)
  assert.deepEqual(errors,[])
})
