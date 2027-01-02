import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, readFile, readdir, rename } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { privateDirectory, sessionHome } from '../../packages/acp/session-home.js';
import { download, verify } from './official-files.js';
import pins from './official-npm-lock.json';

// Pins are [version, npm dist.integrity (SHA-512), expanded tree SHA-512].
// Install the runtime closure directly. No npm resolver, postinstall, global
// links or commands from the workspace. Codex's JS adapter bundles its deps.
const platform = process.platform + '-' + process.arch;
const codex = '@openai/codex-' + platform;
const claude = '@anthropic-ai/claude-code-' + platform;
const qoder = '@qoder-ai/qodercli';
const packages = {
  codex:['@agentclientprotocol/codex-acp', '@openai/codex', codex],
  claude:['@agentclientprotocol/claude-agent-acp', '@agentclientprotocol/sdk',
    '@anthropic-ai/claude-agent-sdk', claude, 'diff', 'zod'],
  qoder:[qoder, qoder + '-ripgrep-' + platform, '@silvia-odwyer/photon-node',
    '@crosscopy/clipboard', ...(platform === 'linux-arm64' ? [] :
      ['@crosscopy/clipboard-' + platform + (process.platform === 'linux' ? '-gnu' : '')]),
    'sharp', 'detect-libc', 'semver', '@img/colour', '@img/sharp-' + platform, '@img/sharp-libvips-' + platform],
};

function launcher(id, modules) {
  const command = join(modules, '@agentclientprotocol', id === 'codex' ? 'codex-acp' : 'claude-agent-acp', 'dist/index.js');
  if (id === 'codex') {
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const target = arch + (process.platform === 'darwin' ? '-apple-darwin' : '-unknown-linux-musl');
    const bin = join(modules, codex, 'vendor', target, 'bin');
    const codexExecutable = join(bin, 'codex');
    return {command, args:[], bin, codexExecutable, login:{command:codexExecutable, args:['login']}};
  }
  if (id === 'claude') {
    const claudeExecutable = join(modules, claude, 'claude');
    return {command, args:[], claudeExecutable, login:{command:claudeExecutable, args:['auth', 'login']}};
  }
  const cli = join(modules, qoder, 'bundle/qodercli.js');
  return {command:cli, args:['--acp'], login:{command:cli, args:['login']}};
}

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

async function unpack(directory, name, signal) {
  const [version, integrity] = pins[name];
  // Codex publishes platform builds as version aliases under a single name.
  const source = name === codex ? '@openai/codex' : name;
  const url = 'https://registry.npmjs.org/' + source + '/-/' + source.split('/').at(-1) + '-' + version + '.tgz';
  const data = await download(url, 180 * 1024 * 1024, signal);
  verify(data, integrity);
  signal.throwIfAborted();
  await new Bun.Archive(data).extract(directory);
  const dest = join(directory, 'node_modules', name);
  await mkdir(dirname(dest), {recursive:true, mode:0o700});
  await rename(join(directory, 'package'), dest);
}

// Keep the validation boundary at the private install root. An extra package
// could otherwise shadow a dependency when Node resolves imports.
async function validate(root, names, signal) {
  let entries = 0, bytes = 0;
  const modules = join(root, 'node_modules');
  const remaining = new Map(names.map(name => [join(modules, name), pins[name][2]]));
  const parents = new Set([modules, ...Array.from(remaining.keys(), dirname)]);
  async function visit(dir, base, hash) {
    for (const name of (await readdir(dir)).sort()) {
      signal.throwIfAborted();
      const path = join(dir, name), stat = await lstat(path);
      if (++entries > 4000 || stat.mode & 0o022) fail('conflict');
      if (stat.isDirectory()) {
        const expected = remaining.get(path);
        if (expected) {
          remaining.delete(path);
          const digest = createHash('sha512');
          await visit(path, path, digest);
          if (digest.digest('base64') !== expected) fail('conflict');
        } else if (hash || parents.has(path)) await visit(path, base, hash);
        else fail('conflict');
      } else {
        if (!hash || !stat.isFile() || stat.nlink !== 1 || (bytes += stat.size) > 450 * 1024 * 1024) fail('conflict');
        const file = createHash('sha512');
        if (stat.size < 1024 * 1024) file.update(await readFile(path));
        else for await (const chunk of createReadStream(path, {signal, highWaterMark:1024 * 1024})) file.update(chunk);
        hash.update(relative(base,path)).update('\0').update(file.digest());
      }
    }
  }
  await visit(root);
  if (remaining.size) fail('conflict');
}

export async function verifiedNpmRuntime(directory, names, install, signal = AbortSignal.timeout(120000)) {
  if (typeof install !== 'boolean' || !Array.isArray(names) || !names.length ||
      names.some(name => typeof name !== 'string' || !Object.hasOwn(pins, name))) fail('unsupported');
  signal.throwIfAborted();
  const identity = await privateDirectory(directory).catch(() => fail('conflict'));
  try {
    if (install) {
      if ((await readdir(directory)).length) fail('conflict');
      for (const name of names) await unpack(directory, name, signal);
    }
    await validate(directory, names, signal);
    if (await privateDirectory(directory) !== identity) fail('conflict');
    signal.throwIfAborted();
  } catch (error) {
    if (error.code === 'conflict') throw error;
    fail(install ? 'install_failed' : 'conflict');
  }
}

export async function npmLauncher({pluginId, directory, install, signal}) {
  if (typeof pluginId !== 'string' || !Object.hasOwn(packages, pluginId) || !pins[codex]) fail('unsupported');
  await verifiedNpmRuntime(directory, packages[pluginId], install, signal);
  const result = launcher(pluginId, join(directory, 'node_modules'));
  if (install) await chmod(result.command, 0o700);
  return result;
}

// Qoder may authenticate and accept session/new with no models. Only its
// explicit account denial means no access. Never publish CLI output.
export async function qoderAccess(client,searchPath,signal) {
  const home = await sessionHome(client,searchPath);
  try {
    const {stdout,stderr} = await promisify(execFile)(client.command,['--list-models'],{
      cwd:home.env.HOME,env:home.env,timeout:25000,signal,maxBuffer:65536,
    });
    return !/no models available for your account/i.test(stdout+'\n'+stderr);
  } finally { await home.close(); }
}
