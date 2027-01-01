import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configureGit, checkoutGit, publishDelivery } from '../apps/cli/git.js';

const cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@localhost', ...args], {
    cwd, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8', stdio: 'pipe',
  }).trim();
}

async function fixture(count = 1) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive git-')));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, '源.git'), dev = join(root, 'dev');
  git(root, 'init', '--bare', '--initial-branch=main', origin);
  git(root, 'clone', origin, dev);
  writeFileSync(join(dev, 'tracked'), 'base');
  git(dev, 'add', 'tracked');
  git(dev, 'commit', '-m', 'base');
  git(dev, 'push', 'origin', 'HEAD:main');
  const base = git(dev, 'rev-parse', 'HEAD'), runId = crypto.randomUUID();
  const config = { repository: 'local-demo', remote: 'origin', base };
  const clients = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const workspace = i ? join(root, 'client ' + i) : dev;
    if (i) git(root, 'clone', origin, workspace);
    const profile = await configureGit(config, workspace);
    return { profile: JSON.parse(JSON.stringify(profile)), workspace };
  }));
  function job(mode, sourceId = null, input = base) {
    return { id: crypto.randomUUID(), git: { repository: config.repository, base, runId, sourceId, input, mode } };
  }
  async function open(task, i = 0) {
    const { profile, workspace } = clients[i];
    const checkout = await checkoutGit(profile, workspace, task);
    cleanup.push(checkout.close);
    return checkout;
  }
  return { root, origin, dev, base, runId, config, job, open };
}

test('automatic publication requires the local receipt, project, branch and unchanged destination', async () => {
  const { root, dev, config, runId, job, open } = await fixture();
  const mirror = join(root, 'mirror.git');
  git(root, 'init', '--bare', mirror);
  git(dev, 'remote', 'add', 'mirror', mirror);
  const publish = { remote: 'mirror', repo: 'org/demo', prefix: 'checks/', transport: 'local' };
  const profile = {
    git: await configureGit({ ...config, branch: 'main', publish }, dev),
    workspace: { real: dev }, projectId: crypto.randomUUID(),
  };
  const assignment = job('write'), checkout = await open(assignment);
  writeFileSync(join(checkout.cwd, 'tracked'), 'approved change');
  const receipt = await checkout.finish();
  const request = {
    projectId: profile.projectId, repository: config.repository, repo: publish.repo,
    runId, assignmentId: assignment.id, ref: receipt.ref, sha: receipt.head, branch: publish.prefix + runId,
  };
  for (const override of [{ projectId: crypto.randomUUID() }, { repo: 'other/demo' },
    { repository: 'other' }, { branch: 'main' }, { ref: 'refs/heads/main' }, { sha: config.base }]) {
    await assert.rejects(publishDelivery(profile, { ...request, ...override }, receipt));
  }
  await assert.rejects(publishDelivery(profile, request, null));
  git(dev, 'remote', 'set-url', 'mirror', git(dev, 'remote', 'get-url', 'origin'));
  await assert.rejects(publishDelivery(profile, request, receipt));
  assert.equal(git(mirror, 'branch', '--list'), '');
  git(dev, 'remote', 'set-url', 'mirror', mirror);
  await publishDelivery(profile, request, receipt);
  await publishDelivery(profile, request, receipt);
  assert.equal(git(mirror, 'rev-parse', 'refs/heads/' + request.branch), receipt.head);
});

test('three independent clients hand off exact commits without copying local files or touching user trees', async () => {
  const { origin, dev, base, runId, job, open } = await fixture(3);
  writeFileSync(join(dev, 'tracked'), 'uncommitted');
  writeFileSync(join(dev, '.env'), 'private');
  const assignment = job('write'), author = await open(assignment);
  assert(!author.cwd.startsWith(dev + '/'));
  assert.equal(readFileSync(join(author.cwd, 'tracked'), 'utf8'), 'base');
  assert(!existsSync(join(author.cwd, '.env')));
  assert.equal(git(author.cwd, 'remote'), '');
  writeFileSync(join(author.cwd, 'tracked'), 'delivered');
  writeFileSync(join(author.cwd, 'new file'), 'new');
  const receipt = await author.finish();
  assert.equal(receipt.ref, 'refs/heads/dubhive/' + runId + '/' + assignment.id);
  assert.equal(git(origin, 'rev-parse', receipt.ref), receipt.head);
  assert.equal(git(origin, 'rev-parse', receipt.head + '^'), base);
  assert.equal(git(origin, 'rev-parse', 'main'), base);
  assert.equal(readFileSync(join(dev, 'tracked'), 'utf8'), 'uncommitted');
  assert.equal(git(dev, 'status', '--porcelain'), 'M tracked\n?? .env');
  await author.close();
  assert(!existsSync(author.cwd));
  const inspect = mode => job(mode, assignment.id, receipt.head);
  for (const [index, mode] of [[1, 'read'], [2, 'test'], [1, 'read']]) {
    const review = await open(inspect(mode), index);
    assert.equal(readFileSync(join(review.cwd, 'new file'), 'utf8'), 'new');
    assert.equal(readFileSync(join(review.cwd, 'tracked'), 'utf8'), 'delivered');
    assert.deepEqual(await review.finish(), { head: receipt.head, ref: null });
    await review.verifyClean();
    writeFileSync(join(review.cwd, 'leftover'), 'QA wrote here');
    await assert.rejects(review.verifyClean());
  }
  await assert.rejects(open(job('read', assignment.id, base), 1));
  const rewrite = await open(inspect('write'));
  const next = await rewrite.finish();
  assert.equal(next.head, receipt.head);
  assert.notEqual(next.ref, receipt.ref);
  assert.equal(git(origin, 'rev-parse', next.ref), receipt.head);
}, 20000);

test('source, destination and mode are derived from the local binding and checked IDs', async () => {
  const { dev, job, open, config } = await fixture();
  const task = job('write');
  for (const override of [{ mode: 'merge' }, { base: 'b'.repeat(40) }, { runId: '../main' },
    { sourceId: '--upload-pack=x' }, { ref: 'refs/heads/main' }, { input: 'a'.repeat(40) },
    { url: '/other' }, { repository: 'elsewhere' }]) {
    await assert.rejects(open({ ...task, git: { ...task.git, ...override } }));
  }
  await assert.rejects(open({ ...task, id: '-p' }));
  await assert.rejects(open(job('read', crypto.randomUUID())));
  await assert.rejects(configureGit({ ...config, remote: '--all' }, dev));
  await assert.rejects(configureGit({ ...config, base: 'HEAD' }, dev));
  await assert.rejects(configureGit({ ...config, command: 'git' }, dev));
  const author = await open(task);
  git(dev, 'remote', 'set-url', '--push', 'origin', 'https://sensitive@invalid.test/secret');
  function safe(err) {
    return !!err.notice && !/sensitive|secret|invalid\.test|dubhive git-/.test(err.message + err.notice);
  }
  await assert.rejects(author.finish(), safe);
  await assert.rejects(open(task), safe);
  await assert.rejects(configureGit(config, dev), safe);
});

test('a competing writer cannot fast-forward an existing assignment ref', async () => {
  const { origin, base, job, open } = await fixture();
  const task = job('write'), first = await open(task), second = await open(task);
  writeFileSync(join(second.cwd, 'extra'), 'later');
  const receipt = await first.finish();
  assert.equal(receipt.head, base);
  await assert.rejects(second.finish());
  assert.equal(git(origin, 'rev-parse', receipt.ref), base);
});

test('review refuses staged changes and checkout refuses links to outside files', async () => {
  const { dev, origin, job, open } = await fixture();
  const review = await open(job('read'));
  writeFileSync(join(review.cwd, 'tracked'), 'edited');
  git(review.cwd, 'add', 'tracked');
  await assert.rejects(review.finish());
  const author = await open(job('write'));
  symlinkSync(join(dev, 'tracked'), join(author.cwd, 'escape'));
  await assert.rejects(author.finish());
  assert.equal(git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/dubhive'), '');
});

test('a local URL change needs explicit rebinding and the temporary repository cannot redirect a commit', async () => {
  const { dev, origin, config, open, job } = await fixture();
  const author = await open(job('write'));
  git(dev, 'remote', 'set-url', 'origin', pathToFileURL(origin).href);
  await assert.rejects(author.finish());
  await assert.rejects(open(job('test')));
  const fresh = await configureGit(config, dev);
  const retried = await checkoutGit(fresh, dev, job('write'));
  cleanup.push(retried.close);
  git(retried.cwd, 'config', 'user.name', 'private');
  await assert.rejects(retried.finish());
  assert.equal(git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/dubhive'), '');
});
