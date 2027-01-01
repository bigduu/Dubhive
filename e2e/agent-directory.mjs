import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("agent directory links, pinned grants, run history and permissions", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-directory-"))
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
  const page = await browser.newPage({ viewport: { width: 1360, height: 865 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const post = async (path, data, token) => {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "赵然", password: crypto.randomUUID() })
  const project = await post("projects", { name: "桌面应用" })

  const origin = url + "/?project="+project.id+"&view=bots"
  const create = (path,data) => post("projects/"+project.id+"/"+path,{operationId:crypto.randomUUID(),...data})
  const { code } = await create("pair",{})
  const skill = await create("skills",{ name:"发布规范",description:"",text:"核对所有功能入口。" })
  const { deviceId, token } = await post("client/register",{
    name:"文档工作站", code, workspace:"release", harness:"Codex", supportsMcp:true,
    skills:[{ id:"typography",name:"中文排版",version:"1.3" }],
    mcp:[{id:"docs",name:"文档检索",tools:["search","read"]}],
  })
  const instructions = "核对本次变更，按用户使用路径整理更新记录。\n\n逐项注明适用版本和验证依据。遇到未确认的结论，标注待核查并列出需要补充的材料。"
  const agent = await create("bots", { name:"发布编辑", description:"整理版本变化，编写发布说明并核对文档。", instructions,deviceId,
    skills:[{id:"typography",version:"1.3"}],mcp:[{id:"docs",tools:["search","read"]}],projectSkills:[{id:skill.id,revision:1}] })
  await create("skills",{ id:skill.id,revision:1,name:"新版规范",description:"",text:"更新后指令。" })
  await create("bots",{name:"回归检查",description:"整理跨平台回归清单，确认每一项验证证据。",instructions,deviceId})
  await create("bots",{name:"技术审校",description:"复核接口说明与示例代码。",instructions,deviceId})
  const draft = await create("bots",{name:"反馈整理",description:"从用户访谈中提取可跟进的问题。",instructions})
  const dispatch = async title => {
    const ticket = await create("tickets",{title,acceptance:"说明复核依据"})
    await create("tickets/"+ticket.id+"/dispatch",{version:1,botId:agent.id,botRevision:1})
    return ticket
  }
  const first = await dispatch("复核 macOS 客户端更新说明")
  const { job } = await post("client/poll",{},token)
  const key = { id:job.id, generation:job.generation,claimId:crypto.randomUUID() }
  await post("client/start",key,token)
  key.sessionId = crypto.randomUUID()
  await post("client/report",{...key,status:"running"},token)
  await post("client/report",{...key,status:"completed",summary:"已复核更新说明。"},token)
  await dispatch("补充跨设备协作指南")
  const el = selector => page.locator(selector)
  const capture = async name => {
    if (process.env.DUBHIVE_TEST_SHOTS) await page.screenshot({ path:join(process.env.DUBHIVE_TEST_SHOTS,"agent-"+name+".png") })
  }
  await page.goto(origin)
  await el("#agent-search").waitFor()
  assert.equal(await el(".agent-card").count(),4)
  assert.ok(!(await el("#agent-directory").innerText()).includes("按用户使用路径"))
  await capture("directory")
  await el("#agent-search").fill("发布编辑")
  await el(".agent-open").click()
  const link = page.url()
  assert.equal(new URL(link).searchParams.get("agent"), agent.id)
  await page.reload()
  await el("#agent-detail").getByText("发布规范").waitFor()
  assert.match(await el(".agent-meta").innerText(), /v1 · 有更新/)
  assert.match(await el(".agent-meta").innerText(), /中文排版/)
  assert.match(await el(".agent-meta").innerText(), /search/)
  assert.equal(await el(".agent-job").count(),2)
  await capture("profile")
  await el(".agent-meta").getByRole("link",{name:"文档工作站"}).click()
  await el("#device-detail h1").getByText("文档工作站").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("device"),deviceId)
  await page.goBack()
  await el("#agent-detail").waitFor()
  await el("#theme").click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light")
  await capture("light")
  // Hold the second preference request until the user has started a ticket.
  // The real server response must not dismiss or reset this new editor.
  let release
  const held = new Promise(resolve => { release = resolve })
  await page.route("**/api/account/preferences", async route => {
    await held
    await route.continue()
  }, {times:1})
  const started = page.waitForRequest(r => r.url().endsWith("/account/preferences"))
  await el("#theme").click()
  await started
  try {
    await el("#agent-ticket").click()
    await el("#modal [name=assigneeId]").waitFor({state:"attached",timeout:3000})
  } finally { release() }
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark")
  assert.equal(await el("#modal [name=assigneeId]").inputValue(),"bot:"+agent.id)
  assert.equal(await el("#confirm-create-dispatch").isChecked(),false)
  await page.keyboard.press("Escape")
  await el('.agent-tab[value="runs"]').click()
  await el('[data-agent-run="'+job.id+'"]').click()
  await el("#thread-panel").getByText("已复核更新说明。").waitFor()
  await page.goto(link)
  await el('[data-agent-ticket="'+first.id+'"]').click()
  await el("#ticket-detail h1").getByText(first.title).waitFor()
  await el("#return-ticket").click()
  await el("#agent-detail").getByText("发布规范").click()
  await el("#skill-detail h1").getByText("发布规范").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("revision"),"1")
  await page.setViewportSize({width:375,height:812})
  await page.goto(link)
  await el("#agent-detail").waitFor()
  await capture("mobile")
  const fits = async () => assert.ok(await el("#page").evaluate(p=>p.scrollWidth<=p.clientWidth+1))
  await fits()
  await el("#agent-back").click()
  await el("#agent-search").waitFor()
  await fits()
  await capture("mobile-directory")
  await el('.agent-tab[value="draft"]').click()
  await el('[data-agent-id="'+draft.id+'"] .agent-open').click()
  await el("#agent-bind").click()
  await el("#modal [name=name]").waitFor()
  await page.keyboard.press("Escape")
  await el('#agent-detail [aria-label="复制智能体"]').click()
  await el("#modal [name=name]").fill("反馈整理副本")
  await el("#save-agent").click()
  await el("#agent-detail h1").getByText("反馈整理副本").waitFor()
  await el("#agent-back").click()
  await el("#agent-search").waitFor()
  const credentials = { name:"查看者",password:crypto.randomUUID() }
  const viewer = await post("users",credentials)
  await create("grants",{subjectType:"user",subjectId:viewer.id,role:"viewer"})
  const reader = await browser.newPage()
  await reader.request.post(url+"/api/login",{data:credentials})
  await reader.goto(link)
  await reader.locator("#agent-detail").getByText(/配置只读/).waitFor()
  assert.equal(await reader.locator('#agent-ticket,#agent-bind,[aria-label="编辑智能体"],[aria-label="复制智能体"]').count(),0)
  assert.deepEqual(errors,[])
})
