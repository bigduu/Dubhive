import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { WORKSPACE_ID } from '../../packages/resource-wire.js';
import { lockWorkspace, openJournal } from './journal.js';
import { discoverHarnesses } from './discovery.js';
import { check, enableDiscovery, label, scan } from './local.js';
import { daemon, moveDevice, setup } from './service.js';
import { loginOfficial } from './official-agents.js';
import { allowsAgentSetup, preinstallBamboo } from './agent-setup.js';
import { installService, serviceStatus, uninstallService } from './autostart.js';
import { readSkill, skills, skillsUsage } from './skills.js';
import { grantRepository, nativeProjects } from './native-projects.js';
import { repositories } from './repositories.js';

const usage = [
  'dubhive [--profile NAME] <命令>  每个配置独立登记运行时，使用各自的工作目录、会话和自启服务。',
  '示例 dubhive --profile qa status。名称为 1–48 个小写字母、数字、下划线或连字符，首字符为字母或数字。',
  'dubhive connect --server URL (--code CODE | --code-stdin) [--pin SHA256] [--foreground | --login-shell]',
  '  可选 --name 设备名 --workspace /absolute/path [--skill ./SKILL.md | --config /absolute/client.json] --bamboo /absolute/bamboo',
  '  默认创建独立工作目录并安装用户登录时自动启动的后台服务。--foreground 仅在当前终端运行。',
  '  connect 和 setup 可加 --no-agent-setup 禁止从页面检测和安装受支持的智能体程序。',
  '  connect 在自动发现的 Workspace 设备上预装官方 Bamboo，已有可用版本会保留。',
  'dubhive harnesses --login <id> [--profile 名称]   在专用账号目录登录，Bamboo 可加 --base-url URL --model ID。',
  'dubhive harnesses --no-agent-setup | --agent-setup  停止 Client 后关闭或开启页面接入。',
  'dubhive service install [--server HTTPS_URL --pin SHA256] [--login-shell]',
  'dubhive service status',
  'dubhive service uninstall',
  'dubhive harnesses --verify ID  为指定执行端试建一次隔离会话，不发送提示词，空闲时更新状态。',
  'dubhive harnesses --enable   为已停止的单一 Bamboo 设备启用本机所有受支持的执行端。',
  'dubhive setup --server URL (--code CODE | --code-stdin) --workspace /absolute/path [--name Mac] [--bamboo /usr/local/bin/bamboo] [--skill ./SKILL.md | --config /absolute/path.json]',
  skillsUsage,
  'dubhive status',
  'dubhive harnesses [--refresh]  查看本机执行端，--refresh 通知已登记的后台 Client 在空闲时重新发现。',
  'dubhive daemon start',
  '使用 --code-stdin 从标准输入读取单行配对码。',
  '使用 DUBHIVE_CLIENT_HOME 设置本机数据目录。默认 ~/.dubhive/client，每个目录登记一个运行时。',
  'dubhive native-projects add --project UUID --plugin ID --native ID --name LABEL',
  'dubhive native-projects add --project UUID --plugin ID --repo /absolute/git/root --name LABEL',
  '  为 DubHive 项目登记插件原生项目。仅公开 LABEL 和授权编号，原生项目 ID 留在本机。',
  'dubhive native-projects list  查看本机原生项目授权。',
  'dubhive native-projects remove --key UUID  撤销授权。',
  'dubhive repositories  列出本机按项目授权的 Git 仓库。',
  'dubhive repositories sync --config /absolute/client.json  用 repositories 数组替换全部项目仓库授权，空数组撤销全部。',
  '工作空间运行时只接收已授权项目的任务，每条会话使用独立目录。单仓 git 配置仅限原项目。',
  'daemon start 在前台运行。派工将使用本机执行端、账号和工具权限，请只绑定信任的项目和工作区。',
].join('\n');

async function pairingCode() {
  if (process.stdin.isTTY) console.log('请输入一次性配对码后回车。');
  const lines = createInterface({ input: process.stdin, terminal: false });
  try {
    for await (const line of lines) return line.trim();
  } finally {
    lines.close();
  }
}

function showHarnesses(entries) {
  const names = { ready: '就绪', missing: '未发现', unavailable: '不可用', missing_adapter: '缺少 ACP 适配器', login_required: '需登录', no_models: '账号无可用模型' };
  for (const row of entries) {
    const caps = row.capabilities;
    const features = [caps?.model && '模型选择', caps?.resume && '原生续接', row.supportsMcp && 'MCP',
      { optional:'原生项目可选', required:'需要原生项目' }[caps?.nativeProject]];
    console.log(' ', row.name, '(' + row.id + (row.pluginVersion ? '@' + row.pluginVersion : '') + ')', names[row.status], row.version ?? '', features.filter(Boolean).join(' · '));
  }
}

function status(journal, profile) {
  const { seen, last, receipt } = journal.status();
  console.log('设备', profile.name, profile.deviceId);
  if (profile.projectId === WORKSPACE_ID) console.log('工作空间', profile.server);
  else console.log('登记项目', profile.projectName, profile.projectId, profile.server);
  console.log('执行端', profile.harness.name, label(profile.agent.version) ? profile.agent.version : '');
  console.log('页面接入智能体', allowsAgentSetup(profile) ? '已开启' : '已关闭');
  if (profile.harnesses) showHarnesses(profile.harnesses);
  else if (profile.harness.capabilities) showHarnesses([{ ...profile.harness, status:'ready', supportsMcp:profile.supportsMcp }]);
  const supportsMcp = profile.harnesses?.some(row => row.supportsMcp) ?? profile.supportsMcp;
  console.log('Skill', profile.skills.length, '  MCP', supportsMcp ? profile.mcp.length : '未启用按会话附加');
  if (profile.machine) console.log('机器', profile.machine);
  if (profile.git) console.log('Git', profile.git.repository, profile.git.base, profile.git.transport === 'ssh' ? 'SSH' : '本机', profile.git.check?.name ?? '');
  console.log('最近心跳', seen ?? '尚无');
  if (last?.bindingId) console.log('最近共享授权', last.bindingId);
  if (last) console.log('最近派工', last.id, receipt?.status ?? (last.sessionId ? '会话已绑定' : '已登记'),
    receipt && !last.acknowledged ? '回执待确认' : '', receipt?.notice ?? '');
}

function parse(args, keys, flags = []) {
  const options = Object.fromEntries(keys.map(key => [key, { type: 'string' }]));
  for (const key of flags) options[key] = { type: 'boolean' };
  if (options.skill) options.skill.multiple = true;
  try {
    // A base64url pairing code may begin with a hyphen.
    const code = args.indexOf('--code');
    if (code >= 0 && /^-[\w-]{23}$/.test(args[code + 1])) args.splice(code, 2, '--code=' + args[code + 1]);
    return parseArgs({ args, options }).values;
  } catch { check(false, usage); }
}

async function register(journal, args, connect) {
  const keys = ['server', 'code', 'name', 'workspace', 'bamboo', 'config', 'skill', 'pin'];
  const parsed = parse(args, keys, ['code-stdin', 'no-agent-setup', ...(connect ? ['foreground', 'login-shell'] : [])]);
  check(parsed.skill === undefined || (parsed.config === undefined && parsed.skill.length === 1),
    '首次登记只能指定一个 --skill，多个 Skill 请先使用 skills import 生成 --config。');
  check(!(parsed.foreground && parsed['login-shell']), '--foreground 已使用当前终端环境。');
  if (journal.profile()) {
    const message = '本机已注册。用 dubhive service install 启用自启，或在配对命令末尾添加 --profile qa 登记新设备。';
    check(!connect && parsed.skill === undefined, message);
    console.log(message);
    return false;
  }
  if (parsed.skill) parsed.localSkills = [readSkill(parsed.skill[0])];
  if (parsed['code-stdin']) {
    check(parsed.code === undefined, '请只选择一种配对码输入方式。');
    parsed.code = await pairingCode();
  }
  if (connect && parsed.workspace === undefined) {
    parsed.workspace = join(journal.home, 'workspace');
    mkdirSync(parsed.workspace, { recursive: true, mode: 0o700 });
  }
  await setup(journal, parsed);
  if (connect) await preinstallBamboo(journal);
  return parsed.foreground;
}

async function foreground(journal, profile) {
  const lock = lockWorkspace(profile.workspace);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log('Client 正在前台运行，按 Ctrl+C 停止。');
  try { await daemon(journal, profile, controller.signal); }
  finally { lock.close(); }
}

function describe({ installed, running, manager, label }) {
  console.log('登录自启', installed ? '已安装' : '未安装', manager, label ?? '');
  console.log('后台服务', running ? '运行中' : '未运行');
}

async function install(home, loginShell) {
  const started = Date.now();
  try {
    const result = await installService(home, { loginShell });
    console.log('已安装登录自启', result.manager, result.label);
  } catch (error) {
    check(false, '已保留设备登记。' + (error.notice ?? '安装自启失败。') +
      ' 可重试 dubhive service install 或用 dubhive daemon start 前台接单。');
  }
  // A running process alone is not evidence that the server saw this device.
  const journal = openJournal(home, true);
  try {
    let first;
    while (Date.now() - started < 15000) {
      const stamp = Date.parse(journal.status().seen);
      if (stamp >= started) first ??= stamp;
      if (stamp > first) {
        console.log('设备已上线。关闭终端后仍可接单。');
        return;
      }
      await delay(250);
    }
    check(false, '已保留自启和登记，尚未确认连续心跳。请查看 dubhive status 和 dubhive service status。' +
      (process.platform === 'darwin' ? '局域网连接请检查 macOS 的本地网络权限和服务地址。' : ''));
  } finally { journal.close(); }
}

async function service(home, [action, ...args]) {
  if (action === 'status' && !args.length) return describe(await serviceStatus(home));
  if (action === 'uninstall' && !args.length) return describe(await uninstallService(home));
  check(action === 'install', usage);
  const options = parse(args, ['server', 'pin'], ['login-shell']);
  const move = options.server !== undefined || options.pin !== undefined;
  const journal = openJournal(home, !move);
  try {
    check(journal.profile(), '设备尚未注册，请先运行配对页中的 connect 命令。');
    if (move) await moveDevice(journal, options);
  } finally { journal.close(); }
  await install(home, options['login-shell']);
}

export function clientOptions(argv, base = process.env.DUBHIVE_CLIENT_HOME ?? join(homedir(), '.dubhive', 'client')) {
  check(isAbsolute(base), '请使用绝对路径设置 DUBHIVE_CLIENT_HOME。');
  const args = [...argv];
  const index = args.findIndex(arg => arg === '--profile' || arg.startsWith('--profile='));
  if (index < 0) return { home: base, args };
  const flag = args[index];
  const name = flag === '--profile' ? args[index + 1] : flag.slice('--profile='.length);
  args.splice(index, flag === '--profile' ? 2 : 1);
  check(name && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(name) &&
    !args.some(arg => arg === '--profile' || arg.startsWith('--profile=')),
    '请指定一个有效的 --profile 名称，例如 qa-1。');
  return { home: join(base, 'profiles', name), args };
}

async function main(argv) {
  const { home, args: [command, ...args] } = clientOptions(argv);
  if (!command || ['help', '--help', '-h'].includes(command)) return console.log(usage);
  process.umask(0o077);
  if (command === 'skills') return skills(home, args);
  if (command === 'native-projects') {
    const [action = 'list', ...rest] = args;
    check(['list', 'add', 'remove'].includes(action), usage);
    const keys = action === 'add' ? ['project', 'plugin', 'name'] : action === 'remove' ? ['key'] : [];
    const options = parse(rest, action === 'add' ? [...keys,'native','repo'] : keys);
    check(keys.every(key => options[key]) && (action !== 'add' || !!options.repo !== !!options.native), usage);
    const entries = options.repo ? await grantRepository(home,options) : nativeProjects(home, action, options);
    if (action !== 'list') console.log('已更新本机授权，Client 将在轮询时同步。');
    console.log('原生项目授权', entries.length);
    for (const row of entries) console.log(row.name, row.harnessId, row.projectId, '--key', row.key);
    return;
  }
  if (command === 'repositories') {
    const [action,...rest] = args;
    check(!args.length || action==='sync', usage);
    const {config} = parse(rest,['config']);
    check(!action || config, usage);
    const rows = await repositories(home,config);
    if (action) console.log('已更新本机仓库授权，Client 将在轮询时同步。');
    console.log('授权仓库', rows.length);
    for (const {projectId,git} of rows) console.log(projectId, git.repository, git.branch ?? git.base, git.check?.name ?? '');
    return;
  }
  if (command === 'harnesses') {
    if (args[0] === '--login') {
      const {login, 'base-url':url, model} = parse(args,['login','base-url','model']);
      check(!url || label(model), '自定义端点需要同时指定 --model 和模型 ID。');
      const journal = openJournal(home,true);
      try {
        const profile = journal.profile();
        check(profile && allowsAgentSetup(profile) && Object.hasOwn(profile.installations ?? {},login),
          '请指定本 Client 已安装的官方执行端，使用 dubhive status 查看登记情况。');
        await loginOfficial(home,profile,login,url,model).catch(() => check(false,'授权未完成，请检查登录状态、地址和程序完整性。'));
        console.log('请在插件页重新检测，确认模型可用后创建智能体。');
      } finally { journal.close(); }
      return;
    }
    if (args.length === 1 && ['--agent-setup', '--no-agent-setup'].includes(args[0])) {
      const journal = openJournal(home);
      try {
        const profile = journal.profile();
        const agentSetup = args[0] === '--agent-setup';
        check(profile && allowsAgentSetup({ ...profile, agentSetup:true }), '请先使用自动发现模式登记 Client。');
        journal.updateHarnesses(profile, { agentSetup });
        return console.log('页面接入智能体', agentSetup ? '已开启' : '已关闭');
      } finally { journal.close(); }
    }
    const { refresh, enable, verify } = parse(args, ['verify'], ['refresh', 'enable']);
    if (enable) {
      check(!refresh && verify === undefined, usage);
      const journal = openJournal(home);
      try {
        const profile = journal.profile();
        journal.updateHarnesses(profile, await enableDiscovery(profile));
        showHarnesses(profile.harnesses);
        return console.log('已启用自动发现。启动 Client 后将更新运行时。');
      } finally { journal.close(); }
    }
    if (!refresh && verify === undefined) return showHarnesses(await discoverHarnesses(process.cwd()));
    const journal = openJournal(home, true);
    try {
      const rows = journal.profile()?.harnesses;
      check(rows, '当前设备未启用自动发现。');
      const selected = rows.find(row => row.id === verify);
      check(verify === undefined || selected, '请用 dubhive status 查看可用的执行端 ID。');
      check(selected?.capabilities?.nativeProject !== 'required',
        '此插件必须在原生项目中打开会话。请使用 --refresh 重新发现，在已授权的项目中验证。');
      try { writeFileSync(join(home, 'rescan'), verify ?? '', { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        check(error.code !== 'EEXIST', '已有待处理的检测请求，请等待 Client 空闲后再次操作。');
        throw error;
      }
      return console.log('已请求重新发现，Client 空闲时更新。可用 dubhive status 查看结果。');
    } finally { journal.close(); }
  }
  if (command === 'service') return service(home, args);
  const start = command === 'daemon' && args.length === 1 && args[0] === 'start';
  const connect = command === 'connect';
  check(start || connect || command === 'setup' || (command === 'status' && !args.length), usage);
  const journal = openJournal(home, command === 'status');
  try {
    const attached = (connect || command === 'setup') && await register(journal, args, connect);
    const profile = journal.profile();
    check(profile, '本机尚未注册，请先运行配对页中的 connect 命令。');
    if (start && profile.harnesses) journal.updateHarnesses(profile, await scan(profile));
    status(journal, profile);
    if (command === 'setup') console.log('运行 dubhive service install 启用自启，或用 dubhive daemon start 前台接单。');
    if (start || attached) return await foreground(journal, profile);
  } finally { journal.close(); }
  // Release the exclusive writer before the managed daemon opens the journal.
  if (connect) await install(home, args.includes('--login-shell'));
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.notice ?? '无法完成操作，请检查本机数据目录、网络和配对设置。');
    process.exitCode = 1;
  }
}
