import { accessSync, constants, existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { qoderAccess } from './official-npm.js';
import { installedOfficial, needsLogin } from './official-agents.js';
import { probeAcp } from '../../packages/acp/index.js';
import { isolationFor, providers, supportsSessionMcp } from '../../packages/acp/providers.js';

// Keep explicit and legacy single-harness profiles narrow. Recognize the
// user-selected launcher (including npm's .bin link) before resolving it.
export function identifyLauncher(harness) {
  const name = basename(harness.executable?.path ?? harness.command).replace(/\.(exe|cmd)$/i, '');
  return providers.find(item => (item.commands.includes(name) || (item.explicitName && item.explicitName === harness.name)) &&
    (!item.args || item.args[0] === harness.args?.[0]))?.id ?? 'custom';
}

const windows = process.platform === 'win32';
const systemDirs = windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/home/linuxbrew/.linuxbrew/bin'];
const homeDirs = [
  '.local/bin', '.bun/bin', '.cargo/bin', '.npm-global/bin', '.volta/bin', '.local/share/pnpm',
  ...providers.flatMap(plugin => plugin.bins),
  ...(windows ? ['AppData/Roaming/npm', 'AppData/Local/Microsoft/WinGet/Links'] : []),
];

function real(path) {
  try { return realpathSync(path); }
  catch { return null; }
}

function within(dir, path) {
  const rel = relative(dir, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

export function locations(workspace, options) {
  const home = real(options.home ?? homedir());
  // Registration has already canonicalized the Git root. Discovery must
  // not open a removable checkout on login. Execution revalidates it.
  const registered = typeof workspace === 'string' && options.gitRoot === workspace && isAbsolute(workspace);
  const ignored = [real(process.cwd()), registered ? workspace : real(workspace)].filter(Boolean);
  // A daemon often starts in / or the user's home. Exclude the directory
  // itself in those cases, not every installed program underneath it.
  const projects = ignored.filter(dir => dir !== home && dirname(dir) !== dir);
  for (const root of [...projects]) {
    if (registered && root === workspace) continue;
    for (let dir = root; dir !== home && dirname(dir) !== dir; dir = dirname(dir)) {
      if (existsSync(join(dir, '.git'))) {
        projects.push(dir);
        break;
      }
    }
  }
  const unsafe = path => projects.some(root => within(root, path));
  const privateBin = home && join(home, '.local/share/dubhive/adapters/node_modules/.bin');
  const paths = new Set();
  const candidates = [
    home && join(home, '.local/share/dubhive/bin'), privateBin,
    ...(options.previousPath ?? '').split(delimiter), ...(options.path ?? process.env.PATH ?? '').split(delimiter),
    ...(home ? homeDirs.map(dir => join(home, dir)) : []),
    ...(options.systemDirs ?? systemDirs),
  ];
  for (const path of candidates) {
    if (!path || !isAbsolute(path) || /\p{Cc}/u.test(path) || unsafe(resolve(path))) continue;
    const dir = real(path);
    if (!dir || dir.includes(delimiter) || /\p{Cc}/u.test(dir) || ignored.includes(dir) || unsafe(dir)) continue;
    if (path !== privateBin && [path, dir].some(p => /(^|[\\/])node_modules[\\/]\.bin([\\/]|$)/i.test(p))) continue;
    try {
      const info = statSync(dir);
      if (info.isDirectory() && (windows || !(info.mode & 0o002))) paths.add(dir);
    } catch {}
  }
  function file(path, executable = true) {
    const command = real(path);
    if (!command || /\p{Cc}/u.test(command) || unsafe(command)) return;
    try {
      const info = statSync(command);
      if (!info.isFile() || (!windows && (info.mode & 0o002))) return;
      if (executable) accessSync(command, constants.X_OK);
      return command;
    } catch {}
  }
  function find(names) {
    for (const dir of paths) {
      for (const name of names) {
        for (const suffix of windows ? ['.exe', '.cmd', ''] : ['']) {
          const command = file(join(dir, name + suffix));
          if (command) return command;
        }
      }
    }
  }
  function desktop({bundles = [], windows:win, linux}) {
    if (process.platform === 'darwin') {
      const roots = options.systemDirs ? [] : ['/Applications'];
      if (home) roots.push(join(home, 'Applications'));
      return roots.some(root => bundles.some(bundle => file(join(root, bundle), false)));
    }
    if (windows) return win && home && file(join(home, win), false);
    return linux && !options.systemDirs && file(linux);
  }
  const temp = [real(tmpdir()), home].find(dir => dir && !unsafe(dir));
  return { find, file, desktop, temp, searchPath: [...paths].join(delimiter) };
}

async function initialize(temp, client, options) {
  // Bamboo advertises resume only with a private session directory.
  // Probe that exact mode outside both the checkout and any real thread.
  const cwd = mkdtempSync(join(temp, 'dubhive-probe-'));
  let slot;
  try {
    if (client.id === 'bamboo' && client.accountRoot) {
      slot = mkdtempSync(join(temp,'dubhive-bamboo-'));
      client = {...client,args:[...client.args,'--session-dir',slot]};
    }
    return await probeAcp(client, cwd, options);
  } finally {
    if (slot) rmSync(slot,{recursive:true,force:true});
    rmSync(cwd, { recursive:true, force:true });
  }
}

export function discoverHarnesses(workspace, options = {}) {
  return discover(locations(workspace, options), options);
}

export async function scanLocations(workspace, options = {}) {
  const paths = locations(workspace, options);
  return { searchPath: paths.searchPath, rows: await discover(paths, options) };
}

async function discover({ find, file, desktop, temp, searchPath }, options) {
  const skip = new Set(options.skipIds ?? []);
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) ? Math.min(10000, Math.max(100, options.timeoutMs)) : 5000;
  const candidates = options.externalOnly ? [] : providers.filter(item => !skip.has(item.id));
  return Promise.all(candidates.concat(options.plugins ?? []).map(async plugin => {
    const { id, name, commands, args = [], raw, pluginVersion } = plugin;
    const descriptor = { id, name, ...(pluginVersion && { pluginVersion }) };
    const inactive = status => ({ ...descriptor, status, supportsMcp: false });
    const record = options.installations?.[id];
    if (record) {
      try {
        const {login,bin,...managed} = await installedOfficial(id,record,options.setupSignal ?? AbortSignal.timeout(30000));
        if (await needsLogin(id,managed.accountRoot)) return inactive('login_required');
        if (bin) managed.searchPath = [bin,searchPath].join(delimiter);
        const client = {id,...managed};
        const row = await probe(client,true);
        if (id==='qoder' && row.status==='ready' && !await qoderAccess(client,searchPath,options.setupSignal))
          return inactive('no_models');
        return row;
      } catch (error) {
        options.onManagedFailure?.(error.code ?? 'conflict');
        return inactive('unavailable');
      }
    }
    const command = pluginVersion ? plugin.command && file(plugin.command) : find(commands);
    if (pluginVersion && !command) return inactive('unavailable');
    if (!command) return inactive(raw && (find([raw]) || desktop(plugin)) ? 'missing_adapter' : 'missing');
    return probe(pluginVersion ? plugin : { command, args:[...args], id, ...plugin.launcher?.(find) });

    async function probe(client,managed = false) {
      if (!temp) return inactive('unavailable');
      try {
        const { capabilities, ...agent } = await initialize(temp, client, {
          timeoutMs:managed ? 20000 : timeoutMs, searchPath:client.searchPath ?? searchPath,
          verifySession:options.verifyId === id || managed,
        });
        if (!/^[\p{L}\p{N}_. -]{1,100}$/u.test(agent.name)) agent.name = name;
        if (!/^v?\d+(?:\.\d+){0,5}(?:[-+][\w.-]+){0,2}$/.test(agent.version)) agent.version = '';
        return {
          ...client, name, status: 'ready', capabilities, supportsMcp: supportsSessionMcp(isolationFor(client), agent.name),
          ...(agent.version && { version: agent.version }), agent, searchPath:client.searchPath ?? searchPath,
        };
      } catch (error) {
        return inactive(error?.code === 'ACP_AUTH' ? 'login_required' : 'unavailable');
      }
    }
  }));
}
