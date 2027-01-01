import { expect, test } from 'bun:test'
import { createHmac, randomBytes } from 'node:crypto'
import { startGitHubActions } from '../apps/integrations/github-actions.js'

const repo = { full_name:'owner/Example' }
const run = {
  id:72142, run_attempt:1, status:'completed', conclusion:'failure', event:'push',
  head_sha:'a'.repeat(40), head_branch:'dubhive-ci/task1', head_repository:repo,
  path:'.github/workflows/verify.yml', html_url:'https://ignored.invalid', display_title:'untrusted input',
}
const payload = { repository:repo, action:'completed', workflow_run:run }

async function scenario(handle, statuses = [], project=false) {
  const calls = [], logs = []
  const dub = Bun.serve({
    hostname:'127.0.0.1',port:0,
    async fetch(req) {
      calls.push({ path:new URL(req.url).pathname, auth:req.headers.get('authorization'), body:await req.json() })
      return Response.json({ private:'do not forward' },{ status:statuses.shift() ?? 200 })
    },
  })
  const path = (project?'/api/links/':'/api/hooks/') + crypto.randomUUID()
  const token = randomBytes(32).toString('base64url')
  const secret = randomBytes(32).toString('hex')
  const env = {
    PORT:'0', GITHUB_REPOSITORY:repo.full_name, GITHUB_BRANCH_PREFIX:'dubhive-ci/',
    GITHUB_WORKFLOW_PATH:run.path, GITHUB_WEBHOOK_SECRET:secret, DUBHIVE_HOOK_TOKEN:token,
    DUBHIVE_HOOK_URL:'http://127.0.0.1:' + dub.port + path,
  }
  const adapter = startGitHubActions(env,(...args) => logs.push(args))
  async function send(data = payload, kind = 'workflow_run', key = secret, route = '/github') {
    const body = typeof data === 'string' ? data : JSON.stringify(data,null,2)
    const headers = { 'content-type':'application/json; charset=utf-8','x-github-event':kind }
    if (key) headers['x-hub-signature-256'] = 'sha256=' + createHmac('sha256',key).update(body).digest('hex')
    const response = await fetch('http://127.0.0.1:' + adapter.port + route,{ method:'POST',headers,body })
    expect(await response.text()).toBe('')
    return response.status
  }
  try {
    await handle({send,calls,env,path,token,secret})
    expect(JSON.stringify(logs)).not.toContain(token)
    expect(JSON.stringify(logs)).not.toContain(secret)
  } finally {
    adapter.stop(true)
    dub.stop(true)
  }
}

test('signed GitHub failure and successful re-run use distinct IDs, bounded retries keep the original body', () =>
  scenario(async ({send,calls,path,token}) => {
    expect(await send({zen:'hello'},'ping')).toBe(200)
    expect(calls).toHaveLength(0)
    expect(await send()).toBe(200)
    const body = { eventId:'github:72142:1', sha:run.head_sha,status:'failure',
      runUrl:'https://github.com/owner/Example/actions/runs/72142' }
    const expected = { path,auth:'Bearer ' + token,body }
    expect(calls).toEqual([expected,expected])
    expect(await send({ ...payload,workflow_run:{...run,run_attempt:2,conclusion:'success'} })).toBe(200)
    expect(calls[2]).toEqual({ ...expected,body:{...body,eventId:'github:72142:2',status:'success'} })
  },[503,200]))

test('only signed POSTs from the selected workflow and trusted push branch reach the configured hook', () =>
  scenario(async ({send,calls,token}) => {
    expect(await send(payload,'ping',null)).toBe(401)
    expect(await send(payload,'workflow_run',token)).toBe(401)
    expect(await send(payload,'workflow_run',undefined,'/api/board')).toBe(404)
    expect(await send('{bad')).toBe(400)
    expect(await send(payload,'workflow_job')).toBe(204)
    expect(await send({ ...payload,repository:{full_name:'other/Example'} })).toBe(204)
    expect(await send({ ...payload,action:'requested' })).toBe(204)
    for (const change of [
      {head_repository:{full_name:'fork/Example'}},{head_repository:null},{path:run.path+'.old'},
      {head_branch:'dubhive-ci-fake/task1'},{head_branch:'main'},{event:'pull_request'},
      {event:'pull_request_target'},{status:'in_progress'},{conclusion:'cancelled'},{head_sha:'abcd'},
      {run_attempt:0},{id:'72142'},
    ]) expect(await send({ ...payload,workflow_run:{...run,...change} })).toBe(204)
    expect(calls).toHaveLength(0)
  }))

test('rejected signals do not retry permanent errors or send credentials to alternative endpoints', () =>
  scenario(async ({send,calls,env,token}) => {
    expect(await send()).toBe(502)
    expect(calls).toHaveLength(1)
    for (const patch of [{ GITHUB_BRANCH_PREFIX:'' },{ GITHUB_WEBHOOK_SECRET:token },
      { DUBHIVE_HOOK_URL:env.DUBHIVE_HOOK_URL.replace('127.0.0.1','example.org') }])
      expect(() => startGitHubActions({...env,...patch})).toThrow()
  },[409]))

test('project adapter adds verified branch, rejects forks and relays signed PR state',()=>scenario(async({send,calls})=>{
  expect(await send()).toBe(200)
  expect(calls[0].body).toMatchObject({repo:repo.full_name,workflow:run.path,branch:run.head_branch})
  const head={sha:run.head_sha,ref:run.head_branch,repo}
  const pr={number:8,head,state:'closed',merged:true,updated_at:new Date().toISOString()}
  const push=p=>send({repository:repo,pull_request:p},'pull_request')
  expect(await push({...pr,head:{...head,repo:{full_name:'fork/demo'}}})).toBe(204)
  expect(await push(pr)).toBe(200)
  expect(calls[1].body).toMatchObject({type:'pull_request',number:8,state:'merged',sha:head.sha})
},[],true))
