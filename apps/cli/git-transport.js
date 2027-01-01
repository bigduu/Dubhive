import { execFile } from 'node:child_process';
import { dirname, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const zero = '0'.repeat(40);
const unavailable = '无法连接 Git 远端，请核对本机 SSH 授权、主机密钥及仓库权限。';
const occupied = '该派工的交付分支已存在，已停止发布。';

export class GitError extends Error {
  constructor(message) {
    super(message);
    this.notice = message;
  }
}

// Parse the literal URL, not a normalized version. Git supports both SSH URL
// and scp notation, but interprets %-escapes, paths and ports differently.
export function validSshAddress(url) {
  if (url.length > 2048) return false;
  const target = /^ssh:\/\/(?:\w[\w.-]*@)?(?<host>\w[\w.-]*)(?::(?<port>[1-9]\d{0,4}))?\/(?<path>.+)$/.exec(url)
    ?? /^\w[\w.-]*@(?<host>\w[\w.-]*):(?<path>.+)$/.exec(url);
  if (!target) return false;
  const { host, port, path } = target.groups;
  if (host.includes('..') || Number(port) > 65535 || path.startsWith('-')) return false;
  return path.split('/').every(part => /^[\p{L}\p{N}._-]+$/u.test(part) && part !== '.' && part !== '..');
}

function sshEnvironment() {
  const socket = process.env.SSH_AUTH_SOCK;
  return {
    GIT_SSH_VARIANT: 'ssh',
    GIT_SSH_COMMAND: '/usr/bin/ssh -oBatchMode=yes -oStrictHostKeyChecking=yes -oForwardAgent=no' +
      ' -oClearAllForwardings=yes -oControlPath=none -oPermitLocalCommand=no -oRequestTTY=no' +
      ' -oConnectTimeout=5 -oConnectionAttempts=1 -oServerAliveInterval=5 -oServerAliveCountMax=2',
    ...(socket && isAbsolute(socket) && { SSH_AUTH_SOCK: socket }),
  };
}

async function run(cwd, transport, args) {
  const binary = Bun.which('git');
  if (!binary) throw new GitError('本机未找到 Git。');
  const ssh = transport === 'ssh';
  const { stdout } = await execute(binary, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'user.name=Dubhive', '-c', 'user.email=dubhive@localhost', ...args,
  ], {
    cwd, timeout: args[0] === 'ls-remote' ? 10000 : 30000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
    env: {
      PATH: dirname(binary) + ':/usr/bin:/bin', HOME: '/dev/null', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: ssh ? 'ssh' : 'file',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1',
      ...(ssh && sshEnvironment()),
    },
  });
  return stdout.replace(/\n$/, '');
}

export function git(cwd, ...args) {
  return run(cwd, 'local', args);
}

async function readRemote(cwd, ...args) {
  try {
    return await run(cwd, 'ssh', args);
  } catch {
    await delay(200);
    try { return await run(cwd, 'ssh', args); }
    catch { throw new GitError(unavailable); }
  }
}

export function probe(cwd, url) {
  // An empty bare repository or a different default branch is valid.
  return readRemote(cwd, 'ls-remote', '--', url, 'HEAD');
}

// No remote, tracking branch, credentials, hardlinks or FETCH_HEAD in the copy.
export function transfer(to, from, spec, transport = 'local') {
  const read = transport === 'ssh' ? readRemote : git;
  return read(to, 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules',
    '--no-auto-maintenance', '--no-write-fetch-head', '--', from, spec);
}

export async function publish(cwd, origin, ref, head, transport) {
  if (transport !== 'ssh') {
    await transfer(origin, cwd, head);
    return git(origin, 'update-ref', '--no-deref', ref, head, zero);
  }
  const inspect = () => readRemote(cwd, 'ls-remote', '--refs', '--', origin, ref);
  if (await inspect()) throw new GitError(occupied);
  for (let attempt = 0; attempt < 2; attempt++) {
    let receipt;
    try {
      // An explicitly empty lease requires the old object ID to be zero.
      // Even a concurrent fast-forward must fail. Never update existing refs.
      receipt = await run(cwd, 'ssh', ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no',
        '--force-with-lease=' + ref + ':', '--', origin, head + ':' + ref]);
    } catch (error) {
      if (/^!\t[^\n]*\t\[(remote )?rejected\]/m.test(error.stdout ?? '')) {
        throw new GitError('远端拒绝创建交付分支，已停止发布。');
      }
      const current = await inspect();
      if (current === head + '\t' + ref) return;
      if (current) throw new GitError(occupied);
      if (attempt === 0) await delay(200);
      continue;
    }
    if (!/^\*\t/m.test(receipt)) throw new GitError(occupied);
    return;
  }
  throw new GitError(unavailable);
}

// CI delivery branches follow the workflow across repair rounds. An ordinary
// push allows creation or fast-forward only. A lost acknowledgement is safe.
export async function advanceBranch(cwd, url, ref, head, transport) {
  const read=()=>run(cwd,transport,['ls-remote','--refs','--',url,ref]);
  const expected=head+'\t'+ref;
  if(await read()===expected) return;
  try {
    await run(cwd,transport,['push','--porcelain','--no-follow-tags','--recurse-submodules=no',
      '--',url,head+':'+ref]);
  } catch {
    if(await read()!==expected) throw new GitError('交付分支推送未确认，请检查远端和分支历史。');
    return;
  }
  if(await read()!==expected) throw new GitError('远端交付分支已变化。');
}
