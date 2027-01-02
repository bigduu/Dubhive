import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { GitError, git, transfer } from './git-transport.js';

const invalid = '请核对 OpenCode 授权的本机 Git 仓库、提交和会话目录。';
const check = ok => { if (!ok) throw new GitError(invalid); };

// Require standalone repositories. Linked worktrees, shallow history and
// alternates can move project identity or object access outside this grant.
async function identity(root) {
  const meta = join(root, '.git');
  const ids = await Promise.all([root, meta, join(meta, 'objects')].map(async path => {
    const info = await lstat(path, { bigint:true });
    check(info.isDirectory() && await realpath(path) === path);
    return info.dev + ':' + info.ino;
  }));
  await Promise.all(['commondir','shallow','objects/info/alternates','objects/info/http-alternates'].map(async name => {
    try { await lstat(join(meta, name)); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    check(false);
  }));
  const config = await lstat(join(meta, 'config'));
  check(config.isFile() && config.size <= 1024 * 1024);
  const head = await lstat(join(meta, 'HEAD'));
  check(head.isFile() && head.size <= 4096);
  return ids.join('/');
}

export async function inspectRepository(root) {
  try {
    check(isAbsolute(root) && !/[\p{Cc}]/u.test(root));
    const source = await identity(root);
    const keys = await git(root, 'config', '--file', '.git/config', '--no-includes', '--name-only', '--list');
    check(!/^(?:include(?:if)?\.|extensions\.|core\.(?:worktree|hookspath|fsmonitor|alternaterefscommand|sshcommand)|remote\..*\.(?:promisor|uploadpack)|filter\.|url\.|uploadpack\.|protocol\.)/im.test(keys));
    const [top, meta, bare, commit] = (await git(root, 'rev-parse', '--show-toplevel', '--absolute-git-dir',
      '--is-bare-repository', '--verify', 'HEAD^{commit}')).split('\n');
    check(top === root && meta === join(root, '.git') && bare === 'false' && /^[0-9a-f]{40}$/.test(commit));
    return { root, identity:source, commit };
  } catch { throw new GitError(invalid); }
}

// The slot is Client-owned. Never copy local configuration, uncommitted work,
// a remote URL or hardlinked objects into a model's working directory.
export async function openCheckout(repository, directory, resume) {
  try {
    const { root, commit } = repository;
    const source = await inspectRepository(root);
    check(source.identity === repository.identity && source.commit === commit);
    check(!directory.startsWith(root + sep) && directory !== root);
    await privateDirectory(dirname(directory));
    if (!resume) {
      await mkdir(directory, { mode:0o700 });
      await git(directory, 'init', '--quiet', '--template=');
      await transfer(directory, root, commit);
      const modes = await git(directory, 'ls-tree', '-r', '--format=%(objectmode)', commit);
      check(!modes || modes.split('\n').every(m => m === '100644' || m === '100755'));
      await git(directory, 'checkout', '--quiet', '--detach', commit);
    }
    await privateDirectory(directory);
    const meta = join(directory, '.git');
    const binding = createHash('sha256').update(JSON.stringify([source, await identity(directory)]))
      .update(await readFile(join(meta, 'config'))).digest('hex');
    const marker = directory + '.json';
    if (resume) {
      const info = await lstat(marker);
      check(info.isFile() && info.size === binding.length && await readFile(marker, 'utf8') === binding);
    } else await writeFile(marker, binding, { flag:'wx', mode:0o600 });
    check(await readFile(join(meta, 'HEAD'), 'utf8') === commit + '\n');
    check(await git(directory, 'rev-parse', '--verify', 'HEAD^{commit}') === commit);
    return directory;
  } catch { throw new GitError(invalid); }
}
