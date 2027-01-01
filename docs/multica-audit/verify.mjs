// Usage: node docs/multica-audit/verify.mjs [Multica-source-root]
// Read only the captured manifest keys, local source trees and the Markdown tables.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
const read = path => readFileSync(path, "utf8")
const doc = path => read(join(here, path))
const saved = JSON.parse(doc("web-routes.json"))
const pages = doc("逐页对照.md")
const sub = doc("子页面与弹层.md")
const other = doc("其他端与系统路由.md")
const keys = text => [...text.matchAll(/^\| \x60([^\x60]+)\x60 \|/gm)].map(m => m[1])
const section = (text, heading) => {
  const start = text.indexOf("\n## " + heading)
  assert.ok(start >= 0, heading)
  return text.slice(start + 4).split("\n## ")[0]
}
function compare(label, found, expected) {
  assert.equal(new Set(found).size, found.length, label + " 有重复项")
  assert.deepEqual(found.toSorted(), expected.toSorted(), label)
  console.log(label, found.length)
}
const system = keys(section(other, "Web 构建物"))
const routes = keys(pages)
const publicPath = file => file.replace(/\/(?:page|route)$/, "").replace(/\/\([^/]+\)/g, "") || "/"
const pageKeys = saved.routes.filter(key => key.endsWith("/page") && !key.startsWith("/_"))
compare("构建路由", [...routes, ...system], saved.publicPaths)
compare("应用页面", routes, pageKeys.map(publicPath))
compare("资源与框架路由", system, saved.routes.filter(key => !pageKeys.includes(key)).map(publicPath))
const stats = [0, 0, 0]
for (const sectionName of ["工作区", "登录、引导、授权与回调", "公开站点"]) {
  const entries = section(pages, sectionName).split("\n").filter(row => row.startsWith("| " + String.fromCharCode(96)))
  const counts = ["已支持", "部分", "未实现"].map(status => entries.filter(entry => entry.split("|")[4].trim() === status).length)
  assert.equal(counts.reduce((a, b) => a + b), entries.length)
  counts.forEach((count, i) => { stats[i] += count })
  const summary = pages.split("\n").find(row => row.startsWith("| " + sectionName))
  assert.ok(summary.endsWith([entries.length, ...counts].join(" | ") + " |"), sectionName)
}
assert.ok(pages.includes("| 全部 | " + [routes.length, ...stats].join(" | ") + " |"))
console.log("已支持、部分、未实现", stats.join(" / "))

const baseline = "2f7c03173385a34bb6e7dc74b9b86e7d3447506a"
const repo = resolve(here, "../..")
const git = args => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
let pinned = true
try {
  git(["cat-file", "-e", baseline + "^{commit}"])
} catch {
  pinned = false
  console.warn("缺少 DubHive 历史对象，使用当前工作目录核对链接和导航")
}
const local = path => pinned ? git(["show", baseline + ":" + path]) : read(join(repo, path))
const reverse = section(pages, "反查 DubHive")
const sections = new Set()
for (const [file, key] of [["shell", "workspace"], ["app", "tabs"]]) {
  const body = local("apps/web/" + file + ".js").split("const " + key + " = {")[1].split("\n}")[0]
  for (const [, name] of body.matchAll(/(\w+): \[/g)) {
    assert.ok(reverse.includes(String.fromCharCode(96) + name + String.fromCharCode(96)), name)
    sections.add(name)
  }
}
console.log("DubHive 主导航和项目标签", sections.size)
function verifyCounts(table, prefix, index, expected) {
  const entries = table.split("\n").filter(row => row.startsWith("| " + String.fromCharCode(96)))
  const counts = ["已支持", "部分", "未实现"].map(status => entries.filter(row => row.split("|")[index].trim() === status).length)
  assert.deepEqual(counts, expected, prefix)
  assert.equal(entries.length, counts.reduce((a, b) => a + b), prefix)
}
verifyCounts(section(sub, "页面内部"), "操作和模式", 3, [10, 18, 25])
const settings = section(sub, "设置的").split("\n### ")
verifyCounts(settings[0], "设置一级项", 3, [1, 8, 12])
verifyCounts(settings[1], "设置二级项", 3, [2, 2, 6])
verifyCounts(section(sub, "全局弹层"), "注册弹层", 3, [7, 3, 12])
verifyCounts(section(sub, "57 个具名"), "具名弹层文件", 3, [7, 12, 38])
verifyCounts(section(other, "移动端的"), "移动端", 3, [22, 15, 10])
const references = new Map()
for (const text of [pages, sub, other]) {
  assert.ok(!text.includes("undefined"))
  for (const [, file, line] of text.matchAll(/\]\((\.\.\/\.\.\/apps\/[^\s)]+)#L(\d+)\)/g)) {
    if (!references.has(file)) references.set(file, local(file.slice(6)).split("\n").length)
    assert.ok(Number(line) <= references.get(file), file + " 行号 " + line)
  }
}
console.log("DubHive 引用文件", references.size)

if (process.argv[2]) {
  const root = resolve(process.argv[2])
  const source = path => read(join(root, path))
  const files = dir => readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).map(s => s.replaceAll("\\", "/"))
  const web = files("apps/web/app").filter(path => /(^|\/)page\.tsx$/.test(path))
  compare("源码页面", web.map(path => "/" + path.slice(0, -4)), pageKeys)
  const cases = p => [...source(p).matchAll(/case "([^"]+)":/g)].map(m => m[1])
  const groups = source("packages/views/settings/components/use-settings-tabs.ts")
  const device = [...groups.matchAll(/value: "([^"]+)"/g)].map(m => m[1])
  const extension = source("packages/ee/secret-scanning/components.tsx").match(/settings: \{ value: "([^"]+)"/)[1]
  compare("设置一级项", keys(section(sub, "设置的").split("\n### ")[0]),
    [...cases("packages/views/settings/components/settings-page.tsx"), ...device, extension])
  compare("注册弹层", keys(section(sub, "全局弹层")), cases("packages/views/modals/registry.tsx"))
  const dialogs = files("packages/views").filter(s => /-(dialog|modal|drawer|sheet|overlay)\.tsx$/.test(s))
  compare("具名弹层文件", keys(section(sub, "57 个具名")), dialogs.map(p => p.slice(0, -4)))
  const mobile = files("apps/mobile/app").filter(p => p.endsWith(".tsx") && !p.endsWith("_layout.tsx") && !p.includes(".test."))
  compare("移动端页面", keys(section(other, "移动端的")), mobile.map(p => p.slice(0, -4)))
  const desktop = source("apps/desktop/src/renderer/src/routes.tsx")
  const paths = [...desktop.matchAll(/path: "([^"]+)"/g)].map(m => m[1]).filter(p => p !== ":workspaceSlug")
  compare("桌面工作区", paths.map(p => "/[workspaceSlug]/" + p.replace(/:(\w+)/g, "[$1]")),
    [...routes.filter(p => p.startsWith("/[workspaceSlug]")), "/[workspaceSlug]/compose/[draftId]"])
  compare("独立文档站", keys(section(other, "桌面和文档站")), files("apps/docs/app").filter(p => /\/(route\.ts|page\.tsx)$/.test(p)))
  const legacy = source("apps/web/proxy.ts").match(/LEGACY_ROUTE_SEGMENTS = new Set\(\[([\s\S]+?)\]\)/)[1]
  for (const [, key] of legacy.matchAll(/"([^"]+)"/g)) assert.ok(section(other, "Web 路径").includes(key), key)
  const catalog = source("apps/web/features/landing/site/sitemap.ts").split("export const PLACEHOLDER_PAGES")[0]
  for (const [, slug] of catalog.matchAll(/slug: "([^"]+)"/g)) assert.ok(section(other, "Web 路径").includes(slug), slug)
  const agent = source("packages/views/agents/components/agent-advanced-settings.tsx")
  for (const [, key] of agent.matchAll(/\{ id: "([^"]+)", labelKey:/g)) assert.ok(sub.includes("?view=" + key), key)
  for (const row of pages.split("\n").filter(row => row.startsWith("| " + String.fromCharCode(96)))) {
    const ref = row.split("|")[7].match(/\x60([^\x60]+)\x60/)?.[1]
    if (ref) assert.ok([".tsx", "/index.ts"].some(end => existsSync(join(root, "packages/views", ref + end))), ref)
  }
} else {
  console.log("未提供 Multica 参考目录，已跳过源码比对")
}
