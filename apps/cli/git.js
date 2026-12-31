import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const alias = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const zero = '0'.repeat(40);
const invalid = 'Git 仓库、任务或提交与本机授权不符。';
const changed = 'Git 工作区或远端已变更，请在本机重新确认绑定。';
const dirty = '临时工作区已变更，无法确认交付。';

class GitError extends Error {
  constructor(message) {
    super(message);
    this.notice = message;
  }
}

function check(ok, message = invalid) {
  if (!ok) throw new GitError(message);
}

// Native errors include command arguments, repository locations and diagnostics.
async function safe(action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof GitError) throw error;
    throw new GitError('本机 Git 操作失败，请核对仓库、提交和设备权限。');
  }
}

async function git(cwd, ...args) {
  const binary = Bun.which('git');
  check(binary, '本机未找到 Git。');
  const { stdout } = await execute(binary, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'user.name=Dubhive', '-c', 'user.email=dubhive@localhost', ...args,
  ], {
    cwd, timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
    env: {
      PATH: dirname(binary) + ':/usr/bin:/bin', HOME: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1',
    },
  });
  return stdout.replace(/\n$/, '');
}

function matches(pattern, value) {
  return typeof value === 'string' && pattern.test(value);
}

function only(object, keys) {
  return object && Object.keys(object).every(key => keys.includes(key));
}

async function binding(workspace, remote) {
  check(isAbsolute(workspace) && matches(alias, remote));
  const root = await realpath(workspace);
  const [top, url, push] = await Promise.all([
    git(root, 'rev-parse', '--show-toplevel'),
    git(root, 'remote', 'get-url', '--all', remote),
    git(root, 'remote', 'get-url', '--push', '--all', remote),
  ]);
  check(top === root && url === push && !/[\x00-\x1f\x7f]/.test(url), changed);
  const path = url.startsWith('file:///') ? fileURLToPath(url) : url;
  check(isAbsolute(path), '请为 Git 远端指定本机裸仓库的绝对路径。');
  const origin = await realpath(path);
  const info = await stat(origin, { bigint: true });
  check(await git(origin, 'rev-parse', '--is-bare-repository', '--absolute-git-dir') === 'true\n' + origin, changed);
  return { root, url, origin, identity: info.dev + ':' + info.ino };
}

export async function configureGit(config, workspace) {
  return safe(async () => {
    check(only(config, ['repository', 'remote', 'base']));
    const { repository, remote, base } = config;
    check(matches(alias, repository) && matches(sha, base) && base !== zero);
    const local = await binding(workspace, remote);
    check(await git(local.root, 'cat-file', '-t', base) === 'commit');
    return { repository, remote, base, ...local };
  });
}

function plan(profile, job) {
  const task = job?.git;
  check(only(task, ['repository', 'base', 'runId', 'sourceId', 'input', 'mode']));
  const { repository, base, runId, sourceId, input, mode } = task;
  check(matches(alias, repository) && repository === profile.repository &&
    matches(sha, base) && base === profile.base && matches(sha, input) &&
    matches(uuid, runId) && matches(uuid, job.id) && ['write', 'read', 'test'].includes(mode));
  check(sourceId === null ? input === base : matches(uuid, sourceId) && sourceId !== job.id);
  const prefix = 'refs/heads/dubhive/' + runId + '/';
  return { input, base, source: sourceId && prefix + sourceId, ref: mode === 'write' ? prefix + job.id : null };
}

// No remote, tracking branch, credentials, hardlinks or FETCH_HEAD in the copy.
function transfer(to, from, spec) {
  return git(to, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules',
    '--no-auto-maintenance', '--no-write-fetch-head', '--', from, spec);
}

async function regularFiles(cwd, tree) {
  const modes = await git(cwd, 'ls-tree', '-r', '--format=%(objectmode)', tree);
  check(!modes || modes.split('\n').every(m => m === '100644' || m === '100755'),
    'Git 交接仅支持普通文件，请移除符号链接和子模块。');
}

async function checkFile(path, expected) {
  const info = await lstat(path);
  check(info.isFile() && info.size === Buffer.byteLength(expected) && await readFile(path, 'utf8') === expected, dirty);
}

export async function checkoutGit(profile, workspace, job) {
  return safe(async () => {
    const { input, base, source, ref } = plan(profile, job);
    async function revalidate() {
      const current = await binding(workspace, profile.remote);
      check(Object.keys(current).every(key => current[key] === profile[key]), changed);
      return current;
    }
    const { root, origin } = await revalidate();
    const temp = await realpath(tmpdir());
    check([root, origin].every(path => temp !== path && !temp.startsWith(path + sep)));
    const cwd = await mkdtemp(join(temp, 'dubhive-git-'));
    const close = () => safe(() => rm(cwd, { recursive: true, force: true }));
    try {
      await git(cwd, 'init', '--quiet', '--template=');
      await transfer(cwd, source ? origin : root, (source || base) + ':refs/dubhive/input');
      check(await git(cwd, 'rev-parse', 'refs/dubhive/input') === input);
      await git(cwd, 'merge-base', '--is-ancestor', base, input);
      await regularFiles(cwd, input);
      await git(cwd, 'checkout', '--quiet', '--detach', input);
      const meta = join(cwd, '.git'), config = join(meta, 'config');
      const original = await readFile(config, 'utf8');
      let head = input;
      async function unchangedHead() {
        // The agent must leave the detached repository as we created it.
        // Never commit through a redirected HEAD, config, or common Git dir.
        check(await realpath(meta) === meta && !(await readdir(meta)).includes('commondir'), dirty);
        await checkFile(config, original);
        await checkFile(join(meta, 'HEAD'), head + '\n');
      }
      const verifyClean = () => safe(async () => {
        await unchangedHead();
        check(!await git(cwd, 'status', '--porcelain=v1', '--untracked-files=all',
          ref ? '--ignored=no' : '--ignored=matching'), dirty);
      });
      async function finish() {
        if (ref) {
          await unchangedHead();
          await git(cwd, 'add', '--all', '--', '.');
          const tree = await git(cwd, 'write-tree');
          await regularFiles(cwd, tree);
          if (tree !== await git(cwd, 'rev-parse', input + '^{tree}')) {
            await git(cwd, 'commit', '--quiet', '--no-gpg-sign', '-m', 'Dubhive delivery ' + job.id);
            head = await git(cwd, 'rev-parse', 'HEAD');
            check(matches(sha, head));
          }
        }
        await verifyClean();
        if (ref) {
          await revalidate();
          // Local bare transport. Import objects without updating any refs, then
          // atomically create the delivery ref. Even a fast-forward must fail.
          await transfer(origin, cwd, head);
          await git(origin, 'update-ref', '--no-deref', ref, head, zero);
        }
        return { head, ref };
      }
      return { cwd, finish: () => safe(finish), verifyClean, close };
    } catch (error) {
      await close();
      throw error;
    }
  });
}
