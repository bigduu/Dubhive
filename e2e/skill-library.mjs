import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("import and version a project Skill, pin its history and keep local CLI access separate", { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-skill-library-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { PATH: process.env.PATH, HOME: home, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let browser
  t.after(async () => {
    if (browser) {
      await Promise.all(browser.contexts().map(context => context.close()))
      await browser.close()
    }
    if (server.kill()) await once(server, "close")
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const owner = await browser.newPage(), reader = await browser.newPage()
  const errors = []
  for (const page of [owner, reader]) {
    page.setDefaultTimeout(8000)
    page.on("pageerror", error => errors.push(error.message))
  }
  async function post(page, path, data) {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  const password = crypto.randomUUID()
  await post(owner, "setup", { name: "项目负责人", password })
  const user = await post(owner, "users", { name: "查看者", password })
  await post(reader, "login", { name: user.name, password })
  const project = await post(owner, "projects", { name: "交付" })
  const other = await post(reader, "projects", { name: "规划" })
  await post(owner, "projects/" + project.id + "/grants", { role: "viewer", subjectType: "user", subjectId: user.id })
  const library = p => url + "/?project=" + p.id + "&view=skills"
  const board = async (page, p) => (await page.request.get(url + "/api/board?project=" + p.id)).json()
  const modal = owner.locator("#modal")
  const field = name => modal.locator("[name=" + name + "]")
  const submit = () => modal.locator("button[type=submit]").click()
  const preview = owner.locator(".skill-text")
  const first = "---\nname: 发布核查\ndescription: 发版前使用\n---\n# 核查\n记录版本号。"
  const second = first + "\n补充变更记录。"

  await owner.goto(url+"/?project="+project.id+"&view=knowledge")
  await owner.locator("#new-folder").click()
  await field("title").fill("发布规范")
  await submit()
  await owner.locator(".kb-folder .kb-item").getByText("发布规范").waitFor()
  await owner.getByLabel("在此添加知识").click()
  await field("title").fill("校验项")
  await field("content").fill("旧版内容")
  await submit()
  await owner.locator(".kb-preview .kb-text").getByText("旧版内容").waitFor()
  await owner.locator("#edit-note").click()
  await field("content").fill("编辑后内容")
  await submit()
  await owner.locator(".kb-preview .kb-text").getByText("编辑后内容").waitFor()
  await owner.locator("#knowledge-history").click()
  await modal.locator(".kb-version[value='1']").click()
  await modal.getByText("旧版内容").waitFor()
  await submit()
  await owner.locator("#page .kb-preview").getByText("v3").waitFor()
  assert.equal(await owner.locator("#page .kb-preview .kb-text").innerText(),"旧版内容")
  await reader.goto(owner.url())
  await reader.locator("#knowledge-history").click()
  await reader.locator(".kb-version[value='1']").waitFor()
  assert.equal(await reader.locator("#modal button[type=submit]").count(),0)

  await owner.goto(library(project))
  await owner.locator("#import-skill").click()
  await modal.getByLabel("选择 SKILL.md").setInputFiles({
    name: "SKILL.md", mimeType: "text/markdown", buffer: Buffer.from(first),
  })
  await modal.getByText(/已在本地读取/).waitFor()
  assert.equal(await field("name").inputValue(), "发布核查")
  assert.equal(await field("description").inputValue(), "发版前使用")
  assert.equal(await field("text").inputValue(), first)
  assert.deepEqual((await board(owner, project)).projectSkills, [])
  await submit()
  assert.equal(await preview.textContent(), first)
  await owner.locator("#edit-skill").click()
  await field("text").fill(second)
  await modal.getByLabel("添加参考文件").setInputFiles({name:"example.md",mimeType:"text/markdown",buffer:Buffer.from("参考案例")})
  await modal.getByText("example.md").waitFor()
  await submit()
  await owner.locator('[data-rev="2"][aria-pressed=true]').waitFor()
  assert.equal(await preview.textContent(), second)
  await owner.locator(".skill-reference summary").getByText("example.md").waitFor()
  const [pack] = await Promise.all([owner.waitForEvent("download"),owner.locator("#download-skill-package").click()])
  assert.equal(pack.suggestedFilename(),"skill-v2.json")
  await owner.locator('[data-rev="1"]').click()
  await owner.reload()
  assert.equal(await preview.textContent(), first)
  const historical = owner.url()
  const id = new URL(historical).searchParams.get("skill")
  assert.equal(new URL(historical).searchParams.get("revision"), "1")

  await owner.locator("#use-skill").click()
  await modal.locator("#agent-draft").click()
  assert.ok(await field("projectSkill").isChecked())
  assert.equal(await modal.getByLabel("发布核查 版本").inputValue(), "1")
  await field("name").fill("发版助手")
  await field("instructions").fill("按版本核对发布说明。")
  // A second project change can supersede the post-save read before the
  // completion dialog opens. Hold both real responses until the reads overlap.
  await owner.evaluate(() => {
    const original = window.fetch
    const reads = window.pendingBoards = []
    let saved = false
    window.fetch = async (...args) => {
      const response = await original(...args)
      if (response.url.endsWith("/bots") && response.ok) saved = true
      if (saved && response.url.includes("/api/board?")) await new Promise(resolve => reads.push(resolve))
      return response
    }
    window.resumeBoards = () => {
      window.fetch = original
      reads.forEach(release => release())
    }
  })
  await submit()
  await owner.waitForFunction(() => window.pendingBoards.length > 0)
  await post(owner, "projects/" + project.id + "/tickets", { title:"核对发布计划", operationId:crypto.randomUUID() })
  await owner.waitForFunction(() => window.pendingBoards.length > 1)
  await owner.evaluate(async () => {
    window.pendingBoards[0]()
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    window.resumeBoards()
  })
  await modal.locator("#agent-complete").waitFor()
  const { bots, projectSkills } = await board(owner, project)
  assert.equal(projectSkills[0].revision, 2)
  assert.deepEqual(projectSkills[0].versions.map(v => v.text), [first, second])
  assert.deepEqual(bots[0].projectSkills, [{ id, revision: 1 }])
  assert.deepEqual(bots[0].skills, [])
  assert.equal(bots[0].deviceId, null)

  await reader.goto(historical)
  assert.equal(await reader.locator(".skill-text").textContent(), first)
  await reader.locator('[data-rev="2"]').click()
  assert.equal(await reader.locator(".skill-text").textContent(), second)
  const linked = reader.locator(".skill-aside button").filter({ hasText: "发版助手" })
  await linked.getByText("v1", { exact: true }).waitFor()
  assert.equal(await reader.locator("#edit-skill, #use-skill").count(), 0)
  await reader.locator("#skill-back").click()
  await reader.locator(".skill-row").waitFor()
  assert.equal(await reader.locator("#new-skill, #import-skill").count(), 0)
  await reader.goto(library(other) + "&skill=" + id)
  await reader.getByText("本项目没有这份 Skill", { exact: true }).waitFor()
  assert.deepEqual((await board(reader, other)).projectSkills, [])

  await owner.goto(library(project))
  await owner.getByRole("button", { name: "设备本地", exact: true }).click()
  await owner.getByRole("button", { name: "查看设备接入指南" }).click()
  const guide = owner.locator(".cli-layout")
  await guide.getByText("在同一台机器连接多个项目", { exact: true }).click()
  await guide.getByText("./dubhive --profile qa status", { exact: true }).waitFor()
  await guide.getByText("./dubhive --profile qa service status", { exact: true }).waitFor()
  await guide.getByText("同时登记本地 Skill", { exact: true }).click()
  const inspect = "./dubhive skills inspect --file ./SKILL.md"
  const example = guide.locator(".guide-command").filter({hasText:inspect})
  await example.waitFor()
  assert.doesNotMatch(await guide.innerText(),/\bCLI\b/)
  assert.equal(await guide.locator(".guide-step").count(),3)
  await owner.context().grantPermissions(["clipboard-read","clipboard-write"],{origin:new URL(owner.url()).origin})
  await example.getByRole("button",{name:"复制命令"}).click()
  await example.getByRole("status").waitFor()
  assert.equal(await owner.evaluate(()=>navigator.clipboard.readText()),inspect)
  await owner.locator("#cli-connect").click()
  assert.ok((await modal.locator("#connect-command").textContent()).includes("dubhive connect"))
  await modal.locator(".connect-options summary").click()
  await modal.getByText("--skill", { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
