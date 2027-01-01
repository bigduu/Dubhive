import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("project planning, cross-project triage and personal ticket views", { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-collections-"))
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
  const member = await browser.newPage()
  const errors = []
  for (const p of [page, member]) {
    p.setDefaultTimeout(5000)
    p.on("pageerror", e => errors.push(e.message))
    p.on("response", r => { if (r.status() >= 400 && r.url().startsWith(url + "/api/")) errors.push(r.url()) })
  }
  async function post(p, path, data) {
    const res = await p.request.post(url + "/api/" + path, { data })
    assert.ok(res.ok(), await res.text())
    return res.json()
  }
  const board = async (p = page) => (await p.request.get(url + "/api/board")).json()
  const password = crypto.randomUUID()
  await post(page, "setup", { name: "项目负责人", password })
  const user = await post(page, "users", { name: "测试成员", password })
  await post(member, "login", { name: user.name, password })
  const a = await post(page, "projects", { name: "A 平台", priority: "high", status: "planned",
    startDate: "2028-05-01", targetDate: "2028-05-18" })
  const b = await post(page, "projects", { name: "B 发布", priority: "low", status: "paused" })
  const grant = (p, role) => post(page, "projects/" + p.id + "/grants", { role, subjectType: "user", subjectId: user.id })
  await grant(a, "viewer")
  await grant(b, "dispatcher")
  const create = (p, project, title, data) => post(p, "projects/" + project.id + "/tickets",
    { title, operationId: crypto.randomUUID(), ...data })
  const parent = await create(page, a, "核对发布清单", { labels: ["发布"], startDate: "2028-05-01", dueDate: "2028-05-10" })
  const other = await create(member, b, "收集反馈", { labels: ["发布"], dueDate: "2028-05-12" })
  const el = selector => page.locator(selector)
  const button = name => page.getByRole("button", { name, exact: true })
  const row = ticket => '[data-ticket="' + ticket.id + '"]'
  const display = () => el("#display").click()
  const mode = async key => {
    await display()
    await el('.layout-option[value="' + key + '"]').click()
  }
  const filter = async (key, value, kind = "issues") => {
    await el("#filter-" + kind).click()
    await el('[data-filter="' + key + '"]').click()
    await el('[data-option="' + value + '"]').click()
    await page.keyboard.press("Escape")
  }
  const submit = async () => {
    await el("#modal [type=submit]").click()
    await el("#modal").waitFor({ state: "hidden" })
  }
  const projects = () => el(".project-row .view-open").allTextContents()
  await page.goto(url + "/?view=projects")
  await el("[data-sort=name] button").click()
  assert.deepEqual(await projects(), [a.name, b.name])
  await el("[data-sort=name] button").click()
  assert.deepEqual(await projects(), [b.name, a.name])
  await filter("priority", "high", "projects")
  assert.deepEqual(await projects(), [a.name])
  await el(".clear-query").click()
  await display()
  await el("[name=projectGroup]").selectOption("status")
  const planned = el('[data-group-key="status/planned"]')
  await planned.getByText(a.name).waitFor()
  await planned.locator(".view-group-head").click()
  await planned.locator(".project-row").waitFor({ state: "hidden" })
  await mode("board")
  await el('[data-column=paused] [data-project-card="' + b.id + '"]').waitFor()
  await mode("swimlane")
  assert.equal(await el(".portfolio-swimlane .project-tile").count(), 2)
  await mode("timeline")
  await el(".time-row").filter({ hasText: a.name }).locator(".time-bar").waitFor()
  await el(".time-row").filter({ hasText: b.name }).getByText("未设置日期").waitFor()

  // Open an actual ticket, subscribe, and create its child without reselecting the parent.
  await page.goto(url + "/?view=issues")
  const parentRow = el(".index-item").filter({ has:el(".index-row" + row(parent)) })
  await parentRow.hover()
  await parentRow.locator(".issue-peek").click()
  await el("#modal.drawer[open]").waitFor()
  assert.equal(new URL(page.url()).searchParams.get("view"), "issues")
  await page.keyboard.press("Escape")
  await el(".index-row" + row(parent)).click()
  await el("#follow-ticket").click()
  await el('#follow-ticket[aria-pressed=true]').waitFor()
  await el("#add-child-ticket").click()
  assert.equal(await el("#modal [name=parentId]").inputValue(), parent.id)
  const childTitle = "验证回滚流程"
  await el("#modal [name=title]").fill(childTitle)
  await submit()
  await el(".ticket-family .related-ticket").getByText(childTitle).waitFor()
  const child = (await board()).workIndex.find(t => t.title === childTitle)
  assert.equal(child.parentId, parent.id)
  await el(".ticket-family .related-ticket").click()
  await el("#ticket-detail h1").getByText(childTitle).waitFor()
  await el(".ticket-family .related-ticket").getByText(parent.title).click()
  await el("#ticket-detail h1").getByText(parent.title).waitFor()
  await page.goto(url + "/?view=subscribed")
  await el(".index-row" + row(parent)).waitFor()
  assert.equal(await el(".index-row").count(), 1)
  await el("[name=personalScope]").selectOption("created")
  await el(".index-row" + row(child)).waitFor()
  assert.equal(await el(row(other)).count(), 0)

  await page.goto(url + "/?view=issues")
  await filter("reading", "unread")
  assert.deepEqual(await el(".work-label").allTextContents(), [other.title])
  await el(".clear-query").click()
  await mode("table")
  await display()
  await el("[data-key=parent]").check()
  await el("[data-key=childCount]").check()
  await el("[name=sort]").selectOption("dueDate")
  await el("#sort-direction").click()
  await page.keyboard.press("Escape")
  assert.deepEqual(await el(".issue-row .view-open").allTextContents(), [other.title, parent.title, child.title])
  assert.equal(await el(row(parent) + " [data-field=childCount]").textContent(), "0 / 1")
  assert.equal(await el(row(child) + " [data-field=parent]").textContent(), parent.title)
  await display()
  await el("[name=issueGroup]").selectOption("project")
  await el('[data-group-key="project/' + a.id + '"] ' + row(child)).waitFor()
  await filter("labels", "tag:发布")
  assert.equal(await el(".issue-row").count(), 2)
  await el(".save-view").click()
  await el("#modal [name=name]").fill("发布安排")
  await submit()
  await el(".active-view").getByText("发布安排").waitFor()
  await page.reload()
  await el('[data-group-key="project/' + a.id + '"] ' + row(parent)).waitFor()
  assert.equal(await el(".issue-row [data-field=parent]").count(), 2)
  assert.equal(await el("[data-sort=dueDate]").getAttribute("aria-sort"), "descending")
  assert.equal(await el(row(child)).count(), 0)

  // Only the two matching tickets should change, including the one in another project.
  await page.getByLabel("选择全部可见工单").check()
  await button("批量编辑").click()
  assert.equal(await el("#modal [name=key] [value=assigneeId]").count(), 0)
  await el("#modal [name=next]").selectOption("urgent")
  await submit()
  await el(row(other) + " .priority.urgent").waitFor()
  const current = (await board()).workIndex
  assert.deepEqual(current.filter(t => t.priority === "urgent").map(t => t.id).sort(), [parent.id, other.id].sort())
  await page.goto(url + "/?view=issues")
  await mode("board")
  await el(".lane .ticket" + row(parent)).waitFor()
  await mode("swimlane")
  await display()
  await el("[name=issueGroup]").selectOption("parent")
  await el('[data-swimlane="' + parent.id + '"] ' + row(child)).waitFor()
  await mode("gantt")
  await el(row(parent) + " .gantt-bar").waitFor()
  await el(row(child)).getByText("未排期").waitFor()
  await button("月").click()
  await el('.gantt-zoom[aria-pressed=true]').getByText("月").waitFor()

  // A private project filter on a phone must stay scoped to the project, even for an OR rule.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url + "/?view=board&project=" + a.id)
  await mode("list")
  await display()
  await page.getByLabel("显示子工单").uncheck()
  assert.deepEqual(await el(".ticket-list .work-label").allTextContents(), [parent.title])
  await page.getByLabel("显示子工单").check()
  await page.keyboard.press("Escape")
  await el("#filter-issues").click()
  await el(".rule-advanced").click()
  await el("#modal [name=condition]").selectOption("or")
  await button("添加条件").click()
  const rule = async (index, key, value) => {
    const line = el("#modal .rule-line").nth(index)
    await line.locator("[name=dimension]").selectOption(key)
    await line.locator("summary").click()
    await line.locator('[data-option="' + value + '"]').click()
    await line.locator("summary").click()
  }
  await rule(0, "relation", "child")
  await rule(1, "priority", "urgent")
  await button("应用筛选").click()
  assert.deepEqual((await el(".ticket-list .work-label").allTextContents()).sort(), [parent.title, child.title].sort())
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

  // The same projects appear under a viewer/dispatcher account with independent access and state.
  await member.goto(url + "/?view=issues&layout=table")
  await member.getByLabel("选择全部可见工单").check()
  const edit = member.getByRole("button", { name: "批量编辑" })
  assert.equal(await edit.isDisabled(), true)
  await member.getByLabel("选择全部可见工单").uncheck()
  await member.locator(row(other) + " input").check()
  assert.equal(await edit.isEnabled(), true)
  await member.locator(row(parent) + " .view-open").click()
  await member.locator("#follow-ticket[aria-pressed=false]").waitFor()
  assert.equal(await member.locator("#add-child-ticket").count(), 0)
  await member.locator("#follow-ticket").click()
  await member.locator("#follow-ticket[aria-pressed=true]").waitFor()
  await member.locator("#follow-ticket").click()
  await member.locator("#follow-ticket[aria-pressed=false]").waitFor()
  assert.equal((await board()).workIndex.find(t => t.id === parent.id).subscribed, true)
  assert.deepEqual(errors, [])
})
