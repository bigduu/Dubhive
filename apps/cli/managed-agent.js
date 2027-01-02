import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { setupRecipe } from '../../packages/agent-plugins/recipes.js';
import qwen from '../../plugins/qwen-code/client.example.json';
import { locations } from './discovery.js';

// This release bundles its dependencies. Use the verified archive directly,
// without invoking npm, loading .npmrc, or executing any lifecycle scripts.
const recipe = setupRecipe('x-qwen-code', 'qwen-code-0.36.1');
const archive = 'https://registry.npmjs.org/@qwen-code/qwen-code/-/qwen-code-0.36.1.tgz';
const integrity = 'UJNQunczvC+M37shhACwSBlp1lVxHk0yUYHvTKitIpc5j1c55YDTczhS3X2bUkiK+r0fsJJHbO0A/BhBy7mZ7Q==';
const contents = '2G4lN4msmqgGjjHldWE2W1mJw4NrRvFS2MpFdIg0iL/uPMUcLdN/ID4zBy+4BBy/XhEbqpj2H/Mah68jT5LaNA==';

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

async function download(url, limit, signal) {
  const response = await fetch(url, { signal, redirect:'error', credentials:'omit', proxy:'' });
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw Error();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit) throw Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

// A matching executable name or package.json is insufficient. Check the
// complete shipped tree, including dynamically loaded chunks, before adoption.
async function verified(root, signal) {
  let entries = 0, bytes = 0;
  const hash = createHash('sha512');
  async function visit(dir) {
    for (const name of (await readdir(dir)).sort()) {
      signal?.throwIfAborted();
      const path = join(dir, name), stat = await lstat(path);
      if (++entries > 3139 || name.startsWith('.') || stat.mode & 0o002) throw Error();
      if (stat.isDirectory()) await visit(path);
      else {
        if (!stat.isFile() || (bytes += stat.size) > 133632829) throw Error();
        hash.update(relative(root, path)).update('\0');
        hash.update(createHash('sha512').update(await readFile(path)).digest());
      }
    }
  }
  try {
    if (await realpath(root) !== root || (await lstat(root)).mode & 0o002) return false;
    const file = join(root, 'package.json'), stat = await lstat(file);
    if (!stat.isFile() || stat.size > 4096) return false;
    const pkg = JSON.parse(await readFile(file, 'utf8'));
    if (pkg.name !== recipe.package || pkg.version !== recipe.version) return false;
    await visit(root);
    return hash.digest('base64') === contents;
  } catch { return false; }
}

async function install(base, target, signal) {
  signal.throwIfAborted();
  await mkdir(base, { mode:0o700, recursive:true });
  const identity = await privateDirectory(base);
  const data = await download(archive, 52 * 1024 * 1024, signal);
  if (createHash('sha512').update(data).digest('base64') !== integrity) fail('install_failed');
  if (await privateDirectory(base) !== identity) fail('conflict');
  const stage = await mkdtemp(join(base, '.install-'));
  try {
    // The SHA512-pinned tarball contains only regular files below package/.
    const count = await new Bun.Archive(data).extract(stage);
    if (count !== 3083 || !await verified(join(stage, 'package'), signal)) fail('install_failed');
    signal.throwIfAborted();
    if (await privateDirectory(base) !== identity) fail('conflict');
    await rename(stage, target);
  } finally {
    if (await privateDirectory(base) === identity) await rm(stage, { recursive:true, force:true });
  }
}

async function checkModel(signal) {
  const timeout = AbortSignal.timeout(4000);
  try {
    const body = await download('http://127.0.0.1:45987/v1/models', 65536, signal ? AbortSignal.any([timeout, signal]) : timeout);
    if (JSON.parse(body.toString()).data.some(row => row.id === 'qwen-native')) return;
  } catch {}
  fail('missing_dependency');
}

export async function verifyManagedModel(plugin, signal) {
  if (plugin.id !== recipe.pluginId || !isDeepStrictEqual(plugin.args, qwen.harness.args) ||
      basename(plugin.command) !== 'cli-entry.js' || !await verified(dirname(plugin.command), signal)) fail('conflict');
  await checkModel(signal);
}

async function provision({ action, home, workspace }, paths, signal) {
  const root = await realpath(home);
  const base = join(root, 'agents'), target = join(base, recipe.id);
  if (base === workspace || base.startsWith(join(workspace, sep)) || workspace.startsWith(base + sep)) fail('conflict');
  await privateDirectory(root);
  const dir = join(target, 'package'), entry = join(dir, 'cli-entry.js');
  const exists = async path => {
    try { await privateDirectory(path); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; fail('conflict'); }
  };
  if (await exists(base) && await exists(target)) {
    if (paths.file(entry) !== entry || !await verified(dir, signal)) fail('conflict');
    return entry;
  }
  const found = paths.find(['qwen']);
  if (found && basename(found) === 'cli-entry.js' && await verified(dirname(found), signal)) return found;
  if (action === 'detect') return null;
  await install(base, target, signal);
  if (paths.file(entry) !== entry) fail('conflict');
  return entry;
}

export async function managedAgent(options) {
  const { action, recipeId, signal } = options;
  if (process.platform === 'win32' || recipeId !== recipe.id || !['install','detect'].includes(action)) fail('unsupported');
  const timeout = AbortSignal.timeout(90000);
  const deadline = signal ? AbortSignal.any([timeout, signal]) : timeout;
  try {
    deadline.throwIfAborted();
    const paths = locations(options.workspace, { previousPath:options.searchPath });
    const command = await provision(options, paths, deadline);
    deadline.throwIfAborted();
    if (!command) return null;
    const { manifest, args } = qwen.harness;
    if (!paths.find(['node'])) fail('missing_dependency');
    await checkModel(deadline);
    return { manifest, command, args:[...args] };
  } catch (error) {
    if (deadline.aborted) fail('unavailable');
    if (['conflict','missing_dependency'].includes(error.code)) throw error;
    fail(action === 'install' ? 'install_failed' : 'unavailable');
  }
}
