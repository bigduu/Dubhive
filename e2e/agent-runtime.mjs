import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"
import { enableOfficial } from "./helpers/official.mjs"

test("agent runtime search and returning from workspace pairing keep the original configuration", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-runtime-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { HOME: home, PATH: process.env.PATH, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
  })
  let browser, page
  t.after(async () => {
    try {
      await page?.close()
      await browser?.close()
    } finally {
      if (server.kill()) await once(server, "close")
      await rm(home, { recursive: true, force: true })
    }
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  async function post(path, data, token) {
    const headers = token ? { authorization: "Bearer " + token } : {}
    const response = await page.request.post(url + "/api/" + path, { data, headers })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name: "Owner", password: crypto.randomUUID() })
  await enableOfficial(post,"codex","claude")

  const project = await post("projects", { name: "设计组" })
  const harnesses = [
    { id: "codex", name: "Codex", status: "ready", supportsMcp: true },
    { id: "claude", name: "Claude Code", status: "login_required", supportsMcp: false },
  ]
  const register = (code, name) => post("client/register", {
    code, name, machine: "Studio", workspace: "产品开发", harness: "Codex", defaultHarnessId: "codex", harnesses,
  })
  const poll = token => post("client/poll", { sharedProjects: true, defaultHarnessId: "codex", harnesses }, token)
  const initial = await post("library/pair", { operationId: crypto.randomUUID() })
  const first = await register(initial.code, "测试机")
  await page.goto(url + "/?view=agents")
  await page.locator("#library-create").click()
  const modal = page.locator("#modal")
  const search = modal.locator("#runtime-search")
  const connect = modal.locator("#agent-connect")
  const next = modal.locator("#agent-continue")
  await modal.getByText("离线排队").waitFor()
  assert.match(await modal.innerText(), /设备上线后执行/)
  assert.ok(await modal.locator("[data-runtime=codex] input").isEnabled())
  await poll(first.token)
  await modal.getByText("在线", { exact: true }).waitFor()
  await search.fill("Studio Kimi")
  await modal.locator("#runtime-clear").click()
  assert.equal(await search.inputValue(), "")
  await search.fill("Claude 测试机")
  assert.ok(await modal.locator("[data-runtime=codex]").isHidden())
  assert.ok(await modal.locator("[data-runtime=claude] input").isDisabled())
  assert.ok(await next.isDisabled())
  assert.match(await modal.innerText(), /0 个可用/)
  assert.match(await modal.innerText(), /harnesses --refresh/)
  await search.fill("测试机 codex")
  await modal.locator("[data-runtime=codex]").click()
  harnesses[0].status = "login_required"
  await poll(first.token)
  await modal.locator("[data-runtime=codex] input:disabled").waitFor()
  assert.ok(await next.isDisabled())
  harnesses[0].status = "ready"
  await poll(first.token)
  await modal.locator("[data-runtime=codex] input:enabled").waitFor()
  assert.ok(await next.isDisabled())
  await modal.locator("[data-runtime=codex]").click()
  await next.click()
  const name = modal.locator("[name=name]")
  await name.fill("交付审校")
  await modal.locator("[name=instructions]").fill("复核交付内容并列出遗漏。")
  await modal.locator("#agent-change-runtime").click()
  await search.fill("codex")
  await connect.click()
  await modal.getByText("返回选择", { exact: true }).click()
  assert.equal(await search.inputValue(), "codex")
  assert.ok(await next.isEnabled())
  await connect.click()
  await page.keyboard.press("Escape")
  await next.click()
  assert.equal(await name.inputValue(), "交付审校")
  await modal.locator("#agent-change-runtime").click()
  await search.fill("测试机")
  await connect.click()
  await modal.locator("button[type=submit]").click()
  const code = await modal.locator(".pair-code code").textContent()
  const second = await register(code, "交付工作站")
  await poll(second.token)
  await modal.getByText("设备已在线", { exact: true }).waitFor()
  await modal.locator("#paired-return").click()
  assert.equal(await search.inputValue(), "")
  assert.ok(await next.isDisabled())
  const paired = modal.locator(".runtime-group").first()
  assert.match(await paired.innerText(), /交付工作站/)
  await paired.locator("[data-runtime=codex]").click()
  await next.click()
  assert.equal(await name.inputValue(), "交付审校")
  assert.equal(await modal.locator("[name=deviceId]").inputValue(), second.deviceId)
  assert.equal(await modal.locator("[name=instructions]").inputValue(), "复核交付内容并列出遗漏。")
  await modal.locator("#save-agent").click()
  await modal.locator("#agent-complete").waitFor()
  assert.equal(new URL(page.url()).searchParams.has("project"), false)
  const board = await (await page.request.get(url + "/api/board?project=" + project.id)).json()
  assert.equal(board.devices.length, 0)
  assert.equal(board.bots.length, 0)
  assert.deepEqual(errors, [])
})
