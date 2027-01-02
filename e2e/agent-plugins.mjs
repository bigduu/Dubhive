import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pick } from "./helpers/picker.mjs"
import { chromium } from "playwright"
import { enableOfficial } from "./helpers/official.mjs"

test("plugin fields and native projects follow the selected runtime and project authority", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-plugin-ui-"))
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const modal = page.locator("#modal")
  async function post(path, data, token) {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "Owner", password: crypto.randomUUID() })
  await enableOfficial(post,"codex")
  const project = await post("projects", { name: "研发交付" })
  const base = "projects/" + project.id + "/"
  const route = url + "/?project=" + project.id
  const board = async () => (await page.request.get(url + "/api/board?project=" + project.id)).json()
  const save = () => modal.locator("button[type=submit]").click()
  const other = await post("projects", { name:"其他项目" })
  const login = { name:"只读用户", password:crypto.randomUUID() }
  const reader = await post("users",login)
  await post(base+"grants", { role:"viewer", subjectType:"user", subjectId:reader.id })
  const plugins = { defaultHarnessId:"bamboo", harnesses:[
    { id:"bamboo", name:"Bamboo", status:"ready", supportsMcp:false, capabilities:{ model:false, resume:true, nativeProject:"required" } },
    { id:"codex", name:"Codex", status:"ready", supportsMcp:true, capabilities:{ model:true, resume:false, nativeProject:"none" } },
  ] }
  const { code } = await post(base+"pair",{})
  const { deviceId, token } = await post("client/register", { ...plugins, code,
    name:"开发设备", workspace:"研发", harness:"Bamboo", mcp:[{id:"docs",name:"文档",tools:["read"]}] })
  const grant = { projectId:project.id, harnessId:"bamboo", key:crypto.randomUUID(), name:"文档开发" }
  const poll = nativeProjects => post("client/poll", { ...plugins, nativeProjects }, token)
  await poll([grant,{...grant, projectId:other.id, key:crypto.randomUUID(), name:"另一项授权"}])
  const detail = route+"&view=devices&device="+deviceId
  await page.goto(detail)
  const settings = page.locator(".native-projects")
  const row = settings.getByRole("button",{name:/Bamboo/})
  await row.click()
  await modal.getByText(/dubhive native-projects add/).waitFor()
  assert.ok((await modal.innerText()).includes(project.id))
  assert.doesNotMatch(await modal.textContent(),/另一项授权/)
  await pick(modal,"原生项目",grant.name)
  await save()
  await settings.getByText(grant.name).waitFor()
  const device = (await board()).devices.find(d=>d.id===deviceId)
  assert.equal(device.nativeBindings.bamboo,grant.key)
  assert.equal(device.nativeProjects.length,1)
  const viewer = await browser.newPage()
  assert.ok((await viewer.request.post(url+"/api/login",{ data:login })).ok())
  await viewer.goto(detail)
  await viewer.locator("#device-detail").waitFor()
  assert.equal(await viewer.locator(".native-projects").count(),0)
  const readOnly = await (await viewer.request.get(url+"/api/board?project="+project.id)).json()
  assert.doesNotMatch(JSON.stringify(readOnly),new RegExp(grant.key+"|"+grant.name))
  const denied = await viewer.request.post(url + "/api/" + base + "native-projects", {
    data:{ deviceId, harnessId:grant.harnessId, previousKey:grant.key, key:null },
  })
  assert.equal(denied.status(),403)
  await viewer.close()
  await page.getByText("在此设备创建智能体").click()
  const harness = modal.locator("select[name=harnessId]")
  await harness.waitFor({state:"attached"})
  const model = modal.locator("[name=modelId]")
  assert.equal(await model.count(),0)
  await harness.selectOption("codex")
  await model.fill("code-model")
  await modal.locator("[name=mcp]").check()
  await harness.selectOption("bamboo")
  assert.equal(await modal.locator("[name=mcp], [name=modelId]").count(),0)
  await harness.selectOption("codex")
  assert.equal(await model.inputValue(),"code-model")
  await harness.selectOption("bamboo")
  await page.keyboard.press("Escape")
  await row.click()
  await modal.locator("select[name=nativeProjectId]").waitFor({state:"attached"})
  await poll([])
  await modal.waitFor({state:"hidden"})
  await settings.getByText("绑定已失效").waitFor()
  await row.click()
  await modal.getByRole("button",{name:"解除绑定"}).click()
  await settings.getByText("需绑定").waitFor()
  const workspace = await post("library/pair",{ operationId:crypto.randomUUID() })
  const client = await post("client/register", { ...plugins, code:workspace.code,
    name:"办公设备", workspace:"工作空间", harness:"Bamboo" })
  await post("client/poll",{ ...plugins, sharedProjects:true, sessions:true, nativeSessions:true }, client.token)
  await page.goto(url+"/?view=agents")
  await page.locator("#library-create").click()
  await modal.locator("#runtime-search").fill("办公设备")
  await modal.locator('[data-runtime=bamboo]:visible').click()
  await modal.locator("#agent-continue").click()
  await modal.locator("#save-agent").waitFor()
  assert.ok(await modal.locator("[name=workspaceShared]").isDisabled())
  assert.ok(await modal.locator("[name=allowChat]").isDisabled())
  assert.equal(await modal.locator("[name=nativeProjectId]").count(),0)
  await harness.selectOption("codex")
  assert.ok(await modal.locator("[name=workspaceShared]").isEnabled())
  await harness.selectOption("bamboo")
  await modal.locator("[name=name]").fill("资料员")
  await modal.locator("[name=instructions]").fill("汇总交付记录")
  await save()
  await modal.locator("#agent-next-grant").waitFor()
  assert.equal(await modal.locator("#agent-first-chat, #agent-first-ticket").count(),0)
  await modal.locator("#agent-next-profile").click()
  await page.locator("#agent-detail").getByText(/仅限项目内使用/).waitFor()
  assert.equal(await page.locator("#profile-chat, #profile-create-ticket").count(),0)
  assert.deepEqual(errors,[])
})
