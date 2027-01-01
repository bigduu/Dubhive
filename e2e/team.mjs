import { pick } from "./helpers/picker.mjs"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { clientEndpoint } from '../apps/server/client-endpoint.js'

test('team invitation opens a separate HTTPS session and disabling the member closes it', { timeout: 40000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'dubhive-team-ui-'))
  let processHandle, browser
  t.after(async () => {
    await browser?.close()
    if (processHandle?.pid && processHandle.exitCode == null && processHandle.signalCode == null) {
      const closed = once(processHandle, 'close')
      processHandle.kill('SIGTERM')
      await closed
    }
    await rm(home, { recursive: true, force: true })
  })
  const team = 'https://127.0.0.1:0'
  const { tls } = clientEndpoint(home, team, '127.0.0.1')
  const cert = join(home, 'test.crt'), key = join(home, 'test.key')
  await writeFile(cert, tls.cert)
  await writeFile(key, tls.key, { mode: 0o600 })
  processHandle = spawn('bun', ['apps/server/index.js'], {
    cwd: resolve(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { PATH: process.env.PATH, HOME: home, DUBHIVE_HOME: home, DUBHIVE_PORT: '0',
      DUBHIVE_TEAM_URL: team, DUBHIVE_TEAM_BIND: '127.0.0.1', DUBHIVE_TEAM_CERT: cert, DUBHIVE_TEAM_KEY: key },
  })
  const urls = []
  for await (const line of createInterface({ input: processHandle.stdout })) {
    if (/https?:/.test(line)) urls.push(line.split(' ').at(-1))
    if (urls.length === 2) break
  }
  assert.equal(urls.length, 2)
  const [local, remote] = urls
  browser = await chromium.launch({ headless: true })
  const first = await browser.newPage(), other = await browser.newPage({ ignoreHTTPSErrors: true })
  const errors = []
  for (const page of [first, other]) {
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(7000)
  }
  const submit = el => el.locator('button[type="submit"]').click()
  const login = page => page.locator('#login')
  async function enterAccount(page, name) {
    const form = login(page)
    if (name) await form.locator('[name=name]').fill(name)
    const password = crypto.randomUUID()
    await form.locator('[name=password]').fill(password)
    await form.locator('[name=confirm]').fill(password)
    await submit(form)
    await page.locator('#account').waitFor()
  }
  await other.goto(remote)
  await other.getByText('等待空间初始化').waitFor()
  await first.goto(local)
  await enterAccount(first, '本机管理员')
  const project = await first.request.post(local + '/api/projects', { data: { name: '协作项目' } })
  const { id } = await project.json()
  const modal = first.locator('#modal')
  await first.goto(local + '/?view=access&project=' + id)
  await first.locator('#new-grant').click()
  assert.equal(await first.locator('#page [aria-label="撤销授权"]').count(),0)
  assert.equal(await modal.locator('button[type=submit]').count(), 0)
  await modal.getByRole('button', {name:'成员与团队'}).click()
  await first.locator('#new-team').click()
  await modal.locator('[name=name]').fill('发布小组')
  await modal.locator('[name=memberIds]').first().check()
  await submit(modal)
  await first.locator('#page').getByText('发布小组', {exact:true}).first().waitFor()
  await first.goto(local + '/?view=access&project=' + id)
  await first.locator('#new-grant').click()
  assert.ok(await modal.locator('button[type=submit]').isDisabled())
  await pick(modal,'选择对象','发布小组')
  assert.equal(await modal.locator('[name=role] option[value=owner]').count(), 0)
  await pick(modal,'项目角色','验收人')
  await submit(modal)
  await first.locator('#page').getByText('团队授权', {exact:true}).waitFor()
  await first.goto(local + '/?view=teams')
  await first.setViewportSize({ width: 390, height: 844 })
  await first.locator('#invite-member').click()
  assert(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await pick(modal,"加入项目","协作项目")
  await pick(modal,"项目角色","验收人")
  await submit(modal)
  const link = await first.locator('#team-link').inputValue()
  assert.ok(link.startsWith(remote + '/#invite='))
  await first.getByRole('button', {name:'完成', exact:true}).click()
  await other.goto(link)
  await other.getByText('已读取邀请码').waitFor()
  assert.equal(new URL(other.url()).hash, '')
  await enterAccount(other, '协作者')
  await other.getByText('协作项目', { exact: true }).first().waitFor()
  assert.equal(await other.locator('#dock-teams').count(), 0)
  const row = first.locator('.team-member').filter({ hasText: '协作者' })
  await row.getByRole('button', { name: '管理' }).click()
  await modal.locator('#member-disable').click()
  await submit(modal)
  await login(other).waitFor()
  await row.getByRole('button', { name: '启用' }).click()
  await submit(modal)
  await row.getByRole('button', { name: '管理' }).click()
  await modal.locator('#member-reset').click()
  await submit(modal)
  const code = await first.locator('#team-code').inputValue()
  await other.locator('#reset-password').click()
  await other.locator('#login [name=code]').fill(code)
  await enterAccount(other)
  await other.locator('#account').click()
  await other.getByRole('button', { name: '修改密码' }).click()
  await other.locator('#modal [name=currentPassword]').waitFor()
  assert.deepEqual(errors, [])
})
