import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { externalLauncher } from '../apps/cli/local.js';
import { managedAgent, verifyManagedModel } from '../apps/cli/managed-agent.js';
import { probeAcp } from '../packages/acp/index.js';
import { setupRecipe } from '../packages/agent-plugins/recipes.js';
import qwen from '../plugins/qwen-code/client.example.json';

const recipeId = 'qwen-code-0.36.1';
const recipe = setupRecipe('x-qwen-code', recipeId);

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-managed-')));
  const workspace = join(home, 'work'), searchPath = join(home, 'bin');
  for (const dir of [workspace, searchPath]) mkdirSync(dir, { mode:0o700 });
  return {
    home, workspace, searchPath, base:join(home, 'agents'),
    run:(action, options) => managedAgent({ recipeId, action, home, workspace, searchPath, ...options }),
    [Symbol.dispose]() { rmSync(home, { recursive:true, force:true }); },
  };
}

test('managed setup admits only local recipes and fixed launch arguments', async () => {
  using f = fixture();
  expect(qwen.harness.manifest).toEqual(recipe.manifest);
  for (const recipeId of [undefined, '../qwen', 'qwen-code-latest', recipe.id + '/..']) {
    await expect(f.run('install', { recipeId })).rejects.toMatchObject({ code:'unsupported' });
  }
  await expect(f.run('reinstall')).rejects.toMatchObject({ code:'unsupported' });
  await expect(f.run('install', { signal:AbortSignal.abort() })).rejects.toMatchObject({ code:'unavailable' });
  await expect(verifyManagedModel({ id:recipe.pluginId, args:['--acp'] })).rejects.toMatchObject({ code:'conflict' });
  expect(existsSync(f.base)).toBe(false);
});

test('setup rejects linked or overlapping roots and leaves existing installs untouched', async () => {
  using f = fixture();
  await expect(f.run('install', { workspace:f.home })).rejects.toMatchObject({ code:'conflict' });
  symlinkSync(f.workspace, f.base);
  await expect(f.run('install')).rejects.toMatchObject({ code:'conflict' });
  expect(readdirSync(f.workspace)).toEqual([]);
  rmSync(f.base);
  mkdirSync(f.base, { mode:0o700 });
  const version = join(f.base, recipe.id);
  symlinkSync(f.workspace, version);
  await expect(f.run('install')).rejects.toMatchObject({ code:'conflict' });
  rmSync(version);
  mkdirSync(version, { mode:0o700 });
  writeFileSync(join(version, 'existing'), 'other');
  await expect(f.run('install')).rejects.toMatchObject({ code:'conflict' });
  expect(readdirSync(version)).toEqual(['existing']);
});

test('detection never executes a matching name or downloads a package', async () => {
  using f = fixture();
  const entry = join(f.searchPath, 'cli-entry.js');
  writeFileSync(entry, '#!/bin/sh\nexit 1\n', { mode:0o700 });
  writeFileSync(join(f.searchPath, 'package.json'), JSON.stringify({ name:recipe.package, version:recipe.version }));
  symlinkSync(entry, join(f.searchPath, 'qwen'));
  expect(await f.run('detect')).toBeNull();
  expect(existsSync(f.base)).toBe(false);
});

// Requires npm registry access, Node and the local model in client.example.json.
test.skipIf(process.env.DUBHIVE_TEST_MANAGED_QWEN !== '1')('real Qwen install, ACP session, rediscovery and integrity checks', async () => {
  using f = fixture();
  using other = fixture();
  const launcher = await f.run('install');
  expect(launcher.command.startsWith(f.base + '/')).toBe(true);
  const plugin = externalLauncher(launcher), initial = statSync(launcher.command).ino;
  const info = await probeAcp(plugin, f.workspace, { timeoutMs:25000, verifySession:true });
  expect(info).toMatchObject({ name:'qwen-code', version:recipe.version, capabilities:{ resume:true } });
  await verifyManagedModel(plugin);
  expect(await f.run('install')).toEqual(launcher);
  expect(statSync(launcher.command).ino).toBe(initial);
  symlinkSync(launcher.command, join(other.searchPath, 'qwen'));
  expect(await other.run('detect')).toEqual(launcher);
  expect(existsSync(other.base)).toBe(false);
  expect(await other.run('detect', { workspace:f.home })).toBeNull();
  appendFileSync(join(dirname(launcher.command), 'cli.js'), '\n');
  await expect(verifyManagedModel(plugin)).rejects.toMatchObject({ code:'conflict' });
  await expect(f.run('detect')).rejects.toMatchObject({ code:'conflict' });
}, 120000);
