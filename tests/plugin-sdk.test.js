import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'bun:test'
import example from '../examples/opencode/plugin.json'
import pkg from '../examples/npm-plugin/package.json'
import { defineNpmPlugin, definePlugin, isExternalPlugin, isPackageName, isPluginVersion, pluginKeyword } from '../packages/agent-plugins/sdk.js'
import { HARNESS_IDS, MAX_HARNESSES, isHarnessId, isHarnessEntry, publicHarness } from '../packages/harness-wire.js'

test('manifest validation normalizes public fields and rejects private or executable configuration', () => {
  const plugin = definePlugin({ ...example, name:' OpenCode ' })
  assert(Object.isFrozen(plugin))
  assert.deepEqual(plugin, example)
  const { description, ...minimal } = pkg.dubhive
  assert.deepEqual(definePlugin(minimal), minimal)
  for (const input of [null, [], Object.create(example)]) assert.throws(() => definePlugin(input), TypeError)
  for (const change of [{apiVersion:'1'}, {id:'custom'}, {name:' '},
    {description:null}, {name:'bad\nname'}, {description:description.repeat(401)}, {version:'1.0'},
    {name:'plugin\u202eofficial'}, {description:'a\u2066b'}, {official:true},
    {command:'sensitive'}, {args:[]}, {env:{}}, {projectId:'private'}, {capabilities:{}}, {fields:[]}]) {
    assert.throws(() => definePlugin({ ...example, ...change }), TypeError)
  }
})

test('npm discovery accepts only public packages with the exact keyword and matching manifest version', () => {
  const manifest = defineNpmPlugin({ ...pkg, private:false, scripts:{ postinstall:'never' }, dependencies:{other:'*'} })
  assert.deepEqual(manifest, pkg.dubhive)
  assert(Object.isFrozen(manifest))
  assert.equal(pluginKeyword, 'dubhive-plugin')
  for (const input of [null, [], Object.create(pkg)]) assert.throws(() => defineNpmPlugin(input), TypeError)
  for (const change of [
    {name:'../example'}, {private:true}, {private:'false'}, {official:true}, {version:'1.0.1'},
    {keywords:pluginKeyword}, {keywords:['DubHive-Plugin']}, {keywords:[pluginKeyword + '-other']},
    {dubhive:null}, {dubhive:example}, {dubhive:{...pkg.dubhive,name:'Ｂamboo'}}, {dubhive:{...pkg.dubhive,official:true}}, {dubhive:{...pkg.dubhive,command:'local'}},
  ]) assert.throws(() => defineNpmPlugin({...pkg,...change}), TypeError)
})

test('npm package names are bounded registry identifiers', () => {
  for (const name of ['example', 'acp.review_2', '@team-1/review', 'a'.repeat(214)]) assert(isPackageName(name))
  for (const name of [null, ['foo'], '', ' x', 'foo\n', '.bad', '_bad', '-bad', 'foo#bar', 'foo?bar', 'foo%2fbar',
    'Review', 'node_modules', 'favicon.ico', '@org', 'org/pkg', '@org/../pkg', '@../pkg', '@org/.', 'a'.repeat(215)])
    assert(!isPackageName(name))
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

test('the SDK command checks plugin and npm JSON files and exits nonzero on invalid input', () => {
  const check = (path, action='check') => spawnSync(process.execPath, ['packages/agent-plugins/sdk.js', action, path], {
    cwd:import.meta.dirname + '/..', encoding:'utf8',
  })
  const valid = check('examples/opencode/plugin.json')
  assert.equal(valid.status, 0, valid.stderr)
  assert.deepEqual(JSON.parse(valid.stdout), example)
  assert.equal(check('package.json').status, 1)
  const npm = check('examples/npm-plugin/package.json', 'check-npm')
  assert.equal(npm.status, 0, npm.stderr)
  assert.deepEqual(JSON.parse(npm.stdout), pkg.dubhive)
  assert.equal(check('examples/opencode/plugin.json', 'check-npm').status, 1)
  assert.equal(check('package.json', 'check-npm').status, 1)
})
