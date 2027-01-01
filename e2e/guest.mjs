import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

test('invite or create a read-only guest, open assigned project directly, revoke the final grant', {timeout:90000}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'dubhive-guest-ui-'))
  const server = spawn('bun',['apps/server/index.js'],{
    env:{PATH:process.env.PATH, HOME:home, DUBHIVE_HOME:home, DUBHIVE_PORT:'0'},
    stdio:['ignore','pipe','inherit'],
  })
  let browser
  t.after(async()=>{
    await browser?.close()
    if (server.kill()) await once(server,'close')
    await rm(home,{recursive:true,force:true})
  })
  const [line] = await once(server.stdout,'data',{signal:AbortSignal.timeout(15000)})
  const [url] = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)
  browser = await chromium.launch()
  const admin = await browser.newPage(), guest = await browser.newPage()
  const errors = []
  for (const page of [admin,guest]) {
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(9000)
  }
  const post = async (path,data) => {
    const res = await admin.request.post(url+'/api/'+path,{data:{operationId:crypto.randomUUID(),...data}})
    assert.equal(res.status(),200,await res.text())
    return res.json()
  }
  await post('setup',{name:'管理员',password:crypto.randomUUID()})
  await post('projects',{name:'内部研发'})
  const project = await post('projects',{name:'外部协作'})
  const path = 'projects/'+project.id+'/'
  await post('workspace/tickets',{title:'成员专用清单'})
  await post(path+'tickets',{title:'校对外部文档'})
  await admin.goto(url+'/?view=teams')
  const modal = admin.locator('#modal')
  const selectGuest = async () => {
    await modal.locator('[name=kind]').selectOption('guest')
    for (const control of ['teamId','role']) assert.equal(await modal.locator('[name='+control+']').isVisible(),false)
    assert(await modal.locator('button[type=submit]').isDisabled())
    await modal.locator('[name=projectId]').selectOption(project.id)
    assert(await modal.locator('button[type=submit]').isEnabled())
  }
  await admin.locator('#new-user').click()
  await modal.locator('[name=name]').fill('只读同事')
  await modal.locator('[name=password]').fill(crypto.randomUUID())
  await selectGuest()
  await modal.locator('button[type=submit]').click()
  await admin.locator('.team-member').filter({hasText:'只读同事'}).getByText('访客',{exact:true}).waitFor()
  await admin.locator('#invite-member').click()
  await modal.locator('[name=projectId]').selectOption(project.id)
  await modal.locator('[name=role]').selectOption('dispatcher')
  await modal.locator('[name=kind]').selectOption('guest')
  assert.equal(await modal.locator('[name=role]').isVisible(),false)
  await modal.locator('button[type=submit]').click()
  const link = await modal.locator('#team-link').inputValue()
  await guest.goto(link)
  const login = guest.locator('#login')
  const password = crypto.randomUUID()
  await login.locator('[name=name]').fill('受邀作者')
  await login.locator('[name=password]').fill(password)
  await login.locator('[name=confirm]').fill(password)
  await login.locator('button[type=submit]').click()
  await guest.locator('#page[data-view=overview]').waitFor()
  await guest.locator('#tabs [data-tab=board]').click()
  await guest.locator('#page').getByText('校对外部文档',{exact:true}).first().click()
  await guest.locator('#page[data-view=ticket]').waitFor()
  assert.equal(await guest.locator('#compose,#dock-teams,#dock-chat,#dock-bots,#board-settings,#board-automations').count(),0)
  assert.doesNotMatch(await guest.locator('body').innerText(), /内部研发|成员专用清单/)
  await guest.locator('#account').click()
  await guest.locator('#modal').getByText('项目访客 · 只读',{exact:true}).waitFor()
  await guest.keyboard.press('Escape')
  const state = await (await guest.request.get(url+'/api/board')).json()
  assert.deepEqual(state.permissions,['view'])
  await guest.goto(url+'/?view=personal')
  await guest.locator('#account').waitFor()
  assert.equal(await guest.locator('#project-chat').count(),0)
  const other = await post('projects',{name:'增补授权'})
  const grant = (p,role) => post('projects/'+p.id+'/grants',{subjectType:'user',subjectId:state.user.id,role})
  await grant(other,'viewer')
  await guest.locator('#projects [data-project="'+other.id+'"]').click()
  await guest.waitForURL(u=>u.searchParams.get('project')===other.id)
  await guest.locator('#projects [data-project="'+project.id+'"]').click()
  await guest.waitForURL(u=>u.searchParams.get('project')===project.id)
  await grant(other,null)
  await grant(project,null)
  await guest.getByText('暂无可查看的项目',{exact:true}).waitFor()
  assert.doesNotMatch(await guest.locator('body').innerText(), /外部协作|校对外部文档/)
  assert.deepEqual(errors,[])
})
