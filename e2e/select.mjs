import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("desktop single-selects in a modal and a scrollable table popup", { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-select-"))
  const server = spawn("bun", ["apps/server/index.js"], {
    env: { PATH: process.env.PATH, HOME: home, DUBHIVE_HOME: home, DUBHIVE_PORT: "0" },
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
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const response = await page.request.post(url + "/api/setup", { data: { name: "管理员", password: crypto.randomUUID() } })
  assert.ok(response.ok(), await response.text())

  const panelColors = new Set()
  for (const fallback of [false, true]) {
    if (fallback) await page.addInitScript(() => {
      // Exercise the real popover path without depending on another installed browser.
      const supports = CSS.supports.bind(CSS)
      CSS.supports = (...args) => !args[0].includes("base-select") && supports(...args)
    })
    await page.goto(url)
    if (fallback) await page.locator("#theme").click()
    await page.locator("#first-project").click()
    const modal = page.locator("#modal")
    const select = modal.locator("select[name=status]")
    const rows = el => fallback ? page.locator("#select-options [role=option]") : el.locator("option")
    const open = el => el.evaluate(el => el.matches(":open") || el.getAttribute("aria-expanded") === "true")
    assert.equal(await page.locator("html").getAttribute("data-picker"), fallback ? "fallback" : "native")
    assert.ok(await modal.locator("select[name=leadId]").isDisabled())
    await select.evaluate(el => {
      for (const name of ["input", "change"]) el.form.addEventListener(name, e => {
        if (e.target === el) el.dataset.events = (el.dataset.events ?? "") + name
      })
    })
    await select.click()
    assert.ok(await open(select))
    const style = await select.evaluate(el => {
      const menu = document.querySelector("#select-options")
      const styles = menu ? getComputedStyle(menu) : getComputedStyle(el, "::picker(select)")
      const selected = menu?.querySelector("[aria-selected=true]") ?? el.selectedOptions[0]
      const mark = getComputedStyle(selected, "::after")
      return [getComputedStyle(el).borderRadius, styles.borderRadius, getComputedStyle(selected).borderRadius,
        mark.borderRightColor, mark.borderRightWidth, styles.backgroundColor]
    })
    assert.ok(style.slice(0, 3).every(s => parseFloat(s) >= 5), JSON.stringify(style))
    assert.notEqual(style[3], "rgba(0, 0, 0, 0)")
    assert.ok(parseFloat(style[4]) >= 1)
    panelColors.add(style[5])
    await rows(select).nth(1).click()
    assert.equal(await select.inputValue(), "in_progress")
    assert.equal(await select.getAttribute("data-events"), "inputchange")
    assert.equal(await select.evaluate(el => new FormData(el.form).get(el.name)), "in_progress")
    await select.press("Enter")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Escape")
    assert.ok(await modal.isVisible())
    assert.equal(await open(select), false)
    assert.equal(await select.inputValue(), "in_progress")
    await select.press("Space")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    assert.equal(await select.inputValue(), "paused")
    await select.selectOption("completed")
    assert.equal(await select.getAttribute("data-events"), "inputchange".repeat(3))
    await select.click()
    await modal.locator("[name=name]").click({ position: { x: 12, y: 12 } })
    assert.equal(await open(select), false)
    await page.keyboard.press("Escape")
    await modal.waitFor({ state: "hidden" })

    // Add the app's popup after initialization. Its short scrollport must not
    // clip the listbox and its document-level Escape shortcut must wait.
    await page.evaluate(async () => {
      const { popup } = await import("/popup.js")
      const table = document.createElement("table")
      const select = document.createElement("select")
      select.id = "long-select"
      for (let i = 0; i < 60; i++) select.add(new Option("配置 " + i, i))
      select.options[1].disabled = true
      table.insertRow().insertCell().append(select)
      const trigger = document.createElement("button")
      trigger.id = "open-table"
      trigger.textContent = "查看配置"
      const wrap = popup(trigger, table, "end")
      wrap.style.cssText = "position:fixed;right:12px;bottom:80px;z-index:1000"
      table.style.cssText = "display:block;top:auto;bottom:100%;right:0;overflow:auto;max-height:70px"
      document.body.append(wrap)
    })
    const table = page.locator("#open-table")
    const long = page.locator("#long-select")
    await table.click()
    await long.click()
    const first = await rows(long).first().boundingBox()
    assert.ok(first.x >= 0 && first.x + first.width <= 1280 && first.y >= 0)
    assert.ok(first.y < (await long.boundingBox()).y)
    await page.keyboard.press("Escape")
    assert.ok(await long.isVisible())
    await long.press("Space")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    assert.equal(await long.inputValue(), "2")
    await long.click()
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    assert.equal(await long.inputValue(), "59")
    await page.keyboard.press("Escape")
    assert.ok(await long.isHidden())

    // The searchable picker shares geometry, styles and keyboard navigation
    // with the select fallback but Home/End still edit the search text.
    await page.evaluate(async () => {
      const { picker } = await import("/triage-picker.js")
      const field = picker("测试设备", "device", Array.from({length:20}, (_,i) => [String(i), "设备 " + i]), "0", true)
      field.id = "test-picker"
      field.style.cssText = "position:fixed;right:8px;bottom:10px;width:145px;z-index:1000"
      field.querySelector("select").options[1].disabled = true
      document.body.append(field)
    })
    const field = page.locator("#test-picker")
    const trigger = field.getByRole("combobox")
    await trigger.click()
    const search = field.getByRole("searchbox")
    const menu = field.locator(".triage-picker-menu")
    const menuStyle = element => [getComputedStyle(element).borderRadius, getComputedStyle(element).boxShadow]
    assert.deepEqual(await menu.evaluate(menuStyle), await page.locator("#open-table + .pop-body").evaluate(menuStyle))
    const box = await menu.boundingBox()
    assert.ok(box.y + box.height <= (await trigger.boundingBox()).y && box.x + box.width <= 1280)
    await search.fill("设备")
    await search.press("PageDown")
    await search.press("Home")
    assert.equal(await search.evaluate(el => el.selectionStart), 0)
    await search.press("Enter")
    assert.equal(await field.locator("select").inputValue(), "9")
    assert.ok(await trigger.evaluate(el => el === document.activeElement))

    // A stale dialog can become disabled or disappear during a live update.
    if (fallback) {
      await table.click()
      await long.click()
      assert.ok(await open(long))
      await long.evaluate(el => { el.disabled = true })
      assert.equal(await page.locator("#select-options").count(), 0)
      await long.evaluate(el => { el.disabled = false; el.multiple = true })
      await long.click()
      assert.equal(await page.locator("#select-options").count(), 0)
    }
  }
  assert.equal(panelColors.size, 2)
  await page.setViewportSize({ width: 390, height: 790 })
  await page.waitForSelector("html:not([data-picker])")
  assert.deepEqual(errors, [])
})
