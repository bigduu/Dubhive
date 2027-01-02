import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentPlugins, pluginFields } from '../packages/agent-plugins/catalog.js'
import { HARNESS_IDS, isHarnessEntry, publicHarness } from '../packages/harness-wire.js'
import { discoverHarnesses } from '../apps/cli/discovery.js'
import { runAcp } from '../packages/acp/index.js'

const capabilities = { nativeProject:'required', resume:true, model:false }

test('the plugin catalog emits only trusted controls and public capability values', () => {
  assert.deepEqual(agentPlugins.map(p => p.id), HARNESS_IDS.filter(id => id !== 'custom'))
  assert.deepEqual(pluginFields(capabilities), [{ key:'nativeProjectId', type:'select', scope:'project', required:true, label:'原生项目' }])
  assert.deepEqual(pluginFields({ ...capabilities, nativeProject:'none', model:true }).map(f => f.key), ['modelId'])
  const local = { id:'custom', name:'ACP', status:'ready', supportsMcp:false, nativeProjectId:'private',
    capabilities:{ ...capabilities, fields:['private'] } }
  const row = publicHarness(local)
  assert(isHarnessEntry(row))
  assert.deepEqual(row.capabilities, capabilities)
  assert(!JSON.stringify(row).includes('private'))
  for (const value of [local.capabilities, null, {}, {...capabilities, resume:1}, {...capabilities, nativeProject:'private'}])
    assert(!isHarnessEntry({...row,capabilities:value}))
})

test('only external plugins requiring native projects can declare the Git source', () => {
  const caps = { ...capabilities, projectSource:'git' }
  const row = { id:'x-opencode-project', pluginVersion:'1.0.0', name:'OpenCode', status:'ready',
    supportsMcp:false, capabilities:caps }
  assert(isHarnessEntry(row))
  assert.deepEqual(publicHarness(row),row)
  const { pluginVersion, ...builtin } = row
  assert(!isHarnessEntry({...builtin,id:'bamboo'}))
  assert(!isHarnessEntry({...builtin,id:'custom'}))
  for (const change of [{nativeProject:'optional'},{nativeProject:'none'},{projectSource:'url'},
    {projectSource:null},{projectSource:undefined},{path:'/private'}])
    assert(!isHarnessEntry({...row,capabilities:{...caps,...change}}))
  assert.deepEqual(publicHarness({...row,capabilities:{...caps,path:'/private'}}),row)
})

// A separate ACP process records the RPC sequence. Failure checks assert that
// no prompt left the client, including when opening a stored session.
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-plugin-')))
  const cwd = join(root, 'checkout'), storage = join(root, 'thread'), command = join(root, 'codex-acp')
  for (const dir of [cwd, storage]) mkdirSync(dir, { mode:0o700 })
  const log = join(root, 'calls')
  writeFileSync(command, '#!' + process.execPath + '\n' + String.raw`
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const send = data => console.log(JSON.stringify({ jsonrpc:'2.0', ...data }))
const mode = process.argv[2], sessionId = 's'
for await (const line of createInterface({ input:process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({method, params}) + '\n')
  if (method === 'initialize') {
    const nativeProject = mode === 'none' ? undefined : mode === 'optional' ? 'optional' : 'required'
    send({ id, result:{ protocolVersion:1, agentCapabilities:{
      loadSession:true, sessionCapabilities: mode === 'load' ? {} : {resume:{}},
      _meta:{ dubhive:{ nativeProject, model:false, private:'never sent' } },
    } } })
  } else if (method === 'session/prompt') {
    send({ method:'session/update', params:{sessionId, update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ok'}}} })
    send({ id, result:{ sessionId, stopReason:'end_turn' } })
  } else {
    const projectId = mode === 'wrong' ? 'other' : mode === 'omit' ? undefined : params._meta?.dubhive?.projectId
    send({ id, result:{ sessionId, _meta:{dubhive:{projectId}} } })
  }
}
`, {mode:0o700})
  return {
    root, cwd, storage,
    calls:() => readFileSync(log,'utf8').trim().split('\n').map(line => JSON.parse(line)),
    run:(mode,nativeProjectId,options) => runAcp({ id:'claude', command, args:[mode], nativeProjectId }, cwd, 'go', options),
    [Symbol.dispose]() { rmSync(root, {recursive:true,force:true}) },
  }
}

test('discovery negotiates project support without opening a session or disclosing local settings', async () => {
  using f = fixture()
  const [row] = await discoverHarnesses(f.cwd, { home:f.root, path:f.root, systemDirs:[],
    skipIds:HARNESS_IDS.filter(id => id !== 'codex') })
  assert.deepEqual(row.capabilities, capabilities)
  assert(!JSON.stringify(row).includes('never sent'))
  assert.deepEqual(f.calls().map(call => call.method), ['initialize'])
})

test('new, load and resume keep project metadata separate from the isolated checkout and provider options', async () => {
  using f = fixture()
  const storage = f.storage
  await f.run('optional', undefined)
  await f.run('new','native', {storage})
  await f.run('load','native',{storage,resumeId:'s'})
  await f.run('resume','native',{storage,resumeId:'s'})
  const sessions = f.calls().filter(call => ['session/new','session/load','session/resume'].includes(call.method))
  assert.deepEqual(sessions.map(call => call.method), ['session/new','session/new','session/load','session/resume'])
  assert(!sessions[0].params._meta.dubhive)
  for (const {params} of sessions.slice(1)) {
    assert.equal(params.cwd, f.cwd)
    assert.deepEqual(params._meta, { claudeCode:{options:{persistSession:true}}, dubhive:{projectId:'native'} })
  }
})

test('unconfirmed bindings and unsupported models fail before prompting and never fall back', async () => {
  using f = fixture()
  const resume = { storage:f.storage, resumeId:'s' }
  for (const [mode,id,options] of [['required'],['none','native'],['wrong','native'],['omit','native',resume],['wrong',undefined]])
    await assert.rejects(f.run(mode,id,options), {code:'ACP_PROJECT'})
  await assert.rejects(f.run('required','native',{modelId:'unsupported'}), {code:'ACP_MODEL'})
  assert.deepEqual(f.calls().filter(call => call.method !== 'initialize').map(call => call.method), ['session/new','session/resume'])
})
