import { pick } from "./helpers/picker.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("manage workspace squads and recurring rules before creating a project, then switch context", { timeout: 90000 }, async t => {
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
  const command = (path,data={}) => post(path,{operationId:crypto.randomUUID(),...data})
  const {code} = await command("library/pair")
  const {token,deviceId} = await post("client/register",{code,name:"工作站",workspace:home,harness:"Bamboo"})
  const client = (action,data) => post("client/"+action,data,token)
  const native = {sharedProjects:true,sessions:true,nativeSessions:true}
  await client("poll",native)
  const bot = (name,workspaceShared) => command("library/bots",
    {name,deviceId,instructions:"仅运行时可见 · "+name,workspaceShared})
  await bot("个人助手",false)
  const shared = await bot("交付助手",true)
  const router = await bot("分流助手",true)

  const modal=page.locator("#modal")
  const field=key=>modal.locator("[name="+key+"]")
  const button=(root,name)=>root.getByRole("button",{name,exact:true})
  await page.goto(url+"/?view=agents")
  await page.locator('#rail [data-view=squads]').click()
  await page.locator("#create-squad").click()
  await field("name").fill("交付组")
  assert.equal(await field("leader").locator("option").count(),2)
  await pick(modal,"队长","交付助手 · 工作站")
  await modal.getByLabel("选择 分流助手").check()
  await modal.getByLabel("分流助手 的职责").fill("核对文案")
  await button(modal,"创建小队").click()
  await page.locator("#squads").getByText("交付组",{exact:true}).waitFor()
  const ticket=await command("workspace/tickets",{title:"核对",acceptance:"提交记录"})
  await page.goto(url+"/?view=ticket&ticket="+ticket.id)
  await page.locator("#assign-squad").click()
  await button(modal,"指派").click()
  await modal.getByLabel("队长自动拆单").check()
  await button(modal,"授权并自动拆单").click()
  await page.locator(".squad-progress").waitFor()
  await page.locator("#rail [data-view=rules]").click()
  const rules=page.locator("#automations")
  await rules.getByRole("button",{name:/每周交付复盘/}).click()
  assert.equal(await field("interval").inputValue(),"weekly")
  assert.equal(await field("title").inputValue(),"整理本周的交付进度")
  assert.equal(new URL(page.url()).searchParams.get("project"),null)
  await field("name").fill("每周核对")
  assert.equal(await field("kind").inputValue(),"schedule")
  await field("title").fill("交付复盘")
  await field("acceptance").fill("提供证据")
  await field("automationTarget").selectOption("bot:"+router.id)
  await button(modal,"创建并开启").click()
  await rules.getByText("每周核对",{exact:true}).waitFor()
  await button(rules,"全部自动化").click()
  await page.locator("#page[data-view=rules]").waitFor()
  const search = rules.getByLabel("搜索自动化")
  await search.fill("未匹配")
  await button(rules,"清除筛选").click()
  assert.equal(await search.inputValue(),"")
  await rules.getByText("每周核对",{exact:true}).click()
  await modal.getByText("运行记录",{exact:true}).waitFor()
  await page.keyboard.press("Escape")
  const project=await post("projects",{name:"研发项目"})
  await page.goto(url+"/?project="+project.id)
  await page.locator(".project-collaboration").getByText(/仅自己可见/).waitFor()
  assert.deepEqual(await page.locator("#tabs [data-tab]").evaluateAll(nodes=>nodes.map(n=>n.dataset.tab)),
    ["overview","board","chat"])
  await page.locator("#rail [data-view=rules]").click()
  await button(rules,"新建规则").click()
  await button(modal,"研发项目").click()
  await modal.getByText("暂无可用的执行目标",{exact:true}).waitFor()
  assert.equal(new URL(page.url()).searchParams.get("project"),project.id)
  assert.equal(await search.inputValue(),"")
  await page.keyboard.press("Escape")
  await search.fill("仅在项目范围搜索")
  await button(rules,"全部自动化").click()
  await rules.getByText("每周核对",{exact:true}).click()
  await modal.getByText("运行记录",{exact:true}).waitFor()
  assert.equal(await search.inputValue(),"")
  await page.keyboard.press("Escape")

  const login = {name:"项目维护者",password:crypto.randomUUID()}
  const peer = await post("users",login)
  await post("projects/"+project.id+"/grants",{subjectType:"user",subjectId:peer.id,role:"viewer"})
  const other = await browser.newPage()
  other.setDefaultTimeout(8000)
  assert.ok((await other.request.post(url+"/api/login",{data:login})).ok())
  assert.ok((await other.request.post(url+"/api/projects",{data:{name:"维护项目"}})).ok())
  await other.goto(url+"/?view=rules")
  const directory=other.locator("#automations")
  const scope=directory.locator("select[aria-label=筛选目标范围]")
  await button(directory,"新建规则").waitFor()
  await scope.selectOption(project.id)
  assert.equal(await button(directory,"新建规则").count(),0)
  assert.equal(await directory.locator(".auto-presets").count(),0)
  await scope.selectOption({label:"维护项目"})
  await directory.getByRole("button",{name:/构建通知/}).click()
  await other.locator("#modal").getByText("维护项目",{exact:true}).waitFor()
  assert.deepEqual(errors,[])
})
