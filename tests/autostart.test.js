import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutostart } from '../apps/cli/autostart.js';

const cleanup = [];
afterEach(() => {
  for (const root of cleanup.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(platform, entry = null, shell) {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-agent-')));
  cleanup.push(userHome);
  const home = join(userHome, '设备 & "a" 10% $HOME');
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, 'client.sqlite'), 'private-test-token');
  const executable = join(userHome, 'downloaded CLI');
  writeFileSync(executable, 'private executable', { mode: 0o700 });
  const binary = join(home, 'autostart', 'dubhive');
  const configHome = join(userHome, 'xdg');
  const calls = [];
  const state = { gui: true, loaded: false, running: false, online: true };
  async function run(command, args) {
    assert.equal(command, platform === 'darwin' ? '/bin/launchctl' : '/usr/bin/systemctl');
    calls.push(args);
    if (!state.online || state.fail === args[platform === 'darwin' ? 0 : 1]) return { code: 1, stdout: 'private-test-token' };
    if (platform === 'darwin') {
      const [op, domain] = args;
      if (domain.startsWith('gui/') && !state.gui) return { code: 125 };
      if (op === 'print') {
        if (state.domain !== domain.split('/').slice(0, 2).join('/')) return { code: 113 };
        return { code: 0, stdout: 'state = ' + (state.running ? 'running' : 'waiting') + '\n' };
      }
      if (op === 'bootstrap') {
        if (state.releasing) { state.releasing = false; return { code: 5 }; }
        assert(!state.domain);
        state.domain = domain;
        state.running = true;
      } else if (op === 'kickstart') state.running = true;
      else if (op === 'bootout') {
        assert(domain.startsWith(state.domain + '/io.dubhive.client.'));
        state.domain = null;
        state.running = false;
      } else assert.equal(op, 'enable');
    } else {
      assert.equal(args[0], '--user');
      const op = args[1];
      if (op === 'show') return { code: 0, stdout: [
        'LoadState=' + (state.loaded ? 'loaded' : 'not-found'),
        'UnitFileState=' + (state.loaded ? 'enabled' : 'disabled'),
        'ActiveState=' + (state.running ? 'active' : 'inactive'),
        'SubState=' + (state.running ? 'running' : 'dead'),
      ].join('\n') };
      if (op === 'enable' || op === 'disable') {
        assert(args.includes('--now'));
        state.running = state.loaded = op === 'enable';
      } else assert(['restart', 'daemon-reload'].includes(op));
    }
    return { code: 0 };
  }
  const api = createAutostart({ platform, userHome, configHome, executable, entry, run, shell });
  const unit = label => platform === 'darwin' ? join(userHome, 'Library', 'LaunchAgents', label + '.plist') :
    join(configHome, 'systemd', 'user', label + '.service');
  return { ...api, userHome, home, state, executable, binary, unit, calls, run };
}

for (const platform of ['darwin', 'linux']) {
  test(platform + ' installs a private, durable per-profile service without persisting pairing data', async () => {
    const { userHome, home, state, binary, unit, executable, calls, installService, serviceStatus, uninstallService } = fixture(platform);
    const before = await serviceStatus(home);
    assert.equal(before.installed, false);
    assert(!existsSync(unit(before.label)));
    const result = await installService(home);
    assert(result.running && result.installed && result.available);
    assert.equal(result.label, before.label);
    assert.match(result.label, /^io\.dubhive\.client\.[0-9a-f]{20}$/);
    assert.notEqual((await serviceStatus(join(userHome, 'another'))).label, result.label);
    assert.equal(readFileSync(binary, 'utf8'), 'private executable');
    assert.equal(statSync(binary).mode & 0o777, 0o700);
    const file = unit(result.label);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const text = readFileSync(file, 'utf8');
    assert(!text.includes(executable) && !text.includes('private-test-token'));
    assert(text.includes('DUBHIVE_CLIENT_HOME') && text.includes('/opt/homebrew/bin') && text.includes('.bun/bin'));
    if (platform === 'darwin') {
      assert(state.domain.startsWith('gui/'));
      assert(text.includes('&amp;') && text.includes('&quot;'));
      assert(!text.includes('StandardOutPath'));
      assert.match(text, /<key>KeepAlive<\/key>\s*<true\/>/);
      assert.match(text, /<key>ThrottleInterval<\/key>\s*<integer>15<\/integer>/);
      if (process.platform === 'darwin') {
        const data = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]));
        assert.deepEqual(data.ProgramArguments, [binary, 'daemon', 'start']);
        assert.equal(data.EnvironmentVariables.DUBHIVE_CLIENT_HOME, home);
        assert.equal(data.StandardErrorPath, join(home, 'autostart', 'service.log'));
      }
    } else {
      assert(text.includes('Restart=always') && text.includes('RestartSec=15') && text.includes('WantedBy=default.target'));
      assert(text.includes('10%%') && text.includes('\\"a\\"') && text.includes('UMask=0077'));
      assert.match(text, /ExecStart=":\/[^\n]*\$HOME[^\n]*dubhive" "daemon" "start"/);
    }
    const inode = statSync(binary).ino;
    await installService(home);
    assert.equal(statSync(binary).ino, inode);
    writeFileSync(executable, 'updated executable');
    await installService(home);
    assert.notEqual(statSync(binary).ino, inode);
    assert.equal(readFileSync(binary, 'utf8'), 'updated executable');
    assert(!calls.some(args => args.includes('bootout') || args.includes('-k') || args.includes('restart')));
    state.running = false;
    assert.equal((await serviceStatus(home)).running, false);
    assert((await installService(home)).running);
    rmSync(executable);
    assert((await serviceStatus(home)).running);
    const removed = await uninstallService(home);
    assert(!removed.installed && !removed.running && !existsSync(file) && !existsSync(binary));
    assert.equal(readFileSync(join(home, 'client.sqlite'), 'utf8'), 'private-test-token');
    await uninstallService(home);
  });
}

test('a Mac without GUI login targets the user domain and a failed bootout preserves the installation', async () => {
  const { state, home, unit, binary, installService, uninstallService, serviceStatus } = fixture('darwin');
  state.gui = false;
  const { label } = await installService(home);
  assert(state.domain.startsWith('user/'));
  state.gui = true;
  assert((await serviceStatus(home)).running);
  state.fail = 'bootout';
  await assert.rejects(uninstallService(home), error => !!error.notice && !error.message.includes('private-test-token'));
  assert(existsSync(unit(label)) && existsSync(binary));
  delete state.fail;
  await uninstallService(home);
});

test('no service manager, unsafe paths, foreign files and a redirected binary directory fail closed', async () => {
  const { state, userHome, home, unit, binary, installService, uninstallService, serviceStatus } = fixture('linux');
  state.online = false;
  assert(!(await serviceStatus(home)).available);
  await assert.rejects(installService(home));
  assert(!existsSync(binary));
  state.online = true;
  await assert.rejects(installService('relative'));
  await assert.rejects(installService(home + '\nOther=bad'));
  symlinkSync(userHome, join(home, 'autostart'));
  await assert.rejects(installService(home));
  assert(!existsSync(join(userHome, 'dubhive')));
  rmSync(join(home, 'autostart'));
  const file = unit((await installService(home)).label);
  writeFileSync(file, 'someone else');
  await assert.rejects(installService(home));
  await assert.rejects(uninstallService(home));
  assert.equal(readFileSync(file, 'utf8'), 'someone else');
});

test('Bun source uses the fixed CLI entrypoint and does not copy the Bun runtime or current arguments', async () => {
  const entry = '/trusted/dubhive/apps/cli/index.js';
  const { home, unit, binary, executable, installService } = fixture('linux', entry);
  const { label } = await installService(home);
  const text = readFileSync(unit(label), 'utf8');
  assert(text.includes(entry) && text.includes(executable));
  assert(!existsSync(binary));
});

test('source LaunchAgents keep only stderr in a private log and preserve it on reinstall', async () => {
  const { home, unit, installService } = fixture('darwin', '/trusted/apps/cli/index.js');
  const { label } = await installService(home);
  const dir = join(home, 'autostart'), log = join(dir, 'service.log');
  const text = readFileSync(unit(label), 'utf8');
  assert(text.includes('StandardErrorPath') && !text.includes('StandardOutPath'));
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(log).mode & 0o777, 0o600);
  writeFileSync(log, 'diagnostic');
  await installService(home);
  assert.equal(readFileSync(log, 'utf8'), 'diagnostic');
  rmSync(log);
  symlinkSync(join(home, 'client.sqlite'), log);
  await assert.rejects(installService(home));
});

test('a compiled CLI launches from its private copy after the download is removed', () => {
  const { home, userHome, binary, unit } = fixture('linux');
  const main = join(userHome, 'fixture.js'), download = join(userHome, 'temporary-download');
  writeFileSync(main, [
    'import { createAutostart } from ' + JSON.stringify(join(import.meta.dir, '../apps/cli/autostart.js')) + ';',
    'if (process.argv[2] === "daemon") console.log(process.argv.slice(2).join(" "));',
    'else {',
    '  const userHome = ' + JSON.stringify(userHome) + ';',
    '  const api = createAutostart({ platform: "linux", userHome, configHome: userHome + "/xdg",',
    '    run: async () => ({ code: 0, stdout: "LoadState=not-found" }) });',
    '  console.log((await api.installService(' + JSON.stringify(home) + ')).label);',
    '}',
  ].join('\n'));
  execFileSync(process.execPath, ['build', main, '--compile', '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig', '--outfile', download], { stdio: 'pipe' });
  const label = execFileSync(download, ['setup', '--code', 'private-test-token'], { encoding: 'utf8' }).trim();
  rmSync(download);
  const text = readFileSync(unit(label), 'utf8');
  assert(!text.includes('private-test-token') && !text.includes(download) && !text.includes(main));
  assert.equal(execFileSync(binary, ['daemon', 'start'], { encoding: 'utf8' }).trim(), 'daemon start');
}, 20000);

test('login shell is opt-in and never interpolates the client home or task arguments', async () => {
  for (const shell of ['/bin/zsh', '/opt/homebrew/bin/fish']) {
    const { installService, home, unit, binary } = fixture('darwin', null, () => shell);
    const { label } = await installService(home, { loginShell: true });
    const file = unit(label);
    const text = readFileSync(file, 'utf8');
    assert(text.includes(shell) && !text.includes('private-test-token'));
    if (process.platform === 'darwin') {
      const { ProgramArguments } = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]));
      const command = shell.endsWith('fish') ? ['exec $argv'] : ['exec "$@"', 'dubhive'];
      assert.deepEqual(ProgramArguments, [shell, '-l', '-c', ...command, binary, 'daemon', 'start']);
    }
  }
  const f = fixture('linux', null, () => '/bin/unknown');
  await assert.rejects(f.installService(f.home, { loginShell: true }), /Shell/);
});

test('updating an active login environment waits for bootout or reloads the running service', async () => {
  for (const platform of ['darwin', 'linux']) {
    const f = fixture(platform, null, () => '/bin/zsh');
    await f.installService(f.home);
    f.state.releasing = true;
    assert((await f.installService(f.home, { loginShell: true })).running);
    if (platform === 'darwin') assert.equal(f.calls.filter(args => args.includes('bootstrap')).length, 3);
    else assert(f.calls.some(args => args.includes('restart')));
  }
});
