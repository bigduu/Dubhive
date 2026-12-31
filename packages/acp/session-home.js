import { access, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

// One process gets one disposable profile. The ACP peer may write indexes,
// rollouts, transcripts or checkpoints even when its checkout is temporary.
// Never copy a user's home, import history or mount a whole account directory.
const layouts = {
  bamboo: ['BAMBOO_DATA_DIR', '.bamboo', []],
  codex: ['CODEX_HOME', '.codex', ['auth.json']],
  claude: ['CLAUDE_CONFIG_DIR', '.claude', ['.credentials.json', 'settings.json']],
  kimi: ['KIMI_CODE_HOME', '.kimi-code', ['config.toml', 'credentials', 'oauth', 'device_id']],
  qoder: ['QODER_HOME', '.qoder', []],
  zcode: ['ZCODE_HOME', '.zcode', []],
};

async function settings(original, dest, files) {
  for (const name of files) {
    const source = join(original, name);
    try { await access(source); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    // Same-user, local login/config references only. Never read the secret
    // into JS, serialize it in a registration or transfer it between hosts.
    await symlink(source, join(dest, name));
  }
}

export async function sessionHome({ id, args, claudeExecutable }, searchPath) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dubhive-acp-'));
  const close = () => rm(root, { recursive: true, force: true, maxRetries: 2 });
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
    env.TMPDIR = env.TEMP = env.TMP = join(root, 'tmp');
    await mkdir(env.TMPDIR, { mode: 0o700 });
    env.XDG_CONFIG_HOME = join(root, '.config');
    env.XDG_DATA_HOME = join(root, '.local', 'share');
    env.XDG_STATE_HOME = join(root, '.local', 'state');
    env.XDG_CACHE_HOME = join(root, '.cache');
    for (const [kind, [key, dir, files]] of Object.entries(layouts)) {
      const path = join(root, dir);
      env[key] = path;
      if (id !== kind) continue;
      await mkdir(path, { mode: 0o700 });
      const original = process.env[key] || join(user, dir);
      if (!isAbsolute(original)) throw new Error('Invalid local profile');
      // Bamboo opens only its provider configuration from this directory.
      // The native --isolated process owns the disposable runtime data.
      if (id === 'bamboo' && args?.includes('--isolated')) env[key] = original;
      else await settings(original, path, files);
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
