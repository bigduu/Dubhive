import { accessSync, constants, existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { probeAcp } from '../../packages/acp/index.js';

// Only these fixed ACP entrypoints may run. The original Codex, Claude and
// ZCode CLIs use other protocols and are presence hints only.
const harnesses = [
  { id: 'bamboo', name: 'Bamboo', commands: ['bamboo'], args: ['acp', '--isolated'] },
  { id: 'codex', name: 'Codex', commands: ['codex-acp'], raw: 'codex' },
  { id: 'claude', name: 'Claude Code', commands: ['claude-agent-acp', 'claude-code-acp'], raw: 'claude' },
  { id: 'qoder', name: 'Qoder', commands: ['qodercli', 'qoder'], args: ['--acp'] },
  { id: 'zcode', name: 'ZCode', commands: ['zcode-acp'], raw: 'zcode' },
  { id: 'kimi', name: 'Kimi Code', commands: ['kimi'], args: ['acp'] },
];

// Keep explicit and legacy single-harness profiles narrow. Recognize the
// user-selected launcher (including npm's .bin link) before resolving it.
export function identifyLauncher(harness) {
  const name = basename(harness.executable?.path ?? harness.command).replace(/\.(exe|cmd)$/i, '');
  const match = harnesses.find(item => item.commands.includes(name));
  if (match && (!match.args || match.args[0] === harness.args?.[0])) return match.id;
  if (harness.name === 'Bamboo ACP' && harness.args?.[0] === 'acp') return 'bamboo';
  return 'custom';
}

const windows = process.platform === 'win32';
const systemDirs = windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/home/linuxbrew/.linuxbrew/bin'];
const homeDirs = [
  '.local/bin', '.bun/bin', '.cargo/bin', '.npm-global/bin', '.volta/bin', '.local/share/pnpm',
  '.bamboo/bin', '.codex/bin', '.claude/local', '.qoder/bin', '.qodercli/bin', '.zcode/bin',
  '.kimi-code/bin', '.kimi/bin', '.kimi/cli/bin',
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

function locations(workspace, options) {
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
  function desktop(id) {
    if (process.platform === 'darwin') {
      const roots = options.systemDirs ? [] : ['/Applications'];
      if (home) roots.push(join(home, 'Applications'));
      const bundles = id === 'zcode' ? ['ZCode.app/Contents/Resources/glm/zcode.cjs'] :
        id === 'codex' ? ['Codex.app/Contents/Resources/codex', 'ChatGPT.app/Contents/Resources/codex',
          'ChatGPT.app/Contents/Resources/codex-cli/bin/codex'] : [];
      return roots.some(root => bundles.some(bundle => file(join(root, bundle), false)));
    }
    if (id !== 'zcode') return false;
    if (windows && home) return file(join(home, 'AppData/Local/Programs/ZCode/resources/glm/zcode.cjs'), false);
    return !options.systemDirs && file('/opt/ZCode/zcode');
  }
  const temp = [real(tmpdir()), home].find(dir => dir && !unsafe(dir));
  return { find, desktop, temp, searchPath: [...paths].join(delimiter) };
}

async function initialize(temp, client, options) {
  // Never initialize in a working repository or create a session. A
  // successful initialize alone cannot guarantee later account access.
  const cwd = mkdtempSync(join(temp, 'dubhive-probe-'));
  try { return await probeAcp(client, cwd, options); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
}

export function discoverHarnesses(workspace, options = {}) {
  return discover(locations(workspace, options), options);
}

export async function scanLocations(workspace, options = {}) {
  const paths = locations(workspace, options);
  return { searchPath: paths.searchPath, rows: await discover(paths, options) };
}

async function discover({ find, desktop, temp, searchPath }, options) {
  const skip = new Set(options.skipIds ?? []);
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) ? Math.min(10000, Math.max(100, options.timeoutMs)) : 5000;
  return Promise.all(harnesses.filter(item => !skip.has(item.id)).map(async ({ id, name, commands, args = [], raw }) => {
    const inactive = status => ({ id, name, status, supportsMcp: false });
    const command = find(commands);
    if (!command) return inactive(raw && (find([raw]) || desktop(id)) ? 'missing_adapter' : 'missing');
    if (!temp) return inactive('unavailable');
    try {
      const cli = id === 'claude' && find(['claude']);
      const adapter = cli ? { claudeExecutable: cli } : {};
      const agent = await initialize(temp, { command, args, id, ...adapter }, { timeoutMs, searchPath, verifySession: options.verifyId === id });
      if (!/^[\p{L}\p{N}_. -]{1,100}$/u.test(agent.name)) agent.name = name;
      if (!/^v?\d+(?:\.\d+){0,5}(?:[-+][\w.-]+){0,2}$/.test(agent.version)) agent.version = '';
      return {
        id, name, status: 'ready', supportsMcp: id !== 'bamboo' && agent.name.toLowerCase() !== 'bamboo',
        ...(agent.version && { version: agent.version }), command, args: [...args], agent, searchPath, ...adapter,
      };
    } catch (error) {
      return inactive(error?.code === 'ACP_AUTH' ? 'login_required' : 'unavailable');
    }
  }));
}
