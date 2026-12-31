import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync, constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const compiled = import.meta.path.startsWith('/$bunfs/') || Bun.main.startsWith('/$bunfs/');
const unsafe = '自启动文件或目录不属于本机客户端，未修改。';
const invalid = '请使用不含控制字符的绝对路径设置客户端目录。';
const unsupported = '自启动目前支持 macOS 和使用 systemd 的 Linux。';

class ServiceError extends Error {
  constructor(notice) {
    super(notice);
    this.notice = notice;
  }
}

function check(ok, notice = unsafe) {
  if (!ok) throw new ServiceError(notice);
}

function path(value) {
  check(typeof value === 'string' && isAbsolute(value) && value.isWellFormed() && !/\p{Cc}/u.test(value), invalid);
  return value;
}

async function runManager(command, args) {
  const env = { LC_ALL: 'C', PATH: '/usr/bin:/bin', HOME: homedir() };
  for (const name of ['XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  try {
    const { stdout } = await execute(command, args, { env, timeout: 30000, maxBuffer: 256 * 1024 });
    return { code: 0, stdout };
  } catch (error) {
    // Manager diagnostics can contain private environment data.
    return { code: error.code ?? 1, stdout: '' };
  }
}

function launchAgent({ label, args, env, log }, domain) {
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
  const string = value => '<string>' + escape(value) + '</string>';
  return [
    '<plist version="1.0"><dict>',
    '<key>Label</key>' + string(label),
    '<key>ProgramArguments</key><array>' + args.map(string).join('') + '</array>',
    '<key>StandardErrorPath</key>' + string(log),
    '<key>EnvironmentVariables</key><dict>',
    ...Object.entries(env).map(([key, value]) => '<key>' + key + '</key>' + string(value)),
    '</dict>',
    '<key>LimitLoadToSessionType</key>' + string(domain.startsWith('gui/') ? 'Aqua' : 'Background'),
    '<key>RunAtLoad</key><true/>', '<key>KeepAlive</key><true/>',
    '<key>ThrottleInterval</key><integer>15</integer>',
    '<key>ExitTimeOut</key><integer>20</integer>',
    '<key>Umask</key><integer>63</integer>',
    '</dict></plist>', '',
  ].join('\n');
}

function systemdUnit({ args, env }) {
  // Escape specifiers in both fields. The ':' prefix disables environment
  // substitution in ExecStart, keeping literal dollar signs in paths intact.
  const quote = value => '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%') + '"';
  const [program, ...argv] = args;
  return [
    '[Unit]', 'Description=Dubhive Client', 'StartLimitIntervalSec=0', '',
    '[Service]', 'Type=exec', 'UMask=0077',
    ...Object.entries(env).map(([key, value]) => 'Environment=' + quote(key + '=' + value)),
    'ExecStart=' + [':' + program, ...argv].map(quote).join(' '),
    'Restart=always', 'RestartSec=15', 'KillMode=mixed', 'TimeoutStopSec=20',
    'StandardOutput=null', 'StandardError=journal', '',
    '[Install]', 'WantedBy=default.target', '',
  ].join('\n');
}

function info(file) {
  return lstatSync(file, { throwIfNoEntry: false });
}

function atomic(file, mode, write) {
  const temp = join(dirname(file), '.dubhive-' + randomUUID());
  try {
    write(temp);
    chmodSync(temp, mode);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function stageBinary(source, binary, managed) {
  const old = info(binary);
  if (old) {
    check(old.isFile() && old.uid === process.getuid());
    const current = statSync(source);
    if ((old.dev === current.dev && old.ino === current.ino) ||
        (old.size === current.size && await digest(binary) === await digest(source))) return;
    check(managed);
  }
  atomic(binary, 0o700, temp => copyFileSync(source, temp, constants.COPYFILE_EXCL));
}

// Explicit local opt-in for providers configured in a login shell. No
// variable values, paths or task content are interpolated into shell code.
function loginArgs(shell, args) {
  const name = basename(path(shell));
  if (name === 'fish') return [shell, '-l', '-c', 'exec $argv', ...args];
  check(['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(name), '登录 Shell 不受支持，可用 --foreground 启动。');
  return [shell, '-l', '-c', 'exec "$@"', 'dubhive', ...args];
}

// Inject the manager for tests. Production never accepts service commands,
// arguments, identifiers, or environment variables from a registration.
export function createAutostart({
  platform = process.platform, userHome = homedir(), shell = () => userInfo().shell, executable = process.execPath,
  configHome = isAbsolute(process.env.XDG_CONFIG_HOME ?? '') ? process.env.XDG_CONFIG_HOME : join(userHome, '.config'),
  entry = compiled ? null : join(import.meta.dir, 'index.js'), run = runManager,
} = {}) {
  const mac = platform === 'darwin';
  const manager = mac ? 'launchd' : platform === 'linux' ? 'systemd' : 'unsupported';
  const unavailable = mac ? '无法访问用户启动服务，请登录当前 macOS 用户后重试。'
    : '无法连接 systemd 用户服务，请检查本机用户会话。';
  const call = (...args) => mac ? run('/bin/launchctl', args) : run('/usr/bin/systemctl', ['--user', ...args]);
  async function requireSuccess(...args) {
    const result = await call(...args);
    check(result.code === 0, '用户服务操作失败，请检查 ' + manager + ' 状态和当前用户权限。');
  }

  async function inspect(label) {
    if (mac) {
      // SSH may have a user domain without a GUI login. An already loaded
      // agent stays in its own domain even if a GUI session appeared later.
      const states = await Promise.all(['gui', 'user'].map(async kind => {
        const domain = kind + '/' + process.getuid();
        const { code, stdout } = await call('print', domain + '/' + label);
        return { domain, available: code === 0 || code === 113, loaded: code === 0,
          running: code === 0 && /^\s*state = running\s*$/m.test(stdout) };
      }));
      return states.find(s => s.loaded) ?? states.find(s => s.available) ?? states[0];
    }
    const { code, stdout } = await call('show', '--property=LoadState,ActiveState,SubState,UnitFileState', label + '.service');
    return { available: code === 0, loaded: /^LoadState=loaded$/m.test(stdout),
      enabled: /^UnitFileState=enabled$/m.test(stdout),
      running: code === 0 && /^ActiveState=active$/m.test(stdout) && /^SubState=running$/m.test(stdout) };
  }

  async function service(home, action, { loginShell = false } = {}) {
    path(home);
    const root = info(home) ? path(realpathSync(home)) : resolve(home);
    const label = 'io.dubhive.client.' + createHash('sha256').update(root).digest('hex').slice(0, 20);
    const result = (installed, state) => ({ installed, running: state.running, available: state.available, manager, label });
    if (manager === 'unsupported') {
      check(action === 'status', unsupported);
      return result(false, { running: false, available: false });
    }
    const unit = mac ? join(path(userHome), 'Library', 'LaunchAgents', label + '.plist')
      : join(path(configHome), 'systemd', 'user', label + '.service');
    const marker = (mac ? '<!-- ' : '# ') + 'Dubhive ' + label + ' ';
    const previous = info(unit);
    if (previous) check(previous.isFile() && previous.uid === process.getuid() && previous.size < 65536);
    const old = previous && readFileSync(unit, 'utf8');
    if (previous) check(old.startsWith(marker));
    const managed = old?.startsWith(marker + 'standalone');
    const state = await inspect(label);
    if (action === 'status' || (action === 'remove' && !old)) return result(!!old, state);
    check(state.available, unavailable);
    const target = mac ? state.domain + '/' + label : label + '.service';
    const dir = join(root, 'autostart'), binary = join(dir, 'dubhive');
    const runtime = info(dir);
    if (runtime) check(runtime.isDirectory() && runtime.uid === process.getuid() && !(runtime.mode & 0o077));
    if (action === 'remove') {
      if (mac) {
        if (state.loaded) await requireSuccess('bootout', target);
      } else await requireSuccess('disable', '--now', target);
      rmSync(unit);
      if (managed) rmSync(binary, { force: true });
      if (!mac) await requireSuccess('daemon-reload');
      return result(false, await inspect(label));
    }

    check(old || !state.loaded);
    check(info(root)?.isDirectory() && root !== '/', '请先完成设备登记。');
    const env = {
      DUBHIVE_CLIENT_HOME: root,
      PATH: ['.local/bin', '.bun/bin', '.cargo/bin', '.bamboo/bin'].map(p => join(path(userHome), p)).join(':') +
        ':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    };
    const args = entry ? [path(executable), '--no-env-file', path(entry)] : [binary];
    const log = join(dir, 'service.log');
    const daemon = [...args, 'daemon', 'start'];
    const config = { label, env, log, args: loginShell ? loginArgs(shell(), daemon) : daemon };
    const text = marker + (entry ? 'source' : 'standalone') + (mac ? ' -->\n' : '\n') +
      (mac ? launchAgent(config, state.domain) : systemdUnit(config));
    if (!runtime && (mac || !entry)) mkdirSync(dir, { mode: 0o700 });
    if (mac) {
      const existing = info(log);
      if (existing) {
        check(existing.isFile() && existing.nlink === 1 && existing.uid === process.getuid());
        chmodSync(log, 0o600);
      } else writeFileSync(log, '', { flag: 'wx', mode: 0o600 });
    }
    if (!entry) await stageBinary(executable, binary, managed);
    if (text !== old) {
      mkdirSync(dirname(unit), { recursive: true, mode: 0o700 });
      atomic(unit, 0o600, temp => writeFileSync(temp, text, { flag: 'wx', mode: 0o600 }));
    }
    if (mac) {
      if (state.loaded && text !== old) await requireSuccess('bootout', target);
      await requireSuccess('enable', target);
      if (state.loaded && text !== old) {
        // bootout can return before launchd releases the previous service.
        // Give a replaced definition a bounded window to become loadable.
        for (const wait of [0, 250, 750, 1500]) {
          if (wait) await delay(wait);
          if ((await call('bootstrap', state.domain, unit)).code === 0) break;
          check(wait !== 1500, '无法重新载入用户服务，请重新运行 service install。');
        }
      } else if (!state.loaded) await requireSuccess('bootstrap', state.domain, unit);
      if (!state.running || text !== old) await requireSuccess('kickstart', target);
    } else {
      await requireSuccess('daemon-reload');
      if (!state.enabled || !state.running) await requireSuccess('enable', '--now', target);
      if (state.running && old && text !== old) await requireSuccess('restart', target);
    }
    return result(true, await inspect(label));
  }

  const operation = action => async (home, options) => {
    try { return await service(home, action, options); }
    catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError('无法管理自启动服务，请核对本机目录和当前用户权限。');
    }
  };
  return { installService: operation('install'), uninstallService: operation('remove'), serviceStatus: operation('status') };
}

export const { installService, uninstallService, serviceStatus } = createAutostart();
