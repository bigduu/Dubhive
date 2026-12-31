import { afterEach, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkoutGit, configureGit } from '../apps/cli/git.js';

const binary = Bun.which('git');
const cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function git(cwd, ...args) {
  return execFileSync(binary, ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@localhost', ...args], {
    cwd, env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ALLOW_PROTOCOL: 'file' }, encoding: 'utf8', stdio: 'pipe',
  }).trim();
}

// Interpose on the Git process, never on a real network. Even unexpected
// transports are file-only unless this shim supplied the fake SSH endpoint.
function transport(root, origin) {
  const trace = join(root, 'trace'), state = join(root, 'state');
  const socket = join(root, 'agent.sock');
  const patch = { SSH_AUTH_SOCK: socket,
    GIT_SSH_COMMAND: 'untrusted', GIT_SSH: 'untrusted', GIT_SSH_VARIANT: 'plink',
    GIT_CONFIG_GLOBAL: 'untrusted', SSH_ASKPASS: 'untrusted', GIT_ALLOW_PROTOCOL: 'ext' };
  const saved = Object.fromEntries(Object.keys(patch).map(key => [key, process.env[key]]));
  cleanup.push(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  writeFileSync(join(root, 'git'), [
    '#!/bin/sh',
    'if [ "$GIT_ALLOW_PROTOCOL" = file ]; then exec ' + JSON.stringify(binary) + ' "$@"; fi',
    'exec "$0-remote" "$@"',
  ].join('\n'), { mode: 0o700 });
  writeFileSync(join(root, 'git-remote'), [
    '#!' + process.execPath,
    "import { readFileSync } from 'node:fs';",
    'const args = process.argv.slice(2), env = process.env;',
    'const command = env.GIT_SSH_COMMAND;',
    'if (env.GIT_ALLOW_PROTOCOL === "ssh" && command?.startsWith("/usr/bin/ssh ")) {',
    '  env.GIT_SSH_COMMAND = ' + JSON.stringify(join(root, 'ssh')) + ' + command.slice("/usr/bin/ssh".length);',
    '} else env.GIT_ALLOW_PROTOCOL = "file";',
    'const result = Bun.spawnSync([' + JSON.stringify(binary) + ', ...args], {',
    '  env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });',
    'if (args.includes("push") && !result.exitCode && readFileSync(' + JSON.stringify(state) + ', "utf8") === "lost") process.exit(255);',
    'process.exit(result.exitCode);',
  ].join('\n'), { mode: 0o700 });
  writeFileSync(join(root, 'ssh'), [
    '#!' + process.execPath,
    "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';",
    'const args = process.argv.slice(2), env = process.env;',
    'const origin = ' + JSON.stringify(origin) + ', binary = ' + JSON.stringify(binary) + ';',
    'const state = readFileSync(' + JSON.stringify(state) + ', "utf8");',
    'appendFileSync(' + JSON.stringify(trace) + ', JSON.stringify({ args, socket: env.SSH_AUTH_SOCK,',
    '  ask: env.SSH_ASKPASS, variant: env.GIT_SSH_VARIANT, config: env.GIT_CONFIG_GLOBAL }) + "\\n");',
    'if (state === "offline") { console.error("private diagnostic"); process.exit(255); }',
    'const command = args.at(-1).split(" ")[0];',
    'if (!["git-receive-pack", "git-upload-pack"].includes(command)) process.exit(255);',
    'if (state === command) { writeFileSync(' + JSON.stringify(state) + ', "normal"); process.exit(255); }',
    'function local(...argv) {',
    '  return Bun.spawnSync([binary, ...argv], { env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1",',
    '    GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file" }, cwd: origin,',
    '    stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exitCode;',
    '}',
    'if (command === "git-receive-pack" && state.startsWith("refs/")) local("update-ref", state, "main");',
    'process.exit(local(command.slice(4), origin));',
  ].join('\n'), { mode: 0o700 });
  Object.assign(process.env, patch);
  const original = Bun.which;
  const lookup = spyOn(Bun, 'which').mockImplementation(name => name === 'git' ? join(root, 'git') : original(name));
  cleanup.push(() => lookup.mockRestore());
  assert.equal(Bun.which('git'), join(root, 'git'));
  const mode = value => writeFileSync(state, value);
  mode('normal');
  const calls = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { calls, mode, socket };
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-ssh-')));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git'), dev = join(root, 'dev'), review = join(root, 'review');
  git(root, 'init', '--bare', '--initial-branch=main', origin);
  git(root, 'clone', origin, dev);
  writeFileSync(join(dev, 'source'), 'initial');
  git(dev, 'add', 'source');
  git(dev, 'commit', '-m', 'initial');
  git(dev, 'push', 'origin', 'HEAD:main');
  git(root, 'clone', origin, review);
  const url = 'ssh://user@host-alias:2222/owner/repo.git';
  git(dev, 'remote', 'set-url', 'origin', url);
  git(review, 'remote', 'set-url', 'origin', 'git@alias:owner/repo.git');
  const base = git(dev, 'rev-parse', 'HEAD'), runId = crypto.randomUUID();
  const config = { repository: 'example', remote: 'origin', base, transport: 'ssh' };
  const job = (mode, sourceId = null, input = base) => ({ id: crypto.randomUUID(),
    git: { repository: config.repository, base, runId, sourceId, input, mode } });
  async function open(task, workspace = dev, profile) {
    const local = profile ?? await configureGit(config, workspace);
    const checkout = await checkoutGit(JSON.parse(JSON.stringify(local)), workspace, task);
    cleanup.push(checkout.close);
    return checkout;
  }
  return { root, origin, dev, review, url, base, config, job, open, ...transport(root, origin) };
}

test('SSH handoff uses pinned URLs, clean Git settings and real upload-pack / receive-pack over a local stub', async () => {
  const { dev, review, origin, base, job, open, calls, socket, mode } = fixture();
  for (const key of ['core.sshCommand', 'remote.origin.uploadpack', 'remote.origin.receivepack']) {
    git(dev, 'config', key, 'untrusted');
  }
  const task = job('write'), author = await open(task);
  assert.equal(calls().length, 1);
  assert(calls()[0].args.at(-1).startsWith('git-upload-pack'));
  writeFileSync(join(author.cwd, 'source'), 'new');
  mode('git-receive-pack');
  const { head, ref } = await author.finish();
  assert.equal(git(origin, 'rev-parse', ref), head);
  assert.equal(git(origin, 'rev-parse', 'main'), base);
  assert.equal(git(author.cwd, 'remote'), '');
  const checkout = await open(job('read', task.id, head), review);
  assert.equal(readFileSync(join(checkout.cwd, 'source'), 'utf8'), 'new');
  assert.deepEqual(await checkout.finish(), { head, ref: null });
  await assert.rejects(open(job('test', task.id, base), review));
  const trace = calls();
  assert.equal(trace.filter(({ args }) => args.at(-1).startsWith('git-receive-pack')).length, 2);
  assert(trace.some(({ args }) => args.includes('user@host-alias') && args.includes('2222') &&
    args.at(-1) === "git-receive-pack '/owner/repo.git'"));
  assert(trace.some(({ args }) => args.includes('git@alias') && args.at(-1) === "git-upload-pack 'owner/repo.git'"));
  for (const row of trace) {
    assert.equal(row.socket, socket);
    assert.equal(row.ask, undefined);
    assert.equal(row.variant, 'ssh');
    assert.equal(row.config, '/dev/null');
    for (const flag of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no']) {
      assert(row.args.includes('-o' + flag));
    }
  }
}, 20000);

test('SSH is explicit, rejects unsafe URLs, and a changed fetch or push URL cannot publish', async () => {
  const { dev, url, config, job, open, calls } = fixture();
  for (const transport of [undefined, 'local', 'http']) {
    await assert.rejects(configureGit({ ...config, transport }, dev));
  }
  const valid = 'ssh://host.invalid/Users/runner/tasks/origin.git';
  git(dev, 'remote', 'set-url', 'origin', valid);
  const local = await configureGit(config, dev);
  assert.equal(local.transport, 'ssh');
  const author = await open(job('write'), dev, local);
  git(dev, 'remote', 'set-url', '--push', 'origin', url);
  await assert.rejects(author.finish());
  git(dev, 'remote', 'set-url', 'origin', url);
  await assert.rejects(open(job('write'), dev, local));
  git(dev, 'config', '--unset-all', 'remote.origin.pushurl');
  for (const address of ['https://host/repo.git', 'file:///local.git', 'ssh://u:pass@host/repo.git',
    'ssh://-o/repo', 'ssh://host:65536/a.git', 'ssh://host/a/../b', 'ssh://host/%0adanger',
    'ssh://host/repo.git?arg', 'git@host:-oX', 'git@host:a;echo', 'ext::cmd', 'git@-o:a.git']) {
    git(dev, 'remote', 'set-url', 'origin', address);
    await assert.rejects(configureGit(config, dev));
  }
  assert.equal(calls().length, 1);
}, 20000);

test('create-only push rejects an existing ref and a concurrent fast-forward, even after a lost reply', async () => {
  const { origin, base, job, open, mode, calls } = fixture();
  const task = job('write'), first = await open(task);
  mode('lost');
  const { head, ref } = await first.finish();
  assert.equal(head, base);
  assert.equal(git(origin, 'rev-parse', ref), base);
  assert(calls().at(-1).args.at(-1).startsWith('git-upload-pack'));
  mode('normal');
  await assert.rejects((await open(task)).finish());
  const race = job('write'), other = await open(race);
  writeFileSync(join(other.cwd, 'source'), 'concurrent');
  const target = 'refs/heads/dubhive/' + race.git.runId + '/' + race.id;
  mode(target);
  await assert.rejects(other.finish());
  assert.equal(git(origin, 'rev-parse', target), base);
}, 20000);

test('offline failures do not claim a delivery or leak an SSH URL or diagnostics', async () => {
  const { origin, mode, open, job, config, dev, calls } = fixture();
  const sanitized = error => !!error.notice && !/private|host-alias|repo\.git|dubhive-ssh/.test(error.notice + error.message);
  git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/unborn');
  mode('git-upload-pack');
  const profile = await configureGit(config, dev);
  assert.equal(calls().length, 2);
  const author = await open(job('write'), dev, profile);
  mode('offline');
  await assert.rejects(configureGit(config, dev), sanitized);
  assert.equal(calls().length, 4);
  await assert.rejects(author.finish(), sanitized);
  await assert.rejects(open(job('read', crypto.randomUUID()), dev, profile), sanitized);
  assert.equal(git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/dubhive'), '');
}, 10000);

test('a failed SSH publication leaves a recoverable delta after cleanup and never overwrites it', async () => {
  const { root, config, dev, review, base, job, mode, origin } = fixture();
  const profile = await configureGit(config, dev);
  const task = job('write'), dir = 'recovery-' + task.id;
  const bundle = join(root, dir, 'delivery.bundle');
  mode('offline');
  async function fail(text, expected) {
    const author = await checkoutGit(profile, dev, task, root);
    try {
      writeFileSync(join(author.cwd, 'source'), text);
      await assert.rejects(author.finish(), error => error.notice.includes(expected) &&
        !error.notice.includes(root) && !error.notice.includes('host-alias'));
      return git(author.cwd, 'rev-parse', 'HEAD');
    } finally { await author.close(); }
  }
  const sha = await fail('undelivered', dir + '/delivery.bundle');
  await fail('another', '未能保留恢复包');
  git(review, 'bundle', 'verify', bundle);
  git(review, 'fetch', bundle, 'HEAD');
  assert.equal(git(review, 'rev-parse', 'FETCH_HEAD'), sha);
  assert.equal(git(review, 'rev-parse', 'FETCH_HEAD^'), base);
  assert.equal(git(review, 'show', 'FETCH_HEAD:source'), 'undelivered');
  assert.equal(git(dev, 'status', '--porcelain'), '');
  assert.equal(git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/dubhive'), '');
}, 15000);

test('an explicit local binding and a pre-transport local profile still run without SSH', async () => {
  const { origin, dev, config, open, job, calls, base } = fixture();
  git(dev, 'remote', 'set-url', 'origin', origin);
  const profile = await configureGit({ ...config, transport: 'local' }, dev);
  assert.equal(profile.transport, 'local');
  delete profile.transport;
  const old = await open(job('read'), dev, profile);
  assert.deepEqual(await old.finish(), { head: base, ref: null });
  assert.deepEqual(calls(), []);
}, 10000);
