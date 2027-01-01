import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("invocation scope controls a direct assignment and every workflow step", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-invoke-"))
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
  const post = async (path, data) => {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "赵然", password: crypto.randomUUID() })
  const project = await post("projects", { name: "桌面应用" })

  const origin = url + "/?project="+project.id+"&view=bots"
  const create = (path,data) => post("projects/"+project.id+"/"+path,{operationId:crypto.randomUUID(),...data})

  const credentials = {name:"沈蓉", password:crypto.randomUUID()}
  const person = await post("users", credentials)
  await create("grants", {subjectType:"user", subjectId:person.id, role:"dispatcher"})
  const {code} = await create("pair", {})
  const {deviceId} = await post("client/register", {code, name:"设计工作站", workspace:"design", harness:"ACP"})
  const other = await browser.newPage()
  other.setDefaultTimeout(8000)
  other.on("pageerror", error => errors.push(error.message))
  const login = await other.request.post(url+"/api/login",{data:credentials})
  assert.ok(login.ok())
  const modal = page.locator("#modal")
  const save = async () => {
    const saved = page.waitForResponse(r => r.url().endsWith("/bots") && r.request().method() === "POST")
    await modal.locator("#save-agent").click()
    const response = await saved
    assert.ok(response.ok(), await response.text())
    return response.json()
  }
  await page.goto(origin)
  await page.locator("#new-bot").click()
  await modal.locator('[data-runtime="legacy"]').click()
  await modal.locator("#agent-continue").click()
  await modal.locator("[name=name]").fill("设计审查员")
  await modal.locator("[name=instructions]").fill("检查设计文件与实现是否一致。")
  const access = mode => modal.locator('[name=accessMode][value="'+mode+'"]')
  assert.ok(await access("project").isChecked())
  await access("private").check()
  const restricted = await save()
  assert.equal(restricted.access.mode,"private")
  await modal.locator("#agent-complete").waitFor()
  await page.keyboard.press("Escape")
  const direct = await create("bots",{name:"开发",instructions:"实现页面",deviceId})
  const plan = () => create("workflows",{name:"开发和审查",steps:[direct,restricted].map(a=>({
    name:a.name,botId:a.id,botRevision:a.revision,mode:"text",
  }))})
  const profile = origin + "&agent=" + restricted.id
  const options = async () => {
    await other.goto(url+"/?project="+project.id+"&view=board")
    await other.locator("#new-ticket").click()
    await other.locator("#modal [name=assigneeId]").waitFor()
    return other.locator("#modal [name=assigneeId] option").evaluateAll(nodes=>nodes.map(o=>o.value))
  }
  const first = await plan()
  await other.goto(profile)
  await other.getByText("你没有该智能体的调用权限。").waitFor()
  assert.equal(await other.locator("#agent-ticket,#agent-chat").count(),0)
  const before = await options()
  assert.ok(before.includes("bot:"+direct.id))
  assert.ok(!before.includes("bot:"+restricted.id))
  assert.ok(!before.includes("workflow:"+first.id))

  await page.goto(profile)
  await page.locator('#agent-detail [aria-label="编辑智能体"]').click()
  assert.ok(await access("private").isChecked())
  await access("members").check()
  await modal.locator("#save-agent").click()
  await modal.getByText(/请至少选择一名派工成员/).waitFor()
  await modal.locator('[name=accessMember][value="'+person.id+'"]').check()
  assert.ok(await modal.getByText(/请至少选择一名派工成员/).isHidden())
  if (process.env.DUBHIVE_TEST_SHOTS) await page.screenshot({path:join(process.env.DUBHIVE_TEST_SHOTS,"agent-access.png")})
  Object.assign(restricted,await save())
  assert.deepEqual(restricted.access.memberIds,[person.id])
  const second = await plan()
  await other.goto(profile)
  await other.locator("#agent-ticket").waitFor()
  const after = await options()
  assert.ok(after.includes("bot:"+restricted.id))
  assert.ok(after.includes("workflow:"+second.id))
  assert.ok(!after.includes("workflow:"+first.id))
  assert.deepEqual(errors,[])
})
