import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"

test("workspace plugin install, consent and configuration remain independent of project ownership", { timeout: 90000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "dubhive-plugin-ui-"))
  // A local registry boundary keeps the browser test independent of public package listings.
  const server = spawn("bun", ["-e", `
    import { createServer } from "./apps/server/index.js"
    import pkg from "./examples/npm-plugin/package.json"
    let searches = 0
    async function npmFetch(url) {
      const query = new URL(url).searchParams
      if (url.endsWith("/unavailable/latest")) return new Response(null,{status:503})
      if (url.endsWith("/latest")) {
        return Response.json({...pkg,dist:{integrity:"sha512-"+ "A".repeat(86)+"=="}})
      }
      if (++searches===1) return new Response(null,{status:503})
      if (searches===2) return Response.json({objects:[{package:{name:pkg.name}},{package:{name:"unavailable"}}],total:2})
      return Response.json({objects:query.get("from")==="0" ? [{package:{name:pkg.name}}] : [],total:2})
    }
    const server = createServer({ npmFetch })
    console.log(server.url)
  `], {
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
  async function post(path, data) {
    const response = await page.request.post(url + "/api/" + path, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await post("setup", { name:"Owner", password:crypto.randomUUID() })
  await page.goto(url + "/?view=agents")
  await page.locator("#rail").getByText("插件管理").click()
  const requests = []
  page.on("request",req=>{if(req.url().includes("/plugins/npm?")) requests.push(req.url())})
  const rows = page.locator("#page [data-plugin]")
  await rows.first().waitFor()
  assert.equal(await rows.count(),1)
  assert.equal(await rows.getAttribute("data-plugin"),"bamboo")
  await rows.getByText("官方预装").waitFor()
  await rows.getByText("Official",{exact:true}).waitFor()
  const open = () => page.getByRole("button",{name:"安装插件",exact:true}).click()
  const save = () => modal.locator('[type="submit"]').click()
  await open()
  const entry = { apiVersion:1, id:"x-sample", name:"Sample", version:"1.0.0", description:"处理项目工单" }
  const form = modal.locator("[name=manifest]")
  await form.fill('{"id"')
  await save()
  await modal.getByText(/检查插件清单/).waitFor()
  await form.fill(JSON.stringify({...entry,command:"disallowed"}))
  await save()
  await modal.getByText(/只接受公开/).waitFor()
  await modal.locator('[type="file"]').setInputFiles({
    name:"plugin.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(entry)),
  })
  await page.waitForFunction(() => document.querySelector("[name=manifest]")?.value.includes("处理项目工单"))
  await save()
  const plugin = page.locator('[data-plugin="x-sample"]')
  await plugin.getByText("已停用").waitFor()
  assert.equal(await plugin.getByText("Official",{exact:true}).count(),0)
  await modal.getByRole("heading",{name:"Sample"}).waitFor()
  await modal.getByText("在执行设备上接入").click()
  assert.deepEqual(JSON.parse(await modal.locator("pre").innerText()).harness.manifest,entry)
  assert.equal(await modal.locator("[name=enabled]").isChecked(),false)
  await modal.locator("[name=allowMcp]").check()
  await modal.locator("[name=allowModel]").uncheck()
  await modal.locator("[name=allowNativeProjects]").check()
  await modal.locator("[name=enabled]").check()
  await save()
  await plugin.getByText("已启用").waitFor()
  await page.reload()
  await plugin.getByText("MCP · 原生项目").waitFor()
  await page.getByRole("searchbox",{name:"搜索插件"}).fill("x-samp")
  assert.equal(await rows.count(),1)
  await plugin.getByRole("button",{name:"停用",exact:true}).click()
  await modal.getByText("确认停用").click()
  await plugin.getByText("已停用").waitFor()
  await open()
  await form.fill(JSON.stringify({...entry,id:"x-reader",name:"Reader"}))
  await save()
  await modal.getByRole("heading",{name:"Reader"}).waitFor()
  await page.keyboard.press("Escape")
  const bamboo = page.locator('[data-plugin="bamboo"]')
  await bamboo.getByRole("button",{name:"配置 Bamboo"}).click()
  await modal.locator("[name=allowModel]").uncheck()
  await save()
  await bamboo.getByText("MCP · 原生项目").waitFor()

  const tab = name => page.getByRole("group",{name:"发现插件"}).getByRole("button",{name,exact:true})
  await tab("官方插件").click()
  assert.equal(await page.locator("[data-listing=bamboo]").count(),0)
  for (const id of ["codex","claude","qoder","zcode","kimi"]) {
    const entry = page.locator("[data-listing="+id+"]")
    await entry.getByText("Official",{exact:true}).waitFor()
    assert.ok(await entry.getByRole("button",{name:"安装",exact:true}).isEnabled())
  }
  const official = page.locator('[data-listing="x-opencode-project"]')
  await official.getByText("Official",{exact:true}).waitFor()
  await official.getByRole("button",{name:"安装",exact:true}).click()
  await modal.getByText(/单独核实设备/).waitFor()
  await save()
  const projects = page.locator('[data-plugin="x-opencode-project"]')
  await projects.getByText("已停用").waitFor()
  await projects.getByText("Official",{exact:true}).waitFor()
  await modal.getByRole("heading",{name:"OpenCode Projects"}).waitFor()
  await page.keyboard.press("Escape")
  assert.deepEqual(requests,[])

  await tab("npm 社区").click()
  await page.getByRole("button",{name:"重试",exact:true}).click()
  await page.getByText("部分包信息未能加载",{exact:false}).waitFor()
  await page.getByRole("button",{name:"重试",exact:true}).click()
  await page.getByRole("button",{name:"加载更多"}).click()
  const community = page.locator('[data-listing="@example/dubhive-review"]')
  await community.getByText("Example Review").waitFor()
  assert.equal(await community.getByText("Official").count(),0)
  await page.getByRole("button",{name:"刷新 npm 目录"}).click()
  await page.getByRole("searchbox",{name:"搜索插件"}).fill("absent")
  await page.getByRole("button",{name:"清除搜索"}).click()
  await community.getByRole("button",{name:"安装",exact:true}).click()
  const pkg = modal.getByRole("link",{name:"@example/dubhive-review@1.0.0"})
  assert.equal(await pkg.getAttribute("href"),"https://www.npmjs.com/package/@example/dubhive-review/v/1.0.0")
  await modal.getByText(/未经 DubHive 官方审核/).waitFor()
  await save()
  const installed = page.locator('[data-plugin="x-example-review"]')
  await installed.getByText("已停用").waitFor()
  await installed.getByText("npm 社区").waitFor()
  assert.equal(await installed.getByText("Official").count(),0)
  await pkg.waitFor()
  await page.keyboard.press("Escape")
  await tab("npm 社区").click()
  assert.ok(await community.getByRole("button",{name:"已安装"}).isDisabled())
  assert.deepEqual(requests.map(path=>new URL(path).searchParams.get("offset")),["0","0","0","1","0"])

  const project = await post("projects",{name:"研发"})
  const login = {name:"项目管理员",password:crypto.randomUUID()}
  const member = await post("users",login)
  await post("projects/"+project.id+"/grants",{subjectType:"user",subjectId:member.id,role:"owner"})
  const user = await browser.newPage()
  const response = await user.request.post(url+"/api/login",{data:login})
  assert.ok(response.ok())
  await user.goto(url+"/?view=plugins&project="+project.id)
  await user.locator('#page[data-view=projects]').waitFor()
  await user.goto(url+"/?view=agents")
  await user.locator('#page[data-view=agents]').waitFor()
  assert.equal(await user.locator("#rail").getByText("插件管理").count(),0)
  assert.equal((await user.request.post(url+"/api/plugins",{data:{action:"install",manifest:entry}})).status(),403)
  assert.deepEqual(errors,[])
})
