import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { npmLauncher, verifiedNpmRuntime } from '../apps/cli/official-npm.js';
import pins from '../apps/cli/official-npm-lock.json';
import { agentRecipes } from '../packages/agent-plugins/recipes.js';
import { probeAcp } from '../packages/acp/index.js';

const plugins = ['codex', 'claude', 'qoder'];

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-official-npm-')));
  const directory = join(root, 'agent'), work = join(root, 'work');
  for (const path of [directory, work]) mkdirSync(path, {mode:0o700});
  return {directory, work, [Symbol.dispose]() { rmSync(root, {recursive:true, force:true}); }};
}

test('each approved npm launcher matches its advertised release on all four architectures', () => {
  const versions = Object.fromEntries(agentRecipes.map(r => [r.pluginId, r.version]));
  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']) {
    expect(pins['@openai/codex-' + platform][0]).toBe(versions.codex + '-' + platform);
    expect(pins['@anthropic-ai/claude-code-' + platform][0]).toBe(versions.claude);
    expect(pins['@qoder-ai/qodercli-ripgrep-' + platform][0]).toBe(versions.qoder);
  }
  for (const [version, archive, tree] of Object.values(pins)) {
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
    expect(Buffer.from(archive, 'base64')).toHaveLength(64);
    expect(Buffer.from(tree, 'base64')).toHaveLength(64);
  }
});

test('npm provisioning rejects untrusted identifiers, reused folders and links before network access', async () => {
  using f = fixture();
  for (const pluginId of ['constructor', '../codex', 'https://example.invalid', ['codex']]) {
    await expect(npmLauncher({...f, pluginId, install:true})).rejects.toMatchObject({code:'unsupported'});
  }
  await expect(verifiedNpmRuntime(f.directory, ['../bad'], true)).rejects.toMatchObject({code:'unsupported'});
  writeFileSync(join(f.directory,'keep'), 'existing');
  await expect(verifiedNpmRuntime(f.directory, ['ws'], true)).rejects.toMatchObject({code:'conflict'});
  rmSync(join(f.directory,'keep'));
  symlinkSync(f.work, join(f.directory, 'node_modules'));
  await expect(verifiedNpmRuntime(f.directory, ['ws'], false)).rejects.toMatchObject({code:'conflict'});
});

// Opt in on a fresh machine or with an isolated HOME and no provider settings.
// These checks exercise the official tarballs and ACP initialize, without prompts.
for (const pluginId of plugins) {
  test.skipIf(process.env.DUBHIVE_TEST_OFFICIAL_NPM !== '1')('install and reprobe ' + pluginId, async () => {
    using f = fixture();
    const options = {pluginId, directory:f.directory};
    const entry = await npmLauncher({...options, install:true});
    expect(entry.command.startsWith(f.directory + '/')).toBe(true);
    expect(entry.login.command.startsWith(f.directory + '/')).toBe(true);
    expect(entry.login.args.at(-1)).toBe('login');
    expect(await npmLauncher({...options, install:false})).toEqual(entry);
    const result = await probeAcp({id:pluginId, ...entry}, f.work, {timeoutMs:20000});
    expect(result.capabilities).toMatchObject({resume:true, model:true});
    appendFileSync(entry.command, '\n');
    await expect(npmLauncher({...options, install:false})).rejects.toMatchObject({code:'conflict'});
  }, 150000);
}
