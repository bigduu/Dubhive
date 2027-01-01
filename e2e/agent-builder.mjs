import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("design a bot in chat, explicitly configure its runtime and model and apply capacity", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-assist-ui-"))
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
  const membership = { name: "合作者", password: crypto.randomUUID() }
  const member = await post("users", membership)
  const project = await post("projects", { name: "桌面应用" })
  const base = "projects/" + project.id + "/"
  await post(base + "grants", { subjectType: "user", subjectId: member.id, role: "dispatcher" })
  const { code } = await post(base + "pair", {})
  const { token, deviceId } = await post("client/register", { code, name: "Studio", workspace: "交付", harness: "Codex" })
  const agent = await post(base + "bots", { name: "工程师", deviceId, instructions: "按要求交付" })
  const board = async actor => (await actor.request.get(url + "/api/board?project=" + project.id)).json()

  const go = view=>page.goto(url+"/?project="+project.id+"&view="+view)
  const modal = page.locator("#modal")
  const btn = (scope,name)=>scope.getByRole("button",{name,exact:true})
  const complete = async summary=>{
    const send = (action,body)=>post("client/"+action,body,token)
    const native={sessions:true,nativeSessions:true}
    const {job}=await send("poll",native)
    assert(job)
    const claim={id:job.id,generation:job.generation,claimId:crypto.randomUUID()}
    await send("start",{...claim,...native})
    const run={...claim,sessionId:crypto.randomUUID()}
    await send("report",{...run,status:"running",sessionMode:"new",resumable:true})
    await send("report",{...run,status:"completed",summary})
    return job
  }
  await go("bots")
  await page.locator("#project-capacity").click()
  await modal.locator("[name=max]").fill("1")
  await btn(modal,"保存").click()
  await modal.waitFor({state:"hidden"})
  assert.equal((await board(page)).capacity.max,1)
  await page.locator("#agent-builder").click()
  await modal.locator("[name=goal]").fill("撰写更新日志")
  await btn(modal,"开始对话").click()
  await page.locator(".chat-question").waitFor()
  const job=await complete(JSON.stringify({name:"发布助手",description:"发布准备",instructions:"整理日志",modelId:"ignored",mcp:["ignored"]}))
  assert.match(job.prompt,/撰写更新日志/)
  await btn(page,"检查并创建").click()
  assert.equal((await board(page)).bots.length,1)
  await modal.locator("[data-runtime=legacy]").click()
  await modal.locator("#agent-continue").click()
  assert.equal(await modal.locator("[name=name]").inputValue(),"发布助手")
  const model=modal.locator("[name=modelId]")
  assert.equal(await model.inputValue(),"")
  await model.fill("example-model")
  await modal.locator("#save-agent").click()
  await modal.locator("#save-agent").waitFor({state:"hidden"})
  const saved=(await board(page)).bots.find(b=>b.name==="发布助手")
  assert.equal(saved.modelId,"example-model")
  assert.deepEqual(saved.mcp,[])
  await post(base+"chats/send",{operationId:crypto.randomUUID(),botId:saved.id,botRevision:saved.revision,message:"准备发布"})
  const native={sessions:true,nativeSessions:true}
  assert.equal((await post("client/poll",native,token)).job,null)
  const configured=(await post("client/poll",{...native,models:true},token)).job
  assert.equal(configured.modelId,"example-model")
  assert.deepEqual(errors,[])
})
