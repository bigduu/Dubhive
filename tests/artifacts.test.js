import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

const file = (name, value = '正文', operationId = crypto.randomUUID()) =>
  ({ name, base64: Buffer.from(value).toString('base64'), operationId })

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-files-'))
  const start = () => createServer({ home, port: 0 })
  let server = start()
  return {
    get url() { return server.url },
    async restart() {
      await server.stop()
      server = start()
    },
    async [Symbol.asyncDispose]() {
      await server.stop()
      rmSync(home, { recursive:true, force:true })
    },
  }
}

async function reader(server, credentials) {
  const login = await fetch(server.url + '/api/login', {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(credentials),
  })
  expect(login.status).toBe(200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  return (project, ticket, id) => fetch(server.url + '/api/projects/' + project.id + '/tickets/' + ticket.id +
    '/artifacts/' + id, { headers: { cookie } })
}

async function setup(server) {
  const actor = connection(server)
  const credentials = { name:'负责人', password:crypto.randomUUID() }
  await actor.request('setup', credentials)
  const project = await actor.request('projects', { name:'交付物' })
  const post = (path, data, status) => actor.project(project, path, data, status)
  const create = () => post('tickets', { title:'提交报告', acceptance:'提供证据', operationId:crypto.randomUUID() })
  const ticket = await create()
  const path = 'tickets/' + ticket.id + '/'
  const board = () => actor.board(project)
  return { actor, credentials, project, post, path, ticket, board, create }
}

test('file bytes stay scoped to a ticket, receipts remain idempotent, revocation blocks old links', async () => {
  await using server = workspace()
  const { actor, project, post, ticket, path, board, create } = await setup(server)
  const other = await create()
  const credentials = { name:'同事', password:crypto.randomUUID() }
  const member = await actor.request('users', credentials)
  const grant = role => post('grants', { subjectId:member.id, subjectType:'user', role })
  await grant('reviewer')
  const read = await reader(server, credentials)
  const client = connection(server)
  await client.request('login', credentials)
  const delivery = await post(path + 'submit', { operationId:'submit', version:1, summary:'交付说明' })
  const command = { ...file('交付报告.md', '初版'), assignmentId:delivery.id }
  const write = data => client.project(project, path + 'artifacts', data)
  const first = await write(command)
  expect(first).toMatchObject({ name:'交付报告.md', revision:1, actorId:member.id, assignmentId:delivery.id, generation:1 })
  expect(await write(command)).toEqual(first)
  await client.project(project, path + 'artifacts', { ...command, base64:'YWJj' },409)
  const second = await write(file(command.name,'第二版'))
  expect(second.revision).toBe(2)
  await post('tickets/' + other.id + '/artifacts', { ...command, operationId:'wrong' },404)
  await server.restart()
  const state = await board()
  expect(state.artifacts).toHaveLength(3)
  expect(JSON.stringify(state)).not.toContain(command.base64)
  expect(state.tickets.find(t => t.id === ticket.id).version).toBe(2)
  await grant('viewer')
  await client.project(project, path + 'artifacts', command,403)
  const response = await read(project, ticket, first.id)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('content-type')).toBe('application/octet-stream')
  expect(response.headers.get('content-disposition')).toContain(encodeURIComponent(command.name))
  expect(await response.text()).toBe('初版')
  expect(await (await read(project, ticket, second.id)).text()).toBe('第二版')
  const generated = 'delivery-' + delivery.id
  expect(await (await read(project, ticket, generated)).text()).toBe('交付说明')
  const another = await actor.request('projects', { name:'另一个项目' })
  for (const id of [first.id,generated]) {
    expect((await read(project,other,id)).status).toBe(404)
    expect((await read(another,ticket,id)).status).toBe(404)
  }
  await grant(null)
  expect((await read(project,ticket,first.id)).status).toBe(404)
  expect((await read(project,ticket,generated)).status).toBe(404)
})

test('uploads only accept bounded text and raster content, never client-supplied metadata', async () => {
  await using server = workspace()
  const { post, path, board } = await setup(server)
  for (const bad of [
    file('../report.txt'), file('bad\r\nname.txt'), file('payload.js'), file('code.html'), file('vector.svg'),
    file('not-image.png'), file('empty.md',''), file('nul.log','a\0bc'), file('invalid.txt', [255]),
    file('too-big.txt','x'.repeat(1048577)), { ...file('a.txt'), base64:'not-base64' },
    { ...file('fake.txt'), actorName:'伪造', revision:99 },
  ]) await post(path + 'artifacts', bad,400)
  expect((await board()).artifacts).toHaveLength(0)
  expect((await post(path + 'artifacts', file('full.txt','x'.repeat(1048576)))).size).toBe(1048576)
})

test('generated test evidence keeps original failing output, commit and distinct versions after rework', async () => {
  await using server = workspace()
  const { credentials, project, post, path, ticket, board } = await setup(server)
  const read = await reader(server, credentials)
  const agents = []
  for (const [name, mode] of [['开发','write'],['QA','test']]) {
    const { code } = await post('pair',{})
    const git = { repository:'app', base:'a'.repeat(40), check:mode === 'test' ? 'bun test' : null }
    const { deviceId, token } = await connection(server).client('register', { code, name, workspace:name, harness:'ACP', git })
    const bot = await post('bots', { name, deviceId, instructions:'核对发布' })
    agents.push({ client:connection(server,token).client, step:{ name, mode, botId:bot.id, botRevision:bot.revision,
      onFailure:mode === 'test' ? 0 : null } })
  }
  const flow = await post('workflows', { name:'交付', operationId:'flow', steps:agents.map(a => a.step) })
  await post(path + 'dispatch', { operationId:'dispatch', version:1, workflowId:flow.id, workflowRevision:flow.revision })
  for (const [i, result] of ['缺少用例','已复测'].entries()) {
    const head = (i ? 'c' : 'b').repeat(40)
    for (const { client, step } of agents) {
      const { job } = await client('poll')
      const claim = { id:job.id, generation:job.generation, claimId:crypto.randomUUID() }
      await client('start',claim)
      const session = { ...claim, sessionId:crypto.randomUUID() }
      await client('report', { ...session, status:'running' })
      const git = step.mode === 'write'
        ? { head, ref:'refs/heads/dubhive/' + job.git.runId + '/' + job.id }
        : { head, ref:null, check:{ name:'bun test', exitCode:i ? 0 : 1, durationMs:341, output:result } }
      const receipt = { ...session, status:'completed', summary:'交付说明', git }
      await client('report',receipt)
      await client('report',receipt)
    }
  }
  const state = await board()
  const reports = state.artifacts.filter(f => f.kind === 'check')
  expect(state.artifacts).toHaveLength(6)
  expect(reports.map(f => [f.revision, f.exitCode, f.generation])).toEqual([[1,1,2],[2,0,4]])
  for (const [i, report] of reports.entries()) {
    const response = await read(project,ticket,report.id)
    const text = await response.text()
    expect(text).toContain(report.head)
    expect(text).toContain(i ? '已复测' : '缺少用例')
    expect(text).not.toContain(i ? '缺少用例' : '已复测')
    expect(text).not.toContain('sessionId')
  }
})

test('initial attachments and manual status commit once in the confirmed destination or roll back together',async()=>{
  await using server = workspace()
  const {actor,project,post,board}=await setup(server)
  const command={title:'截图',operationId:crypto.randomUUID(),columnId:'planning',
    attachments:{projectId:project.id,files:[file('截图.png',Buffer.from([137,80,78,71,13,10,26,10]))]}}
  await post('tickets',{...command,columnId:'running'},409)
  await actor.request('workspace/tickets',command,409)
  await post('tickets',{...command,attachments:{projectId:project.id,files:[file('说明.md'),file('不允许.html')]}},400)
  expect((await board()).tickets).toHaveLength(1)
  expect((await board()).artifacts).toHaveLength(0)
  const t=await post('tickets',command)
  expect(await post('tickets',command)).toEqual(t)
  expect(t.columnId).toBe('planning')
  expect((await board()).artifacts.map(a=>a.ticketId)).toEqual([t.id])
})
