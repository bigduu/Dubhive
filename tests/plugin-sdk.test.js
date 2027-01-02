import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'bun:test'
import example from '../examples/opencode/plugin.json'
import { definePlugin, isExternalPlugin, isPluginVersion } from '../packages/agent-plugins/sdk.js'
import { HARNESS_IDS, MAX_HARNESSES, isHarnessId, isHarnessEntry, publicHarness } from '../packages/harness-wire.js'

test('manifest validation normalizes public fields and rejects private or executable configuration', () => {
  const plugin = definePlugin({ ...example, name:' OpenCode ' })
  assert(Object.isFrozen(plugin))
  assert.deepEqual(plugin, example)
  const { description, ...minimal } = example
  assert.deepEqual(definePlugin(minimal), minimal)
  for (const input of [null, [], Object.create(example)]) assert.throws(() => definePlugin(input), TypeError)
  for (const change of [{apiVersion:'1'}, {id:'custom'}, {name:' '},
    {description:null}, {name:'bad\nname'}, {description:description.repeat(401)}, {version:'1.0'},
    {command:'sensitive'}, {args:[]}, {env:{}}, {projectId:'private'}, {capabilities:{}}, {fields:[]}]) {
    assert.throws(() => definePlugin({ ...example, ...change }), TypeError)
  }
})

test('third party IDs cannot shadow built-ins and plugin versions are independent of agent versions', () => {
  assert.equal(MAX_HARNESSES, 39)
  assert(HARNESS_IDS.every(id => isHarnessId(id) && !isExternalPlugin(id)))
  assert(isExternalPlugin('x-' + 'a'.repeat(46)))
  for (const id of [null, ['x-name'], 'Name', 'x-', 'x-A', 'x-a--b', 'x-a-', 'x-a.b', 'x-' + 'a'.repeat(47)])
    assert(!isHarnessId(id))
  assert(isPluginVersion('0.12.0'))
  for (const v of [1, '1.2', '01.0.0', '1.2.0-beta', '1.2.3+dev', ' 1.2.3', 'x.y.z']) assert(!isPluginVersion(v))
  const row = { id:example.id, name:example.name, status:'ready', supportsMcp:false, version:'2.4.1' }
  const publicRow = publicHarness({ ...row, pluginVersion:example.version, command:'local', args:['acp'] })
  assert.deepEqual(publicRow, { ...row, pluginVersion:'1.0.0' })
  assert(isHarnessEntry(publicRow))
  assert(!isHarnessEntry(row))
  assert(!isHarnessEntry({ ...row, pluginVersion:'dev' }))
  assert(!isHarnessEntry({ ...publicRow, id:'bamboo' }))
  assert(!isHarnessEntry({ ...publicRow, env:{} }))
})

test('the SDK command checks a JSON file and exits nonzero on an invalid manifest', () => {
  const check = path => spawnSync(process.execPath, ['packages/agent-plugins/sdk.js', 'check', path], {
    cwd:import.meta.dirname + '/..', encoding:'utf8',
  })
  const valid = check('examples/opencode/plugin.json')
  assert.equal(valid.status, 0, valid.stderr)
  assert.deepEqual(JSON.parse(valid.stdout), example)
  assert.equal(check('package.json').status, 1)
})
