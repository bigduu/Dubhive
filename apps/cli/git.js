import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { GitError, git, probe, publish, transfer, validSshAddress, advanceBranch } from './git-transport.js';

const alias = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const zero = '0'.repeat(40);
const invalid = 'Git 仓库、任务或提交与本机授权不符。';
const changed = 'Git 工作区或远端已变更，请在本机重新确认绑定。';
const dirty = '临时工作区已变更，无法确认交付。';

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

function matches(pattern, value) {
  return typeof value === 'string' && pattern.test(value);
}

function only(object, keys) {
  return object && Object.keys(object).every(key => keys.includes(key));
}

async function binding(workspace, remote, transport = 'local') {
  check(isAbsolute(workspace) && matches(alias, remote) && ['ssh', 'local'].includes(transport));
  const root = await realpath(workspace);
  const [top, url, push] = await Promise.all([
    git(root, 'rev-parse', '--show-toplevel'),
    git(root, 'remote', 'get-url', '--all', remote),
    git(root, 'remote', 'get-url', '--push', '--all', remote),
  ]);
  check(top === root && url === push && !/[\x00-\x1f\x7f]/.test(url), changed);
  if (transport === 'ssh') {
    check(validSshAddress(url), '请指定受支持的 SSH Git 远端。');
    check(await git(root, 'config', '--local', '--get-all', 'remote.' + remote + '.url') === url, changed);
    return { root, url, origin: url };
  }
  const path = url.startsWith('file:///') ? fileURLToPath(url) : url;
  check(isAbsolute(path), '请为 Git 远端指定本机裸仓库的绝对路径。');
  const origin = await realpath(path);
  const info = await stat(origin, { bigint: true });
  check(await git(origin, 'rev-parse', '--is-bare-repository', '--absolute-git-dir') === 'true\n' + origin, changed);
  return { root, url, origin, identity: info.dev + ':' + info.ino };
}

async function temporary({ root, origin }, stable) {
  const temp = stable ? dirname(stable) : await realpath(tmpdir());
  check([root, origin].every(path => temp !== path && !temp.startsWith(path + sep)));
  // Native load requires the original cwd. Recreate only the locally
  // allocated checkout, never adopt a dirty repository after a crash.
  const cwd = stable ?? await mkdtemp(join(temp, 'dubhive-git-'));
  if (stable) {
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    await privateDirectory(cwd);
    if ((await readdir(cwd)).length) {
      // A crash after recording a receipt can leave a complete checkout.
      // Preserve it for inspection, then fetch a clean tree at the old path.
      const recovery = await mkdtemp(join(temp, 'recovery-'));
      await rename(cwd, join(recovery, 'checkout'));
      await mkdir(cwd, { mode: 0o700 });
      await privateDirectory(cwd);
    }
  }
  const info = await lstat(cwd, { bigint: true });
  async function owned() {
    const current = await lstat(cwd, { bigint: true });
    check(current.isDirectory() && current.dev === info.dev && current.ino === info.ino &&
      await realpath(cwd) === cwd, dirty);
  }
  // A live ACP peer owns a cwd inode. Discard all files (including .git,
  // ignored or untracked files) between turns without replacing that inode.
  const clear = () => safe(async () => {
    await owned();
    for (const name of await readdir(cwd)) await rm(join(cwd, name), { recursive: true, force: true });
  });
  let closing;
  const close = () => closing ??= safe(async () => {
    await owned();
    await rm(cwd, { recursive: true, force: true });
  });
  try {
    await git(cwd, 'init', '--quiet', '--template=');
    return { cwd, clear, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function configureGit(config, workspace) {
  return safe(async () => {
    check(only(config, ['repository', 'remote', 'base', 'transport', 'branch', 'publish']));
    const { repository, remote, branch, transport = 'local' } = config;
    check(matches(alias, repository));
    const local = await binding(workspace, remote, transport);
    let base = config.base;
    if (branch !== undefined) {
      check(typeof branch === 'string' && branch.length <= 120 &&
        branch.split('/').every(s => /^[a-zA-Z0-9_][\w.-]*$/.test(s) && !s.includes('..') && !s.endsWith('.') && !s.endsWith('.lock')));
      const head = await git(local.root, 'rev-parse', '--verify', 'refs/heads/' + branch + '^{commit}');
      check(base === undefined || base === head, '基准分支和本机配置的提交不一致。');
      base = head;
    }
    check(matches(sha, base) && base !== zero);
    check(await git(local.root, 'cat-file', '-t', base) === 'commit');
    if (transport === 'ssh') {
      // Never run a network command in a user's configured repository.
      const { cwd, close } = await temporary(local);
      try { await probe(cwd, local.url); }
      finally { await close(); }
    }
    const result = { repository, remote, base, transport, ...local, ...(branch && {branch}) };
    if (config.publish !== undefined) {
      check(only(config.publish,['repo','prefix','remote','transport']));
      const {repo,prefix,remote: name,transport: target = 'ssh'} = config.publish;
      check(matches(/^[\w-]+\/[\w.-]+$/,repo) && repo.length<=160 && !['.','..'].includes(repo.split('/')[1]) &&
        matches(/^(?:[\w-]+\/)+$/,prefix) && prefix.length<=80 && !prefix.startsWith('dubhive/'));
      const destination = await binding(workspace,name,target);
      if (target === 'ssh') check(['git@github.com:'+repo+'.git','ssh://git@github.com/'+repo+'.git'].includes(destination.url),
        '自动发布仅支持本机授权的 GitHub SSH 仓库。');
      result.publish = {repo,prefix,remote:name,transport:target,...destination};
    }
    return result;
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

async function regularFiles(cwd, tree) {
  const modes = await git(cwd, 'ls-tree', '-r', '--format=%(objectmode)', tree);
  check(!modes || modes.split('\n').every(m => m === '100644' || m === '100755'),
    'Git 交接仅支持普通文件，请移除符号链接和子模块。');
}

async function checkFile(path, expected) {
  const info = await lstat(path);
  check(info.isFile() && info.size === Buffer.byteLength(expected) && await readFile(path, 'utf8') === expected, dirty);
}

// The temporary checkout disappears even if the SSH server is unreachable.
// Preserve only this delivery's delta. Never retry a workflow from a bundle.
async function recordUnconfirmed(cwd, home, id, input, error) {
  const reason = error instanceof GitError ? error.notice : '未能确认 Git 发布结果。';
  try {
    const dir = join(home, 'recovery-' + id);
    await mkdir(dir, { mode: 0o700 });
    const bundle = join(dir, 'delivery.bundle');
    await git(cwd, 'bundle', 'create', bundle, 'HEAD', '^' + input);
    await git(cwd, 'bundle', 'verify', bundle);
  } catch {
    throw new GitError(reason + ' 未能保留恢复包，请核对原会话和远端分支。');
  }
  throw new GitError(reason + ' 开发机 Client 数据目录已保留 recovery-' + id + '/delivery.bundle，请人工核对远端分支。');
}

export async function checkoutGit(profile, workspace, job, home, retained, stable, authorize) {
  return safe(async () => {
    const { input, base, source, ref } = plan(profile, job);
    async function revalidate() {
      const current = await binding(workspace, profile.remote, profile.transport);
      authorize?.();
      check(Object.keys(current).every(key => current[key] === profile[key]), changed);
      return current;
    }
    const { root, origin } = await revalidate();
    if (retained && stable) check(retained.cwd === stable, changed);
    const directory = retained ?? await temporary({ root, origin }, stable);
    const { cwd, close } = directory;
    try {
      if (retained) {
        await directory.clear();
        await git(cwd, 'init', '--quiet', '--template=');
      }
      await transfer(cwd, source ? origin : root, (source || base) + ':refs/dubhive/input',
        source ? profile.transport : 'local');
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
          try {
            await revalidate();
            await publish(cwd, origin, ref, head, profile.transport);
          } catch (error) {
            if (home && profile.transport === 'ssh' && head !== input) {
              await recordUnconfirmed(cwd, home, job.id, input, error);
            }
            throw error;
          }
        }
        return { head, ref };
      }
      return { cwd, finish: () => safe(finish), verifyClean, close, directory };
    } catch (error) {
      if (!retained) await close();
      throw error;
    }
  });
}

// Rehydrate a single, acknowledged writer delivery in a new checkout. Do not
// push from the user's working tree, from an ACP session, or from a URL in a job.
export async function publishDelivery(profile, request, receipt, authorize) {
  return safe(async()=>{
    const source=profile.git, target=source?.publish;
    const {runId,assignmentId,ref,sha:head,branch,repository,projectId,repo}=request;
    check(target && projectId===profile.projectId && source.repository===repository && target.repo===repo &&
      matches(uuid,runId) && matches(uuid,assignmentId) && matches(sha,head) &&
      branch===target.prefix+runId && ref==='refs/heads/dubhive/'+runId+'/'+assignmentId &&
      receipt?.head===head && receipt.ref===ref);
    async function validate() {
      for(const record of [source,target]) {
        const live=await binding(profile.workspace.real,record.remote,record.transport);
        check(Object.keys(live).every(k=>live[k]===record[k]),changed);
      }
      authorize?.();
    }
    await validate();
    const {cwd,close}=await temporary(source);
    try {
      await transfer(cwd,source.origin,ref+':refs/dubhive/delivery',source.transport);
      check(await git(cwd,'rev-parse','refs/dubhive/delivery')===head);
      await git(cwd,'merge-base','--is-ancestor',source.base,head);
      await validate();
      await advanceBranch(cwd,target.origin,'refs/heads/'+branch,head,target.transport);
    } finally { await close(); }
  });
}
