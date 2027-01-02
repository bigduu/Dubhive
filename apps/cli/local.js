import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, isAbsolute } from 'node:path';
import { identifyLauncher, scanLocations } from './discovery.js';
import { verifyManagedModel } from './managed-agent.js';
import { configureGit } from './git.js';
import { provider, supportsSessionMcp } from '../../packages/acp/providers.js';
import { definePlugin } from '../../packages/agent-plugins/sdk.js';
import { HARNESS_IDS, MAX_HARNESSES, publicHarness, readyHarness } from '../../packages/harness-wire.js';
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

export function verify(ref, directory) {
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

export function resourceId(id) {
  return label(id, 100) && /^[a-zA-Z0-9][\w.:/-]*$/.test(id);
}

function entries(list = []) {
  check(Array.isArray(list) && list.length <= 64, '每类资源最多注册 64 项。');
  return unique(list, row => row?.id, '资源列表无效或存在同名 ID。').map(row => {
    check(resourceId(row?.id) && label(row.name), '请检查资源 ID 和名称。');
    return row;
  });
}

export function configFile(path) {
  if (path === undefined) return {};
  try {
    const stat = isAbsolute(path) && statSync(path);
    if (stat && stat.isFile() && stat.size <= 1048576) {
      const config = JSON.parse(readFileSync(path, 'utf8'));
      if (config && typeof config === 'object' && !Array.isArray(config) &&
          Object.keys(config).every(k => ['harness', 'plugins', 'skills', 'mcp', 'git', 'machine', 'repositories'].includes(k))) return config;
    }
  } catch {}
  check(false, '请用 --config 指定有效的本机 JSON 配置文件绝对路径，最大 1 MiB。');
}

export function skillEntries(list) {
  return entries(list).map(({ id, name, version, text }) => {
    check(label(version, 80) && typeof text === 'string' && text.trim() && text.isWellFormed() &&
      !text.includes('\0') && text.length <= 65536, '请为本机 Skill 指定版本和有效的文本指引。');
    return { id, name, version, text };
  });
}

export const workspaceRef = path => file(path, true);

export async function gitConfiguration(config, workspace) {
  const { check: test, files, ...repo } = config ?? {};
  const git = await configureGit(repo, workspace.real);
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
  return git;
}

export function externalLauncher(entry) {
  check(entry && Object.keys(entry).every(k => ['manifest','command','args','isolation','projectAdapter'].includes(k)),
    '外部插件只允许指定清单、本机命令、参数、项目适配器和隔离配置。');
  let manifest;
  try { manifest = definePlugin(entry.manifest); }
  catch (error) { check(false, error.message); }
  const { id, name, version:pluginVersion } = manifest;
  const { isolation, projectAdapter } = entry;
  const local = program(entry);
  check(isolation === undefined || (provider(isolation) && identifyLauncher(local) === isolation),
    '隔离配置必须匹配本机内置执行端的命令。');
  if (projectAdapter !== undefined) {
    check(projectAdapter === 'opencode' && isolation === undefined &&
      /^opencode(?:\.exe)?$/.test(basename(local.executable.path)) &&
      local.args.length === 2 && local.args[0] === 'acp' && local.args[1] === '--pure',
      'OpenCode 项目适配器仅支持独立的 opencode acp --pure。');
    return { id, name, pluginVersion, ...local, projectAdapter };
  }
  const args = provider(isolation)?.explicitArgs?.(local.args, check) ?? local.args;
  return { id, name, pluginVersion, ...local, args, ...(isolation && { isolation }) };
}

export async function configure(options) {
  const config = options.settings ?? configFile(options.config);
  const workspace = file(options.workspace, true);
  const name = options.name ?? hostname();
  const { machine } = config;
  check(machine === undefined || (label(machine, 64) && !/[\p{Cc}/\\]/u.test(machine)), '请填写有效的公开机器名称（最多 64 个字符）。');
  check(label(name) && label(basename(workspace.real), 255), '请检查设备名与工作区名称。');
  check(config.harness === undefined || !options.bamboo, '--bamboo 与 config.harness 只能指定一个。');
  const skills = skillEntries(options.localSkills ?? config.skills);
  const mcp = entries(config.mcp).map(entry => {
    const { id, name, tools } = entry;
    unique(tools, tool => tool, 'MCP 工具清单无效或存在重复。');
    check(tools.length && tools.every(tool => label(tool, 160)), '请声明每个本地 MCP 连接预先限定的工具集。');
    return { id, name, tools, ...program(entry) };
  });
  const git = config.git === undefined ? undefined : await gitConfiguration(config.git, workspace);
  const profile = { name, ...(machine && { machine }), workspace, skills, mcp, ...(git && { git }) };
  if (!options['no-agent-setup'] && config.harness === undefined && options.bamboo === undefined) {
    profile.agentSetup = true;
  }
  const externalOnly = config.harness?.manifest !== undefined;
  if (externalOnly || config.plugins !== undefined) {
    check(config.plugins === undefined || (!options.bamboo && config.harness === undefined),
      'plugins 与单一执行端配置不能同时使用。');
    const entries = externalOnly ? [config.harness] : config.plugins;
    check(Array.isArray(entries) && entries.length > 0 && entries.length <= MAX_HARNESSES - HARNESS_IDS.length,
      '请在 plugins 中配置 1–32 个本机插件。');
    profile.plugins = unique(entries.map(externalLauncher), item => item.id, '外部插件 ID 不能重复。');
    profile.externalOnly = externalOnly;
    const changes = await scan(profile);
    check(!externalOnly || changes.harness.status === 'ready', '外部插件不可用，请检查本机程序、工作目录和 ACP 初始化。');
    return { ...profile, ...changes };
  }
  // An explicit launcher is a narrow authorization. Do not add other
  // programs to these profiles when the daemon restarts.
  if (config.harness === undefined && options.bamboo === undefined) {
    return { ...profile, ...await scan(profile) };
  }
  const local = config.harness === undefined
    ? { name: 'Bamboo ACP', command: options.bamboo, args: ['acp', '--isolated'] }
    : config.harness;
  check(label(local?.name), '请为本机 ACP 入口指定名称。');
  check(local.id === undefined || HARNESS_IDS.includes(local.id),
    '不支持此本地执行端类型。');
  const harness = explicit({ name: local.name, id: local.id, ...program(local) });
  const { capabilities, ...agent } = await probeAcp(harness, workspace.real);
  if (capabilities) harness.capabilities = capabilities;
  const supportsMcp = mcp.length > 0 && config.harness !== undefined && supportsSessionMcp(harness.id, agent.name);
  return { ...profile, harness, agent, supportsMcp };
}

function explicit(harness) {
  const id = harness.id ?? identifyLauncher(harness);
  const args = provider(id)?.explicitArgs?.(harness.args, check) ?? harness.args;
  return { ...harness, id, args };
}

export async function scan(profile, options) {
  // Only a locally approved executable may be probed. The managed package
  // includes imported modules beyond the executable recorded at enrollment.
  const plugins = await Promise.all((profile.plugins ?? []).map(async plugin => {
    try {
      verify(plugin.executable, false);
      if (plugin.managed) await verifyManagedModel(plugin, options?.setupSignal ?? AbortSignal.timeout(15000));
      return plugin;
    } catch (error) {
      if (plugin.managed) options?.onManagedFailure?.(error.code);
      return { id:plugin.id, name:plugin.name, pluginVersion:plugin.pluginVersion };
    }
  }));
  const { rows, searchPath } = await scanLocations(profile.workspace.real, {
    ...options, previousPath: profile.searchPath, gitRoot: profile.git?.root,
    externalOnly:profile.externalOnly, plugins, installations:profile.installations,
  });
  const harnesses = rows.map(row => {
    if (row.id === profile.defaultHarnessId) row.name = profile.harness.name;
    if (row.status !== 'ready') return row;
    const previous = profile.harnesses?.find(entry => entry.id === row.id);
    // initialize alone cannot clear a session-level authentication failure.
    // Only a requested rescan or verification of this provider may do that.
    if (previous?.status === 'login_required' && options?.verifyId !== '' && options?.verifyId !== row.id) {
      return previous;
    }
    if (row.pluginVersion) return { ...row, supportsMcp:profile.mcp.length > 0 && row.supportsMcp };
    try {
      const executable = provider(row.id)?.executable?.(row);
      return { ...row, ...program(row), supportsMcp: profile.mcp.length > 0 && row.supportsMcp,
        ...(executable && { cli: file(executable) }) };
    } catch {
      return { id: row.id, name: row.name, status: 'unavailable', supportsMcp: false };
    }
  });
  const harness = profile.defaultHarnessId ? harnesses.find(item => item.id === profile.defaultHarnessId)
    : harnesses.find(item => item.status === 'ready') ?? harnesses[0];
  check(harness, '找不到设备的默认执行端。');
  return { searchPath, defaultHarnessId: harness.id, harnesses, harness, agent: harness.agent ?? {}, supportsMcp: harness.supportsMcp };
}

// Opt-in only. Existing Bamboo jobs retain the primary launcher's name
// and default id, even on a machine where other providers are installed.
export async function enableDiscovery(profile, options) {
  check(profile && !profile.harnesses && explicit(profile.harness).id === 'bamboo',
    '仅限单一 Bamboo 设备首次启用自动发现。');
  const changes = await scan({ ...profile, defaultHarnessId: 'bamboo' }, options);
  check(changes.harness.status === 'ready', '请先安装支持 acp --isolated 的 Bamboo，原登记已保留。');
  return changes;
}

const supportsNative = harness => ['optional', 'required'].includes(harness?.capabilities?.nativeProject);

// Named built-ins always carry their ID so Workspace policy applies even
// when the device explicitly authorizes just this one executable.
const advertises = harness => !!provider(harness?.id) || supportsNative(harness) ||
  harness?.capabilities?.resume || harness?.capabilities?.model === false;
function available(profile, id) {
  if (profile.harnesses) return readyHarness(profile, id);
  const harness = explicit(profile.harness);
  return id === undefined || (advertises(harness) && harness.id === id) ? harness : undefined;
}

export function nativeHarness(profile, id) {
  const harness = id && available(profile, id);
  return supportsNative(harness) ? harness : undefined;
}

export function inventory(profile) {
  if (profile.harnesses) return {
    defaultHarnessId: profile.defaultHarnessId,
    harnesses: profile.harnesses.map(row=>{
      const named = profile.agentSetup && row.status==='login_required' && profile.modelAccounts?.find(a=>a.pluginId===row.id);
      return publicHarness(named ? {...named.harness,profileRequired:true} : row);
    }),
  };
  if (!advertises(profile.harness)) return {};
  const entry = publicHarness({ ...profile.harness, status:'ready', supportsMcp:profile.supportsMcp });
  return { defaultHarnessId:entry.id, harnesses:[entry] };
}

// Only registration metadata crosses the network. Keep command lines, paths and
// Skill bodies in the local snapshot authorized at setup time.
export function publicGit(git) {
  const { repository, base, branch, publish, transport } = git;
  return { repository, base, ...(branch && { branch }),
    ...(publish && { publish: { repo: publish.repo, prefix: publish.prefix, transport: publish.transport } }),
    ...(transport && { transport }), check: git.check?.name ?? null };
}

export function metadata(profile) {
  return {
    name: profile.name, workspace: basename(profile.workspace.real),
    ...(profile.machine && { machine: profile.machine }),
    ...(profile.git && { git: publicGit(profile.git) }),
    harness: profile.harness.name, supportsMcp: profile.supportsMcp, ...inventory(profile),
    skills: profile.skills.map(({ id, name, version }) => ({ id, name, version })),
    mcp: profile.mcp.map(({ id, name, tools }) => ({ id, name, tools })),
  };
}

export function preflight(profile, job, journal) {
  check(typeof job.prompt === 'string' && job.prompt.trim() && job.prompt.isWellFormed() && !job.prompt.includes('\0'),
    '缺少有效的派工内容。');
  check(!!job.git === !!profile.git, '派工与本机 Git 工作区模式不符。');
  if (job.git?.mode === 'test') {
    check(profile.git.check, '本机没有登记测试命令。');
    verify(profile.git.check.executable, false);
  }
  verify(profile.workspace, true);
  // Named accounts are never eligible as a fallback for an ordinary job.
  const named = job.modelProfileId && profile.agentSetup && !job.modelId &&
    profile.modelAccounts?.find(a=>a.id===job.modelProfileId && a.pluginId===job.harnessId);
  let harness = job.modelProfileId===undefined ? available(profile,job.harnessId) : named?.harness;
  check(harness, '本机未授权或无法启动指定的执行端。');
  check(job.pluginVersion === harness.pluginVersion && (!harness.pluginVersion || job.harnessId === harness.id)
    && (job.pluginRevision === undefined || (Number.isSafeInteger(job.pluginRevision) && job.pluginRevision > 0)),
    '派工插件与本机授权的版本不一致。');
  check(!job.modelId || harness.capabilities?.model !== false, '此执行端不支持指定模型。');
  check(job.nativeProjectId === undefined, '服务端不能指定原生项目 ID。');
  if (job.nativeProjectKey !== undefined) {
    check(journal && supportsNative(harness) && job.harnessId === harness.id && job.projectId === profile.projectId,
      '此执行端不能使用指定的原生项目。');
    const { nativeId, repository } = journal.nativeProject(job);
    check(!!repository === !!harness.projectAdapter, '原生项目适配器与本机登记不一致。');
    harness = { ...harness, nativeProjectId:nativeId, ...(repository && { repository }) };
  } else check(harness.capabilities?.nativeProject !== 'required', '请先为此执行端绑定原生项目。');
  verify(harness.executable, false);
  if (harness.cli) verify(harness.cli, false);
  const skills = unique(job.skills, item => item?.id, 'Skill 选择无效。').map(item => {
    const skill = profile.skills.find(s => s.id === item?.id && s.version === item.version);
    check(skill, '设备未授权本次所选 Skill 版本。');
    return '## 本机 Skill · ' + skill.name + ' (' + skill.id + '@' + skill.version + ')\n' + skill.text;
  });
  const mcpServers = unique(job.mcp, item => item?.id, 'MCP 选择无效。').map(item => {
    check(profile.harnesses ? harness.supportsMcp : profile.supportsMcp, '所选执行端不接受本次任务指定的 MCP 连接。');
    const entry = profile.mcp.find(s => s.id === item?.id);
    check(entry && Array.isArray(item.tools) && item.tools.length === entry.tools.length &&
      entry.tools.every(tool => item.tools.includes(tool)), 'MCP 连接必须匹配已授权的完整工具集。');
    verify(entry.executable, false);
    // ACP passes a whole local server. Tool restrictions belong to that server.
    return { name: entry.id, command: entry.command, args: entry.args, env: [] };
  });
  // Verify all grants on every turn. A native continuation already holds
  // the selected Skill instructions from the original dispatch.
  const prompt = job.thread?.previousId ? job.prompt : [...skills, job.prompt].join('\n\n');
  return { harness, prompt, mcpServers };
}
