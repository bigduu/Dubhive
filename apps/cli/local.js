import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, isAbsolute } from 'node:path';
import { configureGit } from './git.js';
import { probeAcp } from '../../packages/acp/index.js';

export function check(ok, notice) {
  if (!ok) throw Object.assign(new Error(notice), { notice });
}

export function label(value, limit = 120) {
  return typeof value === 'string' && value.length > 0 && [...value].length <= limit &&
    value.trim() === value && value.isWellFormed() && !/[\x00-\x1f\x7f]/.test(value);
}

function file(path, directory = false) {
  const problem = directory ? '请检查本机工作区的绝对路径和目录权限。' : '请检查本机程序的绝对路径和执行权限。';
  check(typeof path === 'string' && isAbsolute(path), problem);
  try {
    const real = realpathSync(path);
    const stat = statSync(real, { bigint: true });
    check(directory ? stat.isDirectory() : stat.isFile(), problem);
    accessSync(real, constants.X_OK);
    const identity = [stat.dev, stat.ino];
    if (!directory) identity.push(stat.size, stat.mtimeNs);
    return { path, real, identity: identity.join(':') };
  } catch {
    check(false, problem);
  }
}

function verify(ref, directory) {
  const current = file(ref.path, directory);
  check(current.real === ref.real && current.identity === ref.identity,
    '工作区或本机执行程序已变更，请在设备上重新核对绑定。');
}

function program({ command, args = [] }) {
  check(Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0')), '本机程序参数须为字符串数组。');
  const executable = file(command);
  return { command: executable.real, args, executable };
}

function unique(list, key, message) {
  check(Array.isArray(list) && list.length <= 128 && new Set(list.map(key)).size === list.length, message);
  return list;
}

function entries(list = []) {
  check(Array.isArray(list) && list.length <= 64, '每类资源最多注册 64 项。');
  return unique(list, row => row?.id, '资源列表无效或存在同名 ID。').map(row => {
    check(label(row?.id, 100) && /^[a-zA-Z0-9][\w.:/-]*$/.test(row.id) && label(row.name), '请检查资源 ID 和名称。');
    return row;
  });
}

function configFile(path) {
  if (path === undefined) return {};
  try {
    const stat = isAbsolute(path) && statSync(path);
    if (stat && stat.isFile() && stat.size <= 1048576) {
      const config = JSON.parse(readFileSync(path, 'utf8'));
      if (config && typeof config === 'object' && !Array.isArray(config) &&
          Object.keys(config).every(k => ['harness', 'skills', 'mcp', 'git', 'machine'].includes(k))) return config;
    }
  } catch {}
  check(false, '请用 --config 指定有效的本机 JSON 配置文件绝对路径，最大 1 MiB。');
}

export async function configure(options) {
  const config = configFile(options.config);
  const workspace = file(options.workspace, true);
  const name = options.name ?? hostname();
  const { machine } = config;
  check(machine === undefined || (label(machine, 64) && !/[\p{Cc}/\\]/u.test(machine)), '请填写有效的公开机器名称（最多 64 个字符）。');
  check(label(name) && label(basename(workspace.real), 255), '请检查设备名与工作区名称。');
  check(config.harness === undefined || !options.bamboo, '--bamboo 与 config.harness 只能指定一个。');
  const local = config.harness === undefined
    ? { name: 'Bamboo ACP', command: options.bamboo ?? Bun.which('bamboo'), args: ['acp'] }
    : config.harness;
  check(label(local?.name), '请为本机 ACP 入口指定名称。');
  const harness = { name: local.name, ...program(local) };
  const skills = entries(config.skills).map(({ id, name, version, text }) => {
    check(label(version, 80) && typeof text === 'string' && text.trim() && text.isWellFormed() &&
      !text.includes('\0') && text.length <= 65536, '请为本机 Skill 指定版本和有效的文本指引。');
    return { id, name, version, text };
  });
  const mcp = entries(config.mcp).map(entry => {
    const { id, name, tools } = entry;
    unique(tools, tool => tool, 'MCP 工具清单无效或存在重复。');
    check(tools.length && tools.every(tool => label(tool, 160)), '请声明每个本地 MCP 连接预先限定的工具集。');
    return { id, name, tools, ...program(entry) };
  });
  let git;
  if (config.git !== undefined) {
    const { check: test, files, ...repo } = config.git ?? {};
    git = await configureGit(repo, workspace.real);
    if (test !== undefined) {
      check(label(test?.name), '请提供本机测试命令的显示名称。');
      git.check = { name: test.name, ...program(test) };
    }
    if (files !== undefined) {
      git.files = unique(files, name => name, '指定的源码文件不能重复。');
      check(files.length && files.length <= 16 && files.every(name => label(name, 240) &&
        name.split('/').every(part => !['', '.', '..', '.git'].includes(part.toLowerCase()) && !/[\\:]/.test(part))),
        '请指定最多 16 个仓库内的相对文件路径。');
    }
  }
  const agent = await probeAcp(harness, workspace.real);
  const supportsMcp = mcp.length > 0 && config.harness !== undefined && agent.name.toLowerCase() !== 'bamboo';
  return { name, ...(machine && { machine }), workspace, harness, agent, supportsMcp, skills, mcp, ...(git && { git }) };
}

// Only registration metadata crosses the network. Keep command lines, paths and
// Skill bodies in the local snapshot authorized at setup time.
export function metadata(profile) {
  return {
    name: profile.name, workspace: basename(profile.workspace.real),
    ...(profile.machine && { machine: profile.machine }),
    ...(profile.git && { git: { repository: profile.git.repository, base: profile.git.base,
      ...(profile.git.transport && { transport: profile.git.transport }), check: profile.git.check?.name ?? null } }),
    harness: profile.harness.name, supportsMcp: profile.supportsMcp,
    skills: profile.skills.map(({ id, name, version }) => ({ id, name, version })),
    mcp: profile.mcp.map(({ id, name, tools }) => ({ id, name, tools })),
  };
}

export function preflight(profile, job) {
  check(typeof job.prompt === 'string' && job.prompt.trim() && job.prompt.isWellFormed() && !job.prompt.includes('\0'),
    '缺少有效的派工内容。');
  check(!!job.git === !!profile.git, '派工与本机 Git 工作区模式不符。');
  if (job.git?.mode === 'test') {
    check(profile.git.check, '本机没有登记测试命令。');
    verify(profile.git.check.executable, false);
  }
  verify(profile.workspace, true);
  verify(profile.harness.executable, false);
  const skills = unique(job.skills, item => item?.id, 'Skill 选择无效。').map(item => {
    const skill = profile.skills.find(s => s.id === item?.id && s.version === item.version);
    check(skill, '设备未授权本次所选 Skill 版本。');
    return '## 本机 Skill · ' + skill.name + ' (' + skill.id + '@' + skill.version + ')\n' + skill.text;
  });
  const mcpServers = unique(job.mcp, item => item?.id, 'MCP 选择无效。').map(item => {
    check(profile.supportsMcp, 'Bamboo ACP 不接受本次任务指定的 MCP 连接。');
    const entry = profile.mcp.find(s => s.id === item?.id);
    check(entry && Array.isArray(item.tools) && item.tools.length === entry.tools.length &&
      entry.tools.every(tool => item.tools.includes(tool)), 'MCP 连接必须匹配已授权的完整工具集。');
    verify(entry.executable, false);
    // ACP passes a whole local server. Tool restrictions belong to that server.
    return { name: entry.id, command: entry.command, args: entry.args, env: [] };
  });
  return { prompt: [...skills, job.prompt].join('\n\n'), mcpServers };
}
