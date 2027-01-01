import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("account preferences follow the user across projects, keyboard shortcuts and sessions", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-preferences-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { ...process.env, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
  })
  t.after(async () => {
    if (server.kill()) await once(server, "close")
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(7500)
  const query = page.request
  async function post(path, data) {
    const res = await query.post(url + "/api/" + path, { data })
    assert.equal(res.status(), 200, await res.text())
    return res.json()
  }
  const password = crypto.randomUUID()
  await post("setup", { name: "Owner", password })
  const el = selector => page.locator(selector)
  const view = key => el("#page[data-view=" + key + "]").waitFor()
  const errors = []
  page.on("pageerror",e => errors.push(e.message))
  const project = await post("projects",{ name:"客户端" })
  await post("projects/"+project.id+"/tickets",{title:"修复滚动位置",operationId:crypto.randomUUID()})
  await post("users",{name:"Reader",password})
  await page.goto(url)
  await el("#account").click()
  await el("#account-preferences").click()
  await view("preferences")
  const choose = async value => {
    const selector = '.pref-choice[data-value="'+value+'"]'
    await el(selector).click()
    await el(selector+'[aria-pressed=true]').waitFor()
  }
  const section = key => el('#rail [data-view='+key+']').click()
  await choose("preview")
  await section("appearance")
  const height = () => el("#rail .nav-link").first().evaluate(x=>x.offsetHeight)
  const standard = await height()
  await choose("comfortable")
  assert.ok(await height() > standard)
  await choose("compact")
  assert.ok(await height() < standard)
  await choose("system")
  await page.emulateMedia({colorScheme:"dark"})
  await el("html[data-theme=dark]").waitFor()
  await page.emulateMedia({colorScheme:"light"})
  await el("html[data-theme=light]").waitFor()
  await section("shortcuts")
  await el("#key-search").click()
  const capture = el("#modal .pref-key")
  await capture.press("c")
  await el("#modal").getByText(/已用于/).waitFor()
  await capture.press("Shift+F")
  await el("#modal button[type=submit]").click()
  await el("#key-search").filter({hasText:"F"}).waitFor()
  await page.keyboard.press("Shift+F")
  await el("#modal [type=search]").press("c")
  assert.equal(await el("#modal [type=search]").inputValue(),"c")
  await el("#modal [type=search]").fill("")
  await page.keyboard.press("Escape")
  await el("#dock-work").click()
  const row = el("#page [data-ticket]").first()
  await row.click()
  await el("#modal.drawer").waitFor()
  await page.keyboard.press("Escape")
  await view("issues")
  await el("#compose").click()
  assert.equal(await el("#modal [name=projectId]").inputValue(),"")
  await page.keyboard.press("Escape")
  await row.click({modifiers:["Shift"]})
  await view("ticket")
  await el("#return-ticket").click()
  await view("issues")
  await page.keyboard.press("Control+,")
  await view("preferences")
  await section("shortcuts")
  await el("#keys-reset").click()
  await el("#key-search").filter({hasText:"K"}).waitFor()
  await post("logout",{})
  await post("login",{ name:"Reader",password })
  await page.goto(url+"/?view=appearance")
  await view("appearance")
  await el("html[data-theme=dark][data-density=standard]").waitFor()
  await post("logout",{})
  await post("login",{ name:"Owner",password })
  await page.reload()
  await el("html[data-theme=light][data-density=compact]").waitFor()
  assert.deepEqual(errors,[])
})
