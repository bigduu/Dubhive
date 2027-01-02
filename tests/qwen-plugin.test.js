import { test, expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineNpmPlugin } from '../packages/agent-plugins/sdk.js'
import { configure, scan } from '../apps/cli/local.js'
import { runAcp } from '../packages/acp/index.js'
import pkg from '../plugins/qwen-code/package.json'
import example from '../plugins/qwen-code/client.example.json'

test('Qwen Code ships a community manifest and matching local Client configuration', () => {
  const manifest = defineNpmPlugin(pkg)
  expect(manifest).toEqual(example.harness.manifest)
  expect(pkg.files).toEqual(['client.example.json'])
  expect(pkg.scripts).toBeUndefined()
  expect(pkg.dependencies).toBeUndefined()
})

// Opt in with an absolute path to the upstream executable. The example uses
// an actual local model. Each runAcp call closes the process before returning.
const command = process.env.DUBHIVE_TEST_QWEN
test.skipIf(!command)('Qwen Code reloads the first prompt from its own isolated store', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'dubhive-qwen-')))
  try {
    const workspace = join(root,'project'), storage = join(root,'profile')
    for (const path of [workspace,storage]) mkdirSync(path,{mode:0o700})
    const settings = {harness:{...example.harness,command}}
    const profile = await configure({workspace,settings})
    const {harness} = profile
    expect(harness.capabilities.resume).toBe(true)
    // Repeated cold probes used to intermittently report a healthy CLI as unavailable on macOS.
    for (let i=0;i<8;i++) expect((await scan(profile)).harness.status).toBe('ready')
    const label = 'QA-' + randomUUID().slice(0,7)
    const options = {storage,timeoutMs:120000}
    const first = await runAcp(harness,workspace,
      'Remember this session label: ' + label + '. Reply OK. Do not use tools.',options)
    const next = await runAcp(harness,workspace,
      'What was the session label in my previous message? Reply with the exact label only. Do not use tools.',
      {...options,resumeId:first.sessionId})
    expect(next.sessionId).toBe(first.sessionId)
    expect(next.text).toContain(label)
  } finally { rmSync(root,{recursive:true,force:true}) }
},260000)
