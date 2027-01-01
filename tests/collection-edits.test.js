import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

let server, home
afterEach(async () => {
  await server?.stop()
  rmSync(home, { recursive: true, force: true })
})

async function fixture() {
  home = mkdtempSync(join(tmpdir(), 'dubhive-collection-edits-'))
  const start = () => createServer({ home, port: 0 })
  server = start()
  const endpoint = { get url() { return server.url } }
  const owner = connection(endpoint), member = connection(endpoint)
  const password = 'collection-edits-test'
  await owner.request('setup', { name: '负责人', password })
  const user = await owner.request('users', { name: '执行人', password })
  await member.request('login', { name: user.name, password })
  const grant = (project, role) => owner.project(project, 'grants', { subjectType: 'user', subjectId: user.id, role })
  const projects = [], rows = []
  for (const name of ['桌面', '内核']) {
    const project = await owner.request('projects', { name })
    await grant(project, 'dispatcher')
    const { id, version } = await owner.project(project, 'tickets', { operationId: 'create', title: name })
    projects.push(project)
    rows.push({ projectId: project.id, id, version })
  }
  const read = () => Promise.all(projects.map(async project => {
    const { tickets, activity } = await owner.board(project)
    return { ticket: tickets[0], activity }
  }))
  const edit = (changes = {}, status) => member.request('tickets/edit', {
    operationId: 'bulk', rows, key: 'priority', value: 'high', ...changes,
  }, status)
  return { owner, member, user, projects, rows, grant, read, edit,
    async restart() { await server.stop(); server = start() } }
}

test('cross-project edits write one activity per ticket and replay only with current grants', async () => {
  const { user, projects, grant, read, edit, restart } = await fixture()
  expect(await edit()).toEqual({ count: 2 })
  const saved = await read()
  for (const { ticket, activity } of saved) {
    expect(ticket).toMatchObject({ version: 2, priority: 'high' })
    expect(activity.map(e => e.kind)).toEqual(['created', 'edited'])
    expect(activity[1]).toMatchObject({ ticketId: ticket.id, actorId: user.id, version: 2 })
  }
  await restart()
  expect(await edit()).toEqual({ count: 2 })
  await edit({ value: 'low' }, 409)
  await grant(projects[1], 'viewer')
  await edit({}, 403)
  await grant(projects[1], null)
  await edit({}, 404)
  expect(await read()).toEqual(saved)
})

test('the operation ID binds the entire selection per account, including rows not previously edited', async () => {
  const { owner, rows, read, edit } = await fixture()
  expect(await edit({ rows: [rows[0]] })).toEqual({ count: 1 })
  await edit({}, 409)
  await edit({ rows: [rows[1]] }, 409)
  const [a, b] = await read()
  expect(a.ticket).toMatchObject({ version: 2, priority: 'high' })
  expect(b.ticket).toMatchObject({ version: 1, priority: 'none' })
  expect(b.activity.map(e => e.kind)).toEqual(['created'])
  expect(await owner.request('tickets/edit', {
    operationId: 'bulk', rows: [rows[1]], key: 'priority', value: 'low',
  })).toEqual({ count: 1 })
})

test('a stale, invalid or unauthorized second row rolls back the first edit, activity and receipt', async () => {
  const { owner, projects, rows, grant, read, edit } = await fixture()
  await owner.project(projects[1], 'tickets/' + rows[1].id + '/edit',
    { operationId: 'concurrent', version: 1, dueDate: '2028-04-01' })
  const before = await read()
  await edit({}, 409)
  const current = [rows[0], { ...rows[1], version: 2 }]
  await edit({ rows: current, key: 'startDate', value: '2028-04-02' }, 400)
  await edit({ rows: [rows[0], rows[0]] }, 400)
  await grant(projects[1], 'viewer')
  await edit({ rows: current }, 403)
  await grant(projects[1], null)
  await edit({ rows: current }, 404)
  expect(await read()).toEqual(before)
  await grant(projects[1], 'dispatcher')
  expect(await edit({ rows: current, key: 'labels', value: ['联调'] })).toEqual({ count: 2 })
  const [a, b] = await read()
  expect(a.ticket).toMatchObject({ version: 2, labels: ['联调'], priority: 'none' })
  expect(b.ticket).toMatchObject({ version: 3, labels: ['联调'], priority: 'none', dueDate: '2028-04-01' })
})

test('undo restores distinct row values, never trusts a supplied project list, and rechecks every grant', async () => {
  const { owner, member, projects, rows, grant, read, edit, restart } = await fixture()
  await owner.project(projects[0], 'tickets/'+rows[0].id+'/edit', {operationId:'label',version:1,labels:['保留']})
  const result = await edit({ rows:[{...rows[0],version:2}, rows[1]], key:'labels', value:['新增'], labelMode:'add', offerUndo:true })
  expect(result).toEqual({ count:2, changed:2, undo:'bulk' })
  const body = { operationId:'undo', undo:result.undo, rows:[rows[0]] }
  const undo = status => member.request('tickets/undo', body, status)
  await owner.request('tickets/undo', body, 404)
  await grant(projects[1], 'viewer')
  await undo(403)
  expect((await read()).map(r=>r.ticket.labels)).toEqual([['保留','新增'],['新增']])
  await restart()
  await grant(projects[1], 'dispatcher')
  expect(await undo()).toEqual({count:2})
  expect(await undo()).toEqual({count:2})
  expect((await read()).map(r=>[r.ticket.labels,r.ticket.version])).toEqual([[['保留'],4],[[],3]])
  await grant(projects[1], null)
  await undo(404)
})

test('undo of a stale second ticket rolls back the first ticket and its activity', async () => {
  const { owner, member, projects, rows, read, edit } = await fixture()
  await edit({offerUndo:true})
  await owner.project(projects[1], 'tickets/'+rows[1].id+'/edit', {operationId:'concurrent',version:2,priority:'urgent'})
  const before = await read()
  await member.request('tickets/undo', {operationId:'undo', undo:'bulk'}, 409)
  expect(await read()).toEqual(before)
})

test('project custom fields validate options, ownership and field revision and survive unrelated edits', async () => {
  const { owner, member, projects:[a,b], rows, read } = await fixture()
  const data = {operationId:'field',name:'发布环境',type:'select',options:['内测','正式']}
  await member.project(a,'ticket-fields',data,403)
  const spec = await owner.project(a,'ticket-fields',data)
  expect(await owner.project(a,'ticket-fields',data)).toEqual(spec)
  const other = await owner.project(a,'ticket-fields',{operationId:'text',name:'产品线', type:'text'})
  expect((await member.board(b)).ticketFields).toEqual([])
  expect((await member.board(a)).ticketFields).toEqual([spec,other])
  const update = { ...spec,operationId:'updated',name:'环境',options:['内测','正式','预发布'] }
  await owner.project(a,'ticket-fields',{...update,options:['正式']},400)
  await owner.project(a,'ticket-fields',update)
  await owner.project(a,'ticket-fields',{...update,operationId:'stale'},409)
  const change = (attributes,i=0,status) => member.project(i?b:a,'tickets/'+rows[i].id+'/edit',
    {operationId:'edit',attributes,version:1},status)
  await change({[spec.id]:'无效'},0,400)
  await change({[other.id]:'abc'},1,404)
  await change({[other.id]:'a'.repeat(161)},0,400)
  const values = {[spec.id]:'预发布',[other.id]:'App'}
  await change(values)
  await member.project(a,'tickets/'+rows[0].id+'/edit',{operationId:'new',version:2,priority:'low'})
  expect((await read())[0].ticket.attributes).toEqual(values)
  const created = await member.project(a,'tickets',{operationId:'new-ticket', title:'发布', attributes:values})
  expect(created.attributes).toEqual(values)
})

test('workspace catalog has stable definitions, explicit project selection, safe defaults and no guest catalog', async()=>{
  const {owner,member,projects:[a,b],grant,restart}=await fixture()
  const data={operationId:'f',name:'环境',type:'select',options:['预发','生产']}
  await member.request('workspace/ticket-fields',data,403)
  const shared=await owner.request('workspace/ticket-fields',data)
  await owner.request('workspace/ticket-catalog',{operationId:'label',kind:'label',revision:0,name:'缺陷'})
  await owner.request('workspace/ticket-catalog',{operationId:'status',kind:'status',name:'待验证',revision:1,columnRevision:0})
  const space=await member.request('board?scope=workspace')
  const {labels:[label],statuses:[status]}=space.ticketCatalog
  expect(status.stage).toBe('backlog')
  expect(space.ticketLabels).toEqual(['缺陷'])
  const issue={operationId:'issue',title:'测试',attributes:{[shared.id]:'预发'}}
  await member.request('workspace/tickets',{...issue,columnId:status.id})
  await member.project(a,'tickets',issue,404)
  const enable={operationId:'on',fields:[shared.id],labels:[label.id],statuses:[status.id],initial:status.id,revision:0,columnRevision:0}
  await member.project(a,'ticket-catalog',enable,403)
  await owner.project(a,'ticket-catalog',{...enable,initial:'running'},400)
  await owner.project(a,'ticket-catalog',enable)
  const created=await member.project(a,'tickets',issue)
  expect(created.columnId).toBe(status.id)
  await restart()
  const board=await member.board(a)
  expect(board.ticketFields).toEqual([shared])
  expect(board.ticketLabels).toEqual(['缺陷'])
  expect(board.workIndex.find(x=>x.id===created.id).attributes).toEqual(issue.attributes)
  expect((await member.board(b)).ticketFields).toEqual([])
  await owner.project(a,'ticket-catalog',{...enable,operationId:'disable',revision:1,columnRevision:1,fields:[]},409)
  await grant(a,null)
  expect((await member.board(b)).workIndex.some(x=>x.id===created.id)).toBe(false)
  const login={name:'外部',password:crypto.randomUUID()}
  await owner.request('users',{...login,guest:true,projectId:a.id})
  const guest=connection(server)
  await guest.request('login',login)
  expect((await guest.board(a)).ticketCatalog).toBeUndefined()
})
