import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, join, sep } from 'node:path';
import { localModel } from '../../packages/acp/local-model.js';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { provider } from '../../packages/acp/providers.js';
import { webProviders } from '../../packages/agent-plugins/login.js';
import { runLogin } from './browser-login.js';
import { setupRecipe } from '../../packages/agent-plugins/recipes.js';
import { bambooLauncher, supportsBamboo } from './official-bamboo.js';
import { npmLauncher } from './official-npm.js';
import { zKimiLauncher, zcodeAccountKey } from './official-zkimi.js';

const installers = { bamboo:bambooLauncher, codex:npmLauncher, claude:npmLauncher,
  qoder:npmLauncher, zcode:zKimiLauncher, kimi:zKimiLauncher };
const supported = ['linux','darwin'].includes(process.platform) && ['arm64','x64'].includes(process.arch)
  ? Object.keys(installers).filter(id => id !== 'bamboo' || supportsBamboo) : [];

function fail(code) { throw Object.assign(Error(code), {code}); }

export function officialSetup(profile) {
  const installed = supported.filter(id => profile.installations?.[id]);
  const models = Object.fromEntries(profile.harnesses.filter(h => installed.includes(h.id) &&
    h.status === 'ready' && h.agent?.models?.length).map(h => [h.id,h.agent.models]));
  return { supported, installed, models, web:installed.filter(id=>webProviders.includes(id)) };
}

async function directory(parent, name) {
  const path = join(parent,name);
  await mkdir(path,{mode:0o700}).catch(error => { if (error.code !== 'EEXIST') throw error; });
  await privateDirectory(path);
  return path;
}

// Pin a local recipe only. A checkout or request cannot relocate the managed
// root. Stage downloads separately so a partial install is never discovered.
export async function installOfficial(home, workspace, recipe, signal) {
  const {pluginId,id} = recipe;
  if (!supported.includes(pluginId) || setupRecipe(pluginId,id) !== recipe) fail('unsupported');
  const root = await realpath(home);
  await privateDirectory(root);
  if (root === workspace || root.startsWith(join(workspace,sep)) ||
      ['agents','accounts'].some(key=>workspace===join(root,key)||workspace.startsWith(join(root,key,sep)))) fail('conflict');
  const base = await directory(root,'agents');
  const identity = await privateDirectory(base);
  const target = join(base,id);
  try {
    await privateDirectory(target);
  } catch (error) {
    if (error.code !== 'ENOENT') fail('conflict');
    const stage = await mkdtemp(join(base,'.stage-'));
    try {
      await installers[pluginId]({pluginId,directory:stage,install:true,signal});
      signal.throwIfAborted();
      if (await privateDirectory(base) !== identity) fail('conflict');
      await rename(stage,target);
    } finally {
      if (await privateDirectory(base) === identity) await rm(stage,{recursive:true,force:true});
    }
  }
  const account = await directory(await directory(root,'accounts'),pluginId);
  return {id,root,accountIdentity:await privateDirectory(account)};
}

export async function installedOfficial(pluginId,record,signal) {
  const {id,root,accountIdentity} = record;
  if (!supported.includes(pluginId) || !setupRecipe(pluginId,id)?.builtin) fail('unsupported');
  const directory = join(root,'agents',id);
  const account = record.account ?? pluginId;
  if (account !== pluginId && !(account.startsWith(pluginId+'-') && /^[a-z]+-[a-zA-Z0-9]{6}$/.test(account))) fail('conflict');
  const accountRoot = join(root,'accounts',account);
  await privateDirectory(root);
  await privateDirectory(directory);
  if (await privateDirectory(accountRoot) !== accountIdentity) fail('conflict');
  const launcher = await installers[pluginId]({pluginId,directory,install:false,signal});
  if (await privateDirectory(accountRoot) !== accountIdentity) fail('conflict');
  const credentialFile = pluginId === 'zcode' ? await zcodeAccountKey(accountRoot) : undefined;
  return {...launcher,accountRoot,accountIdentity,...(credentialFile && {credentialFile})};
}

export async function needsLogin(id,accountRoot) {
  if (['codex','claude'].includes(id) && await localModel(accountRoot)) return false;
  const dir = join(accountRoot,provider(id).dir);
  const files = {
    bamboo:['config.json'], zcode:['v2/provider_config.json','v2/credentials.json'],
    codex:['auth.json'], claude:['.dubhive-login'], qoder:['.auth'], kimi:['config.toml','credentials','oauth'],
  }[id];
  if (!files) return false;
  for (const file of files) {
    const path = join(dir,file);
    try {
      const info = await lstat(path);
      if (await realpath(path) !== path) fail('conflict');
      if (info.size > 0) return false;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return true;
}

// The controller only selects a fixed login action. Arguments and endpoints
// are never obtained from the server, even for a managed installation.
export async function loginOfficial(home, profile, pluginId, baseUrl, model, browser) {
  const record = profile?.installations?.[pluginId];
  if (!record || record.root !== await realpath(home)) fail('unsupported');
  const {login,bin,accountRoot,credentialFile} = await installedOfficial(pluginId,record,browser?.signal ?? AbortSignal.timeout(30000));
  const plugin = provider(pluginId);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(LANG|LC_\w+|TERM|TZ|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|SSH_TTY)$/.test(k)));
  const args = [...login.args];
  if (model !== undefined) {
    if (pluginId !== 'bamboo' || !/^[a-zA-Z0-9][a-zA-Z0-9:/._-]{0,127}$/.test(model)) fail('unsupported');
    args.push('--model',model);
  }
  if (baseUrl !== undefined) {
    const url = new URL(baseUrl);
    if (pluginId !== 'bamboo' || url.username || url.password || url.hash || url.search ||
        !(url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))) fail('unsupported');
    args.push('--base-url',url.href);
  }
  env.PATH = [bin,profile.searchPath].filter(Boolean).join(delimiter);
  env.HOME = env.USERPROFILE = accountRoot;
  env.XDG_CONFIG_HOME = join(accountRoot,'.config');
  env.XDG_STATE_HOME = join(accountRoot,'.local/state');
  env.XDG_DATA_HOME = join(accountRoot,'.local/share');
  env.XDG_CACHE_HOME = join(accountRoot,'.cache');
  env[plugin.home] = await directory(accountRoot,plugin.dir);
  plugin.isolate?.(env, accountRoot);
  if (credentialFile) env.ZCODE_CREDENTIAL_SECRET_FILE = credentialFile;
  const status = await runLogin(pluginId,login.command,args,accountRoot,env,browser);
  if (status !== 0) fail('login_required');
  // Claude can use a system credential store. Require an explicit local
  // sign-in before probing a managed profile, even if a desktop app exists.
  if (pluginId === 'claude') {
    const marker = join(env[plugin.home],'.dubhive-login');
    await writeFile(marker,'1',{mode:0o600,flag:'wx'}).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
}
