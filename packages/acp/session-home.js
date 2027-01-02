import { access, lstat, mkdir, mkdtemp, readlink, realpath, rm, symlink, unlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { configureModel } from './local-model.js';
import { isolationFor, providers } from './providers.js';

export async function privateDirectory(path) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory() || !isAbsolute(path) || await realpath(path) !== path ||
      (process.getuid && (Number(info.uid) !== process.getuid() || (Number(info.mode) & 0o077)))) {
    throw new Error('Invalid private ACP directory');
  }
  return info.dev + ':' + info.ino;
}

async function settings(original, dest, files, links, managed) {
  for (const name of files) {
    const source = join(original, name), link = join(dest, name);
    if (dirname(link) !== dest) {
      await mkdir(dirname(link),{recursive:true,mode:0o700});
      await privateDirectory(dirname(link));
    }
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
    if (managed && await realpath(source) !== source) throw new Error('Changed managed profile');
    // Never serialize a credential into a registration or transfer it.
    await symlink(source, link);
    links.push({ dest, link, source });
  }
}

export async function sessionHome(client, searchPath, storage) {
  const { args } = client;
  const id = isolationFor(client);
  const root = storage ?? await mkdtemp(join(await realpath(tmpdir()), 'dubhive-acp-'));
  const identity = await privateDirectory(root);
  const links = [];
  let scratch, localModel;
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
    // External launchers start with process essentials. Account-specific
    // variables require explicit local consent to a provider profile.
    if (client.pluginVersion || client.accountRoot) {
      const prefixes = client.accountRoot ? [] : providers.find(p => p.id === id)?.prefixes ?? [];
      for (const key of Object.keys(env)) {
        if (!/^(PATH|LANG|LC_\w+|TZ|TERM|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/i.test(key) &&
            !prefixes.some(prefix => key.startsWith(prefix))) delete env[key];
      }
    }
    // A shared service can serve several providers. Do not pass a vendor's
    // shell login to unrelated built-in launchers.
    if (!client.pluginVersion && id && id !== 'custom') {
      const excluded = providers.filter(provider => provider.id !== id).flatMap(provider => provider.prefixes);
      for (const key of Object.keys(env)) {
        if (excluded.some(prefix => key.startsWith(prefix))) delete env[key];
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
    for (const plugin of providers) {
      const { id: kind, home: key, dir, files } = plugin;
      const path = join(root, dir);
      env[key] = path;
      plugin.isolate?.(env, root);
      if (id !== kind) continue;
      await mkdir(path, { mode: 0o700, recursive: true });
      await privateDirectory(path);
      if (client.accountRoot && await privateDirectory(client.accountRoot) !== client.accountIdentity)
        throw new Error('Client account directory changed');
      const original = client.accountRoot ? join(client.accountRoot,dir) : process.env[key] || join(user, dir);
      if (!isAbsolute(original)) throw new Error('Invalid local profile');
      localModel = await configureModel(client, id, root, env);
      plugin.environment?.(env, client);
      if (localModel) continue;
      if (plugin.configurationOnly?.(args)) {
        if (client.accountRoot) await privateDirectory(original);
        env[key] = original;
      } else if (client.accountRoot) await settings(original, path, plugin.managedFiles ?? files, links, true);
      else await settings(original, path, files, links);
    }
    return { env, close, localModel };
  } catch (error) {
    await close();
    throw error;
  }
}
