import { expect, test } from 'bun:test'
import { moduleGraph } from './module-graph.js'
import { pageState, pageTarget, pageUrl, resetPage, sameScope } from '../apps/web/page-state.js'
import { pageRefresh, snapshotChange } from '../apps/web/page-refresh.js'
import { pageCommands } from '../apps/web/page-commands.js'
import { pageParams, pageReady } from '../apps/web/pages.js'

const initial = query => pageState(new URLSearchParams(query))
const user = { id:'owner', admin:true }
const project = { user, projectId:'a', projects:[{id:'a'}], permissions:['view','dispatch'] }
const workspace = { ...project, projectId:null, scope:'workspace', permissions:['view','dispatch','manage'] }

test('web modules are acyclic and UI controls and navigation policy are independent of page implementations', async () => {
  const graph = await moduleGraph('web')
  const kit = new Set(['ui','command','popup','menu-kit','picker','select','guide-kit','dialog','form-kit'].map(n=>n+'.js'))
  for (const name of kit) {
    for (const target of graph.get(name)) expect(kit.has(target),name+' imports '+target).toBe(true)
  }
  // Data conversion and authorization must be usable without mounting a screen.
  const models = ['agent-form.js','resource-access.js','ticket-form.js','project-model.js','workflow-draft.js']
  for (const name of models) {
    for (const target of graph.get(name)) {
      expect(['command.js','workspace-context.js','harnesses.js'],name+' imports '+target).toContain(target)
    }
  }
  expect(graph.get('pages.js')).toEqual([])
  expect(graph.get('page-state.js')).toEqual(['pages.js'])
  for (const [name, imports] of graph) {
    for (const target of imports) {
      expect(target).not.toBe('app.js')
      if (target === 'work.js') expect(name).toBe('screens.js')
    }
  }
})

test('workspace filters and project details use separate URL and request contexts', () => {
  const href = 'https://example.test/?view=triage&project=a&queue=deferred'
  const queue = pageState(new URL(href).searchParams)
  expect(queue.projectId).toBeNull()
  expect(queue.filters.triageScope).toEqual({project:'a',deferred:true})
  expect(pageUrl(href,queue).searchParams.get('project')).toBe('a')
  const agents = initial('view=agents&project=a')
  expect(agents.projectId).toBeNull()
  expect(pageUrl(href,agents).search).toBe('?view=agents')
  for (const key of ['personal','documents','board']) expect(initial('view='+key+'&project=a').projectId).toBe('a')
  const params = pageParams('agents',new URLSearchParams('scope=workspace'),new URLSearchParams('agent=agent-a'))
  expect(params.get('view')).toBe('directory')
  expect(params.get('agent')).toBe('agent-a')
  expect(pageReady('board',{view:'directory'})).toBe(false)
  expect(pageUrl('https://example.test/?view=board&project=a&saved=v&layout=table',
    initial('view=board&project=b')).searchParams.has('saved')).toBe(false)
})

test('a workspace admin cannot open a project management screen without a project grant', () => {
  const state = initial('view=access&project=a')
  expect(pageTarget({...state,board:project}).tab).toBe('overview')
  expect(pageTarget({...state,board:{...project,permissions:['view','manage']}}).tab).toBe('access')
  expect(pageTarget({...state,board:workspace,projectId:null}).tab).toBe('projects')
  expect(pageTarget({...state,board:{...project,user:{id:'g',guest:true}},tab:'chat'}).tab).toBe('overview')
})

test('switching projects drops local editor state and switching accounts also clears workspace filters', () => {
  const state = { ...initial('project=a'), board:project, filters:{ goalId:'g', library:{query:'personal'} } }
  resetPage(state,'overview',user)
  expect(state.filters.goalId).toBeUndefined()
  expect(state.filters.library.query).toBe('personal')
  expect(state.navigatingUser).toBe(user)
  state.board = project
  resetPage(state)
  expect(state.filters).toEqual({})
  expect(state.navigatingUser).toBeNull()
  expect(state.board).toBeNull()
})

test('callbacks cannot retarget a command after an account, project or role change', async () => {
  const state = { ...initial('project=a'), board:project }
  const stale = pageCommands(state,{dialogs:{},reads:{}}).forPage(project)
  expect(sameScope(state,project)).toBe(true)
  for (const next of [workspace,{...project,user:{id:'other'}},{...project,permissions:['view']}]) {
    state.board = next
    state.projectId = next.projectId
    expect(stale.save({path:'edit'})).toBe(false)
    expect(stale.submitCommand({path:'send'})).toBe(false)
    await expect(stale.reorder('order',{})).rejects.toThrow()
  }
  resetPage(state)
  state.board = project
  expect(stale.dialog({})).toBe(false)
  const original = {...workspace,projectActions:{a:{dispatch:true,manage:false}}}
  state.board = {...original,projectActions:{}}
  state.projectId = null
  const queue = pageCommands(state,{dialogs:{},reads:{},toast:()=>{}}).forPage(original)
  expect(queue.save({path:'assign'},'a')).toBe(false)
})

test('revocation takes priority over an active edit and ordinary polling leaves it alone', () => {
  const busy = () => true
  expect(snapshotChange(project,{...project},false,busy)).toBeNull()
  expect(snapshotChange(project,{...project,permissions:['view']},false,busy)).toEqual({role:true,changed:true})
  const previous = {...workspace,projectActions:{a:{dispatch:true}}}
  expect(snapshotChange(previous,{...workspace,projectActions:{}},false,busy)).toEqual({role:false,changed:true})
})

test('only the newest snapshot is applied and a superseded save follows its replacement', async () => {
  const state = {...initial('project=a'),board:project}
  const requests = [], applied = []
  const reads = pageRefresh(state,{
    fullView:()=>false, polling:()=>false, received:result=>applied.push(result),
    failed:error=>{ throw error },
  },(params,signal)=>new Promise(resolve=>requests.push({params,signal,resolve})))
  const first = reads.refresh()
  state.projectId = 'b'
  const second = reads.refresh()
  expect(requests[0].signal.aborted).toBe(true)
  expect(requests[1].params.projectId).toBe('b')
  requests[0].resolve('old')
  await Promise.resolve()
  expect(applied).toEqual([])
  requests[1].resolve('new')
  await Promise.all([first,second])
  expect(applied).toEqual(['new'])
  expect(reads.reading()).toBe(false)
})
