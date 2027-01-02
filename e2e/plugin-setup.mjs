import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("plugin setup asks before installing on the selected workspace Client and preserves private drafts", { timeout:90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(),"dubhive-setup-ui-"))
  // Exercise the browser against the Server and public Client protocol,
  // without downloading npm packages or using an operator's local credentials.
  const server = spawn("bun",["-e",`
    import { createServer } from "./apps/server/index.js"
    import { agentRecipes } from "./packages/agent-plugins/recipes.js"
    import pkg from "./plugins/qwen-code/package.json"
    const {npm} = agentRecipes.find(r=>r.pluginId===pkg.dubhive.id)
    const npmFetch = async url=>Response.json(url.endsWith("/latest") ?
      {...pkg,dist:{integrity:npm.integrity}} : {objects:[{package:pkg}],total:1})
    console.log(createServer({npmFetch}).url)
  `],{env:{HOME:home,PATH:process.env.PATH,DUBHIVE_HOME:home,DUBHIVE_PORT:"0"},stdio:["ignore","pipe","inherit"]})
  let browser
  t.after(async()=>{
    try { await browser?.close() } finally {
      if (server.kill()) await once(server,"close")
      await rm(home,{recursive:true,force:true})
    }
  })
  const [line] = await once(server.stdout,"data",{signal:AbortSignal.timeout(15000)})
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const page = await browser.newPage({viewport:{width:1440,height:900}})
  const modal = page.locator("#modal")
  const errors = []
  page.setDefaultTimeout(10000)
  page.on("pageerror",e=>errors.push(e.message))
  async function post(path,data,token) {
    const headers = token ? {authorization:"Bearer "+token} : {}
    const response = await page.request.post(url+"/api/"+path,{data,headers})
    assert.equal(response.status(),200,await response.text())
    return response.json()
  }
  await post("setup",{name:"Owner",password:crypto.randomUUID()})
  const project = await post("projects",{name:"产品工程"})
  const base = {id:"bamboo",name:"Bamboo",supportsMcp:false,status:"ready"}
  const qwen = {id:"x-qwen-code",name:"Qwen Code",pluginVersion:"1.0.0",version:"0.36.1",supportsMcp:false,status:"ready"}
  const inventory = {defaultHarnessId:base.id,harnesses:[base]}
  async function register(name,path="library/pair") {
    const {code} = await post(path,{operationId:crypto.randomUUID()})
    return post("client/register",{code,name,workspace:"产品开发",harness:base.name,...inventory})
  }
  await register("项目专属","projects/"+project.id+"/pair")
  const old = await register("手动配置")
  const offline = await register("离线机器")
  const client = await register("工作站")
  const other = {name:"另一位管理员",password:crypto.randomUUID()}
  const member = await post("users",other)
  await post("users/"+member.id+"/role",{role:"admin"})
  const peer = await browser.newPage()
  assert.ok((await peer.request.post(url+"/api/login",{data:other})).ok())
  const pair = await peer.request.post(url+"/api/library/pair",{data:{operationId:crypto.randomUUID()}})
  assert.ok(pair.ok())
  await post("client/register",{code:(await pair.json()).code,name:"他人设备",workspace:"机房",harness:base.name,...inventory})
  const officialSetup = {supported:["codex"],installed:[]}
  const poll = () => post("client/poll",{...inventory,agentSetup:true,officialSetup,sharedProjects:true,sessions:true,nativeSessions:true},client.token)
  await post("client/poll",{...inventory,sharedProjects:true,harnesses:[base,qwen]},old.token)
  await poll()
  await page.goto(url+"/?view=agents")
  await page.locator("#library-create").click()
  await modal.locator("#agent-draft").click()
  await modal.locator("[name=name]").fill("另一份私人草稿")
  await modal.getByText("私人草稿已保存").waitFor()
  await page.goto(url+"/?view=plugins")
  const plugin = page.locator('[data-plugin="x-qwen-code"]')
  const open = plugin.getByRole("button",{name:"接入 Client"})
  const choose = ({deviceId}) => modal.locator('[data-client="'+deviceId+'"]').click()
  const install = modal.locator("#plugin-install-agent")
  const create = modal.locator("#plugin-create-agent")
  const commands = []
  page.on("request",request=>{
    if (request.url().endsWith("/api/plugins/clients") && request.method()==="POST") commands.push(request.postDataJSON())
  })
  await page.getByRole("button",{name:"npm 社区"}).click()
  await page.locator('[data-listing="dubhive-plugin-qwen-code"]').getByText("安装",{exact:true}).click()
  await modal.getByText("确认安装",{exact:true}).click()
  await plugin.getByText("已停用").waitFor()
  assert.equal(await open.count(),0)
  await modal.locator("[name=enabled]").check()
  await modal.getByText("保存并启用").click()
  await choose(offline)
  await modal.getByText(/Client 已离线/).waitFor()
  assert.equal(await modal.getByText("项目专属").count(),0)
  assert.equal(await modal.getByText("他人设备").count(),0)
  await choose(old)
  await create.waitFor()
  assert.deepEqual(commands,[])
  await page.keyboard.press("Escape")
  await page.getByRole("searchbox",{name:"搜索插件"}).fill("qwen")
  await open.click()
  async function start(action,click,id=qwen.id) {
    const submitted = page.waitForResponse(r=>r.url().endsWith("/api/plugins/clients") && r.request().method()==="POST")
    await click()
    const response = await submitted
    assert.ok(response.ok(),await response.text())
    const {setupTask} = await poll()
    assert.equal(setupTask.action,action)
    assert.equal(setupTask.pluginId,id)
    const report = (status,code)=>post("client/setup",{id:setupTask.id,status,code},client.token)
    await report("running")
    return report
  }
  const detected = await start("detect",()=>choose(client))
  await choose(offline)
  await detected("missing")
  await modal.getByText(/Client 已离线/).waitFor()
  assert.equal(await install.count(),0)
  const again = await start("detect",()=>choose(client))
  await again("failed")
  await modal.getByText(/接入失败/).waitFor()
  assert.equal(await install.count(),0)
  const retry = await start("detect",()=>modal.getByText("重新检测",{exact:true}).click())
  await retry("missing")
  await install.waitFor()
  await modal.getByText("@qwen-code/qwen-code@0.36.1",{exact:true}).waitFor()
  assert.deepEqual(commands.map(c=>c.action),["detect","detect","detect"])
  const installed = await start("install",()=>install.click())
  await installed("ready")
  inventory.harnesses.push(qwen)
  await poll()
  await create.click()
  assert.deepEqual(commands.map(c=>[c.action,c.deviceId]),["detect","detect","detect","install"].map(action=>[action,client.deviceId]))
  await modal.getByText("另一份私人草稿").waitFor()
  assert.equal(await modal.locator("[name=name]").inputValue(),"")
  assert.equal(await modal.locator("[name=deviceId]").inputValue(),client.deviceId)
  assert.equal(await modal.locator("[name=harnessId]").inputValue(),qwen.id)
  assert.equal(await modal.locator("[name=workspaceShared]").isChecked(),false)
  assert.equal(await modal.locator("[name=allowChat]").isChecked(),false)
  await modal.locator("[name=name]").fill("交付审校")
  await modal.locator("[name=instructions]").fill("核对交付清单并列出遗漏。")
  await modal.locator("#save-agent").click()
  await modal.locator("#agent-first-ticket").waitFor()
  assert.equal(new URL(page.url()).searchParams.has("project"),false)
  await page.keyboard.press("Escape")
  await page.locator("#library-create").click()
  await modal.getByText("另一份私人草稿").waitFor()
  // Official plugins are opt-in. Login happens on the Client. Only a model
  // identifier is handed off locally and scoped to the exact approved pair.
  await page.goto(url+"/?view=plugins")
  await page.getByRole("button",{name:"官方插件",exact:true}).click()
  await page.locator("[data-listing=codex]").getByRole("button",{name:"安装",exact:true}).click()
  await modal.getByText("确认安装",{exact:true}).click()
  await page.locator("[data-plugin=codex]").getByText("已停用").waitFor()
  await modal.locator("[name=allowModel]").check()
  await modal.locator("[name=enabled]").check()
  await modal.getByText("保存并启用").click()
  const codex = {id:"codex",name:"Codex",status:"missing_adapter",supportsMcp:false,
    capabilities:{model:true,resume:true,nativeProject:"none"}}
  inventory.harnesses.push(codex)
  await poll()
  const missing = await start("detect",()=>choose(client),codex.id)
  await missing("missing")
  await modal.getByText(/缺少 ACP 适配器/).waitFor()
  const login = await start("install",()=>install.click(),codex.id)
  officialSetup.installed.push("codex")
  officialSetup.web = ["codex"]
  await login("failed","login_required")
  codex.status = "login_required"
  await poll()
  const begin = modal.locator("#plugin-login-start")
  await begin.waitFor()
  assert.equal(await modal.locator("#plugin-login code").count(),0)
  assert.equal(await modal.locator("input,textarea").count(),0)
  assert.equal(await create.count(),0)
  await start("login",()=>begin.click(),codex.id)
  await modal.getByText(/请在.*的浏览器完成登录/).waitFor()
  await modal.locator("#plugin-login-cancel").click()
  await modal.getByText("本次授权已取消。").waitFor()
  const signIn = await start("login",()=>begin.click(),codex.id)
  await signIn("failed","no_models")
  codex.status = "no_models"
  await poll()
  await modal.getByText(/当前账号没有可用模型/).waitFor()
  assert.equal(await begin.count(),0)
  assert.equal(await create.count(),0)
  const verified = await start("detect",()=>modal.getByText("重新检测",{exact:true}).click(),codex.id)
  await verified("ready")
  codex.status = "ready"
  await poll()
  const model = modal.locator("#plugin-model")
  await model.fill("invalid model")
  await create.click()
  assert.equal(await model.evaluate(el=>el.checkValidity()),false)
  await model.fill("code-model")
  await create.click()
  await modal.locator("[name=modelId]").waitFor()
  assert.equal(await modal.locator("[name=modelId]").inputValue(),"code-model")
  assert.equal(await modal.locator("[name=harnessId]").inputValue(),"codex")
  assert.equal(await modal.locator("[name=deviceId]").inputValue(),client.deviceId)
  await modal.locator("[name=harnessId]").selectOption("bamboo")
  assert.notEqual(await modal.locator("[name=modelId]").evaluateAll(list=>list[0]?.value),"code-model")
  assert.ok(commands.every(cmd=>!Object.hasOwn(cmd,"modelId") && !Object.hasOwn(cmd,"setupModelId")))
  assert.deepEqual(errors,[])
})
