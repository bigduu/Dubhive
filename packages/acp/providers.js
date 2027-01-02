import { join } from 'node:path';
import { agentPlugins } from '../agent-plugins/catalog.js';

// Built-in ACP plugins only. A desktop app or raw CLI is a presence hint, never
// an executable fallback. Hooks run solely on the Client with its local profile.
const plugins = {
  bamboo: {
    commands:['bamboo'], args:['acp', '--isolated'], bins:['.bamboo/bin'], sessionMcp:false,
    home:'BAMBOO_DATA_DIR', dir:'.bamboo', prefixes:['BAMBOO_'], files:[],
    // --isolated uses the provider directory for configuration only.
    explicitName:'Bamboo ACP',
    explicitArgs(args, check) {
      check(args?.[0] === 'acp', 'Bamboo 执行端需要使用 acp 子命令。');
      check(!args.some(arg => /^--session-dir(?:=|$)/.test(arg)),
        'Bamboo 使用 Client 为每条会话分配的目录，请移除固定的 --session-dir。');
      return args.includes('--isolated') ? args : [...args, '--isolated'];
    },
    sessionDir:'bamboo',
    sessionArgs(args, dir, check) {
      check(args.includes('--isolated') && !args.some(arg => /^--session-dir(?:=|$)/.test(arg)),
        'Bamboo 持久化会话目录由 Client 单独管理，请检查本机启动参数。');
      return [...args, '--session-dir', dir];
    },
    startFailure:'Bamboo 无法打开原生会话，请核对本机存储和当前版本是否支持 acp --isolated --session-dir。',
    configurationOnly: args => args?.includes('--isolated'),
  },
  codex: {
    executable:client => client.codexExecutable,
    environment(env,client) { if (client.codexExecutable) env.CODEX_PATH = client.codexExecutable; },
    isolate(env) { env.CODEX_SQLITE_HOME = env.CODEX_HOME; },
    commands:['codex-acp'], raw:'codex', bins:['.codex/bin'],
    bundles:['Codex.app/Contents/Resources/codex', 'ChatGPT.app/Contents/Resources/codex',
      'ChatGPT.app/Contents/Resources/codex-cli/bin/codex'],
    home:'CODEX_HOME', dir:'.codex', prefixes:['OPENAI_', 'CODEX_'], files:['auth.json'],
  },
  claude: {
    commands:['claude-agent-acp', 'claude-code-acp'], raw:'claude', bins:['.claude/local'],
    home:'CLAUDE_CONFIG_DIR', dir:'.claude', prefixes:['ANTHROPIC_', 'CLAUDE_'],
    files:['.credentials.json', 'settings.json'],
    isolate(env) { env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'; },
    executable:client => client.claudeExecutable,
    launcher(find) {
      const cli = find(['claude']);
      return cli ? { claudeExecutable:cli } : {};
    },
    environment(env, client) {
      if (client.claudeExecutable) env.CLAUDE_CODE_EXECUTABLE = client.claudeExecutable;
    },
    sessionMeta: persistent => ({ claudeCode:{ options:{ persistSession:persistent } } }),
  },
  qoder: {
    managedFiles:['.auth'],
    isolate(env) { env.QODER_CONFIG_DIR = env.QODER_HOME; },
    commands:['qodercli', 'qoder'], args:['--acp'], bins:['.qoder/bin', '.qodercli/bin'],
    home:'QODER_HOME', dir:'.qoder', prefixes:['QODER_'], files:[],
  },
  zcode: {
    managedFiles:['v2/provider_config.json','v2/credentials.json'],
    executable:client => client.zcodeExecutable,
    isolate(env,root) {
      env.ZCODE_DATA_BASE_DIR = root;
      delete env.ZCODE_STORAGE_DIR;
    },
    environment(env,client) {
      if (client.credentialFile) env.ZCODE_CREDENTIAL_SECRET_FILE = client.credentialFile;
      if (client.zcodeExecutable) Object.assign(env,{ZCODE_BIN:client.zcodeExecutable,
        ZCODE_ACP_MODE:'plan', ZCODE_ACP_RUNTIME:'node', ZCODE_ACP_COMPILE:'0'});
    },
    commands:['zcode-acp'], raw:'zcode', bins:['.zcode/bin'],
    bundles:['ZCode.app/Contents/Resources/glm/zcode.cjs'],
    windows:'AppData/Local/Programs/ZCode/resources/glm/zcode.cjs', linux:'/opt/ZCode/zcode',
    home:'ZCODE_HOME', dir:'.zcode', prefixes:['ZCODE_'], files:[],
  },
  kimi: {
    isolate(env,root) { env.KIMI_SHARE_DIR = join(root, '.kimi'); },
    commands:['kimi'], args:['acp'], bins:['.kimi-code/bin', '.kimi/bin', '.kimi/cli/bin'],
    home:'KIMI_CODE_HOME', dir:'.kimi-code', prefixes:['KIMI_', 'MOONSHOT_'],
    files:['config.toml', 'credentials', 'oauth', 'device_id'],
  },
};

export const providers = Object.freeze(agentPlugins.map(descriptor =>
  Object.freeze({ sessionMcp:true, ...descriptor, ...plugins[descriptor.id] })));
export const provider = id => providers.find(plugin => plugin.id === id);

// The public plugin ID selects a job, never an account. An external
// launcher can opt into a built-in's profile only in local configuration.
export const isolationFor = client => client.isolation ?? (client.pluginVersion ? 'custom' : client.id);

export function supportsSessionMcp(id, agentName) {
  if (typeof agentName === 'string' && agentName.toLowerCase() === 'bamboo') return false;
  return id == null || id === 'custom' || provider(id)?.sessionMcp === true;
}
