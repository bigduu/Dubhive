import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { lockWorkspace, openJournal } from './journal.js';
import { check, label } from './local.js';
import { daemon, setup } from './service.js';

const usage = [
  'dubhive setup --server URL (--code CODE | --code-stdin) --workspace /absolute/path [--name Mac] [--bamboo /usr/local/bin/bamboo] [--config /absolute/path.json]',
  'dubhive status',
  'dubhive daemon start',
  '使用 --code-stdin 从标准输入读取单行配对码。',
  '使用 DUBHIVE_CLIENT_HOME 设置本机数据目录。默认 ~/.dubhive/client，每个目录登记一个项目。',
  '常驻进程在前台运行。派工将使用本机执行端、账号和工具权限，请只绑定信任的项目和工作区。',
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

function status(journal, profile) {
  const { seen, last, receipt } = journal.status();
  console.log('设备', profile.name, profile.deviceId);
  console.log('项目', profile.projectName, profile.projectId, profile.server);
  console.log('执行端', profile.harness.name, label(profile.agent.version) ? profile.agent.version : '');
  console.log('Skill', profile.skills.length, '  MCP', profile.supportsMcp ? profile.mcp.length : '未启用按会话附加');
  if (profile.machine) console.log('机器', profile.machine);
  if (profile.git) console.log('Git', profile.git.repository, profile.git.base, profile.git.transport === 'ssh' ? 'SSH' : '本机', profile.git.check?.name ?? '');
  console.log('最近心跳', seen ?? '尚无');
  if (last) console.log('最近派工', last.id, receipt?.status ?? (last.sessionId ? '会话已绑定' : '已登记'),
    receipt && !last.acknowledged ? '回执待确认' : '', receipt?.notice ?? '');
}

async function main([command, ...args]) {
  if (!command || ['help', '--help', '-h'].includes(command)) return console.log(usage);
  const start = command === 'daemon' && args.length === 1 && args[0] === 'start';
  check(start || command === 'setup' || (command === 'status' && !args.length), usage);
  const home = process.env.DUBHIVE_CLIENT_HOME ?? join(homedir(), '.dubhive', 'client');
  check(isAbsolute(home), '请使用绝对路径设置 DUBHIVE_CLIENT_HOME。');
  process.umask(0o077);
  const journal = openJournal(home, command === 'status');
  try {
    if (command === 'setup') {
      const options = Object.fromEntries(['server', 'code', 'name', 'workspace', 'bamboo', 'config'].map(key => [key, { type: 'string' }]));
      options['code-stdin'] = { type: 'boolean' };
      let parsed;
      try {
        // Pairing codes are base64url and can begin with a hyphen.
        const code = args.indexOf('--code');
        if (code >= 0 && /^-[\w-]{23}$/.test(args[code + 1])) args.splice(code, 2, '--code=' + args[code + 1]);
        parsed = parseArgs({ args, options }).values;
      } catch {
        check(false, usage);
      }
      if (parsed['code-stdin']) {
        check(parsed.code === undefined, '请只选择一种配对码输入方式。');
        parsed.code = await pairingCode();
      }
      if (journal.profile()) console.log('本机已注册。登记其他设备或项目请使用独立的数据目录。');
      else await setup(journal, parsed);
    }
    const profile = journal.profile();
    check(profile, '本机尚未注册，请先运行 dubhive setup。');
    status(journal, profile);
    if (command === 'setup') console.log('运行 dubhive daemon start 开始前台接单。');
    if (start) {
      const lock = lockWorkspace(profile.workspace);
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      console.log('Client 正在前台运行，按 Ctrl+C 停止。');
      try {
        await daemon(journal, profile, controller.signal);
      } finally {
        lock.close();
      }
    }
  } finally {
    journal.close();
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.notice ?? '无法完成操作，请检查本机数据目录、网络和配对设置。');
    process.exitCode = 1;
  }
}
