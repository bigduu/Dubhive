import { access, lstat, mkdir, mkdtemp, readlink, realpath, rm, symlink, unlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

// Every conversation has its own profile. Only the client can select a
// durable one. Probes and one-shot invocations still use disposable homes.
const layouts = {
  bamboo: ['BAMBOO_DATA_DIR', '.bamboo', []],
  codex: ['CODEX_HOME', '.codex', ['auth.json']],
  claude: ['CLAUDE_CONFIG_DIR', '.claude', ['.credentials.json', 'settings.json']],
  kimi: ['KIMI_CODE_HOME', '.kimi-code', ['config.toml', 'credentials', 'oauth', 'device_id']],
  qoder: ['QODER_HOME', '.qoder', []],
  zcode: ['ZCODE_HOME', '.zcode', []],
};

export async function privateDirectory(path) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory() || !isAbsolute(path) || await realpath(path) !== path ||
      (process.getuid && (Number(info.uid) !== process.getuid() || (Number(info.mode) & 0o077)))) {
    throw new Error('Invalid private ACP directory');
  }
  return info.dev + ':' + info.ino;
}

async function settings(original, dest, files, links) {
  for (const name of files) {
    const source = join(original, name), link = join(dest, name);
    // Validate a leftover from an unclean shutdown even if the current
    // account no longer has this setting. Never adopt another account's
    // link or overwrite an adapter-created regular file.
    try {
      if (await readlink(link) !== source) throw new Error('Changed provider profile');
      await unlink(link);
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Unexpected local login or settings file');
    }
    try { await access(source); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    // Never serialize a credential into a registration or transfer it.
    await symlink(source, link);
    links.push({ dest, link, source });
  }
}

export async function sessionHome({ id, args, claudeExecutable }, searchPath, storage) {
  const root = storage ?? await mkdtemp(join(await realpath(tmpdir()), 'dubhive-acp-'));
  const identity = await privateDirectory(root);
  const links = [];
  let scratch;
  const close = async () => {
    if (await privateDirectory(root) !== identity) throw new Error('ACP home changed');
    if (storage === undefined) return rm(root, { recursive: true, force: true, maxRetries: 2 });
    // Persist provider-owned state, never leave links to personal settings
    // deliberately mounted while no process owns the conversation.
    for (const { dest, link, source } of links) {
      await privateDirectory(dest);
      try { if (await readlink(link) === source) await unlink(link); }
      catch (error) { if (error.code !== 'ENOENT' && error.code !== 'EINVAL') throw error; }
    }
    if (scratch) await rm(scratch, { recursive: true, force: true, maxRetries: 2 });
  };
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(DUBHIVE_|CODEX_(?:THREAD_ID|SESSION_ID|SQLITE_HOME|LOG_DIR|SHELL|INTERNAL_)|CLAUDE_CODE_(?:SESSION_ID|EXECUTABLE)|CLAUDECODE$|BAMBOO_SESSION_ID|KIMI_SESSION_ID|NODE_OPTIONS$|BUN_OPTIONS$|PYTHONPATH$)/i.test(key)));
    // A shared service can serve several providers. Do not pass a vendor's
    // shell login to unrelated built-in launchers.
    if (id && id !== 'custom') {
      for (const key of Object.keys(env)) {
        if ((id !== 'claude' && /^(ANTHROPIC|CLAUDE)_/.test(key)) ||
            (id !== 'codex' && /^(OPENAI|CODEX)_/.test(key)) ||
            (id !== 'bamboo' && /^BAMBOO_/.test(key)) ||
            (id !== 'kimi' && /^(KIMI|MOONSHOT)_/.test(key)) ||
            (id !== 'qoder' && /^QODER_/.test(key)) ||
            (id !== 'zcode' && /^ZCODE_/.test(key))) delete env[key];
      }
    }
    if (searchPath) env.PATH = searchPath;
    const user = homedir();
    env.HOME = env.USERPROFILE = root;
    // Cover subprocesses that create their own temporary session root too,
    // including Bamboo if the ACP process has to be terminated.
    scratch = await mkdtemp(join(root, 'tmp-'));
    env.TMPDIR = env.TEMP = env.TMP = scratch;
    env.XDG_CONFIG_HOME = join(root, '.config');
    env.XDG_DATA_HOME = join(root, '.local', 'share');
    env.XDG_STATE_HOME = join(root, '.local', 'state');
    env.XDG_CACHE_HOME = join(root, '.cache');
    for (const [kind, [key, dir, files]] of Object.entries(layouts)) {
      const path = join(root, dir);
      env[key] = path;
      if (id !== kind) continue;
      await mkdir(path, { mode: 0o700, recursive: true });
      await privateDirectory(path);
      const original = process.env[key] || join(user, dir);
      if (!isAbsolute(original)) throw new Error('Invalid local profile');
      // Bamboo opens only its provider configuration from this directory.
      // The native --isolated process owns runtime data in --session-dir.
      if (id === 'bamboo' && args?.includes('--isolated')) env[key] = original;
      else await settings(original, path, files, links);
    }
    if (id === 'claude' && claudeExecutable) env.CLAUDE_CODE_EXECUTABLE = claudeExecutable;
    env.CODEX_SQLITE_HOME = env.CODEX_HOME;
    env.KIMI_SHARE_DIR = join(root, '.kimi');
    env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
    return { env, close };
  } catch (error) {
    await close();
    throw error;
  }
}
