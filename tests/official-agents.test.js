import { test, expect } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { needsLogin, installOfficial, installedOfficial, officialSetup } from '../apps/cli/official-agents.js'
import { supportsBamboo } from '../apps/cli/official-bamboo.js'
import { privateDirectory, sessionHome } from '../packages/acp/session-home.js'
import { agentRecipes } from '../packages/agent-plugins/recipes.js'

const recipe = agentRecipes.find(r=>r.pluginId==='bamboo')
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'dubhive-account-')))
  const create = name => {
    const path = join(root,name)
    mkdirSync(path,{mode:0o700})
    return path
  }
  return {root,create,[Symbol.dispose]() {rmSync(root,{recursive:true,force:true})}}
}

test('managed logins and model choices use the private account and never a personal profile',async () => {
  using f = fixture()
  const accountRoot = f.create('account')
  for (const {pluginId} of agentRecipes.filter(r=>r.builtin)) {
    expect(await needsLogin(pluginId,accountRoot)).toBe(true)
  }
  const config = f.create('account/.codex')
  const auth = join(config,'auth.json')
  symlinkSync(f.create('personal'),auth)
  await expect(needsLogin('codex',accountRoot)).rejects.toMatchObject({code:'conflict'})
  rmSync(auth)
  writeFileSync(auth,'{}')
  expect(await needsLogin('codex',accountRoot)).toBe(false)
  const client = {id:'codex',accountRoot,accountIdentity:await privateDirectory(accountRoot)}
  const a = await sessionHome(client), b = await sessionHome(client)
  try {
    expect(a.env.CODEX_HOME).not.toBe(b.env.CODEX_HOME)
    expect(realpathSync(join(a.env.CODEX_HOME,'auth.json'))).toBe(auth)
    expect(realpathSync(join(b.env.CODEX_HOME,'auth.json'))).toBe(auth)
  } finally {await a.close(); await b.close()}
  await expect(sessionHome({...client,accountIdentity:'changed'})).rejects.toThrow('account directory changed')
  rmSync(auth)
  symlinkSync(join(f.root,'personal'),auth)
  await expect(sessionHome(client)).rejects.toThrow('Changed managed profile')
  const harnesses = [{id:'codex',status:'ready',agent:{models:['local']}}]
  expect(officialSetup({harnesses}).models).toEqual({})
})

test.skipIf(!supportsBamboo)('Bamboo refuses overlapping workspaces, substituted recipes and altered installs',async () => {
  using f = fixture()
  const home = f.create('client'), work = f.create('work'), signal = AbortSignal.timeout(5000)
  await expect(installOfficial(home,f.root,recipe,signal)).rejects.toMatchObject({code:'conflict'})
  await expect(installOfficial(home,work,{...recipe},signal)).rejects.toMatchObject({code:'unsupported'})
  f.create('client/agents')
  const path = f.create('client/agents/'+recipe.id)
  writeFileSync(join(path,'bamboo'),'altered',{mode:0o700})
  const record = await installOfficial(home,work,recipe,signal)
  await expect(installedOfficial('bamboo',record,signal)).rejects.toMatchObject({code:'install_failed'})
  await expect(installedOfficial('codex',record,signal)).rejects.toMatchObject({code:'unsupported'})
})
