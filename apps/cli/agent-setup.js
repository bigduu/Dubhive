import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { webProviders, configurableProviders, sealedConfiguration } from '../../packages/agent-plugins/login.js';
import { isDeepStrictEqual } from 'node:util';
import { WORKSPACE_ID } from '../../packages/resource-wire.js';
import { HARNESS_IDS, MAX_HARNESSES, isHarnessId } from '../../packages/harness-wire.js';
import { agentRecipes, setupRecipe } from '../../packages/agent-plugins/recipes.js';
import { uuid } from './repositories.js';
import { externalLauncher, scan } from './local.js';
import { installOfficial, loginOfficial } from './official-agents.js';
import { magpieCatalog } from './magpie-catalog.js';
import { openConfiguration } from './setup-key.js';
import { configureAccount } from './provider-setup.js';
import { managedAgent } from './managed-agent.js';

const fields = ['id', 'pluginId', 'revision', 'action', 'recipeId'];
const errors = ['configuration_failed', 'unavailable', 'login_required', 'no_models', 'unsupported', 'install_failed', 'conflict', 'missing_dependency', 'offline'];
const failed = code => ({ status:'failed', code });

export function allowsAgentSetup(profile) {
  return profile.projectId === WORKSPACE_ID && profile.agentSetup === true &&
    Array.isArray(profile.harnesses) && !profile.externalOnly;
}

// Only the selected launcher is probed. Authentication checks use a disposable
// session with no prompt and never touch an active conversation.
async function prepare(home, profile, task, recipe, signal, provision) {
  const { pluginId:id, action, recipeId } = task;
  const previous = profile.harnesses.find(row => row.id === id);
  const plugins = profile.plugins ?? [];
  let plugin = plugins.find(row => row.id === id);
  let added = false;
  let installations = profile.installations;
  if (recipe?.builtin && action === 'install') {
    if (previous?.executable || installations?.[id] ||
        !['missing','missing_adapter',...(id === 'bamboo' ? ['unavailable'] : [])].includes(previous?.status)) return failed('conflict');
    const record = await installOfficial(home,profile.workspace.real,recipe,signal);
    installations = {...installations,[id]:record};
  }
  if (plugin && recipe && (plugin.pluginVersion !== recipe.manifest.version || plugin.name !== recipe.manifest.name))
    return failed('conflict');
  if (!plugin && !HARNESS_IDS.includes(id)) {
    if (!recipe) return failed('unsupported');
    if (previous || plugins.length >= MAX_HARNESSES - HARNESS_IDS.length) return failed('conflict');
    const entry = await provision({ recipeId, action, home, workspace:profile.workspace.real,
      searchPath:profile.searchPath, signal });
    if (!entry) return { status:'missing' };
    signal.throwIfAborted();
    if (!isDeepStrictEqual(entry.manifest, recipe.manifest)) return failed('conflict');
    plugin = externalLauncher(entry);
    added = true;
  }

  let problem;
  let { harness:row } = await scan({ ...profile, installations, defaultHarnessId:undefined, plugins:plugin ? [plugin] : [] }, {
    setupSignal:signal, verifyId:recipe?.builtin ? id : undefined, skipIds:HARNESS_IDS.filter(key => key !== id),
    onManagedFailure(code) { if (errors.includes(code)) problem = code; },
  });
  if (row.id !== id) return failed('conflict');
  if (previous) row.name = previous.name;
  if (previous?.executable) {
    if (row.status === 'ready') {
      for (const key of ['command', 'args', 'executable', 'cli']) {
        if (!isDeepStrictEqual(previous[key], row[key])) return failed('conflict');
      }
      row.searchPath = previous.searchPath;
    } else {
      // Retain the pinned identity even while the launcher is unavailable.
      row = { ...previous, ...row };
    }
  }
  const ready = row.status === 'ready';
  const missing = !installations?.[id] && !previous?.executable && (row.status === 'missing_adapter' ||
    id === 'bamboo' && row.status === 'unavailable');
  const result = ready ? { status:'ready' } : row.status === 'missing' || missing ? { status:'missing' }
    : failed(problem ?? (row.status === 'missing_adapter' ? 'missing_dependency' : row.status));
  if (added && !ready && row.status !== 'login_required') return result;
  const harnesses = previous ? profile.harnesses.map(h => h.id === id ? row : h) : [...profile.harnesses, row];
  return { ...result, changes:{ harnesses, ...(installations && {installations}), ...(added && { plugins:[...plugins, { ...plugin, managed:true }] }),
    ...(id === profile.defaultHarnessId && { harness:row, agent:row.agent ?? {}, supportsMcp:row.supportsMcp }) } };
}

// Only an explicit local connect may preinstall Bamboo. Pairing failures,
// project Clients and single-launcher profiles never trigger a download.
export async function preinstallBamboo(journal) {
  const profile = journal.profile();
  if (!allowsAgentSetup(profile)) return;
  const previous = profile.harnesses.find(h => h.id === 'bamboo');
  if (!['missing','unavailable'].includes(previous?.status) || previous.executable) return;
  const recipe = agentRecipes.find(r => r.pluginId === 'bamboo');
  console.log('正在预装官方 Bamboo 到 Client 专用目录…');
  try {
    const result = await prepare(journal.home,profile,{pluginId:'bamboo',action:'install'},recipe,AbortSignal.timeout(180000));
    if (result.changes) journal.updateHarnesses(profile,result.changes);
    if (result.code === 'login_required') return console.log('请在插件页查看 Bamboo 的模型配置指引。');
    if (result.status === 'ready') return;
  } catch {}
  console.warn('Bamboo 预装未完成，已保留设备配对。可在插件页检查并重试。');
}

// Only remove a private account created for a named model. Never remove
// login/default accounts, session slots, checkouts or a path sent over the wire.
export async function retireModels(journal,profile,sessions,ids) {
  const prior = profile.modelAccounts ?? [];
  const retired = prior.filter(a=>ids.includes(a.id));
  if (!retired.length) return;
  const parent = join(await realpath(journal.home),'accounts');
  await privateDirectory(parent);
  for (const {harness,pluginId} of retired) {
    await sessions.retireAccount(harness.accountIdentity);
    const path = harness.accountRoot;
    if (path!==join(parent,basename(path)) || !basename(path).startsWith(pluginId+'-') ||
        !/^[a-z]+-[A-Za-z0-9]{6}$/.test(basename(path))) continue;
    if (await privateDirectory(path).catch(()=>null)===harness.accountIdentity)
      await rm(path,{recursive:true,force:true});
  }
  journal.updateHarnesses(profile,{modelAccounts:prior.filter(a=>!ids.includes(a.id))});
}

export async function runAgentSetup(journal, profile, task, signal, report, provision = managedAgent) {
  if (!allowsAgentSetup(profile) || !uuid(task?.id) || signal.aborted) return;
  const { id, action, pluginId, revision, recipeId } = task;
  if (action==='catalog') {
    if (!uuid(task.operationId) || !sealedConfiguration(task.sealed)) return;
    let catalog;
    try {
      const {baseUrl,apiKey} = await openConfiguration(profile,task);
      catalog = await magpieCatalog({baseUrl,apiKey,signal});
    } catch { catalog = {error:'unsupported'}; }
    return report({id,catalog});
  }
  let link;
  const authorize = async () => {
    const response = await report({ id, status:'running', ...(link && {link}) });
    if (response?.ok !== true) throw new Error('未确认接入授权。');
    signal.throwIfAborted();
    journal.heartbeat();
  };
  await authorize();
  const recipe = typeof recipeId === 'string' && setupRecipe(pluginId, recipeId);
  const binding = action==='bindModel';
  const configuring = binding || action==='configure';
  const replacing = configuring || action==='login';
  if (!Object.keys(task).every(key => fields.includes(key) || binding && key==='modelProfile' || configuring && ['operationId','sealed'].includes(key)) || !isHarnessId(pluginId) || pluginId === 'custom' ||
      !Number.isSafeInteger(revision) || revision < 1 || !['detect', 'install', 'login', 'configure', 'bindModel'].includes(action) ||
      (!recipe && (recipeId !== undefined || action !== 'detect')) ||
      (replacing && (!recipe?.builtin || profile.installations?.[pluginId]?.id !== recipeId)) ||
      (binding && (!uuid(task.modelProfile?.id) || (profile.modelAccounts?.length ?? 0)>=128)) ||
      (configuring && (!configurableProviders.includes(pluginId) || !uuid(task.operationId) || !sealedConfiguration(task.sealed))) ||
      (action==='login' && (!webProviders.includes(pluginId) ||
        !profile.harnesses.some(h=>h.id===pluginId && (h.status==='login_required' ||
          h.status==='ready' && configurableProviders.includes(pluginId)))))) {
    return report({ id, ...failed('unsupported') });
  }
  const receipt = journal.claimSetup(id, JSON.stringify([pluginId, revision, action, recipeId]));
  if (receipt) return report(receipt);

  if (binding && profile.modelAccounts?.some(a=>a.pluginId===pluginId && a.id===task.modelProfile.id))
    return report({id,status:'ready'});

  // Package downloads may outlive a normal heartbeat. Stop the installer on
  // denial or loss of contact and require fresh permission before binding.
  const revoked = new AbortController();
  const stop = AbortSignal.any([signal, revoked.signal, AbortSignal.timeout(action === 'detect' ? 90000 : 330000)]);
  let pending;
  const timer = setInterval(() => {
    if (!pending && !stop.aborted) pending = authorize().catch(() => revoked.abort()).finally(() => { pending = null; });
  }, 6000);
  // A cancelled or late browser callback must never change the live account.
  let staged, committed = false;
  try {
    let outcome, candidate = profile;
    try {
      if (replacing) {
        const record = profile.installations[pluginId];
        if (record.root !== await realpath(journal.home)) throw Object.assign(Error('Invalid account root'),{code:'conflict'});
        const parent = join(record.root,'accounts');
        await privateDirectory(parent);
        staged = await mkdtemp(join(parent,pluginId+'-'));
        const next = {...record,account:basename(staged),accountIdentity:await privateDirectory(staged)};
        candidate = {...profile,installations:{...profile.installations,[pluginId]:next}};
        if (configuring) await configureAccount(profile,task,next,stop);
        else await loginOfficial(journal.home,candidate,pluginId,undefined,undefined,{
          signal:stop,offer:value=>{ link=value; },
        });
      }
      stop.throwIfAborted();
      outcome = await prepare(journal.home, candidate, task, recipe, stop, provision);
      if (binding && outcome.status==='ready') {
        // Keep both the default installation and each other named account intact.
        const harness = outcome.changes.harnesses.find(h=>h.id===pluginId);
        outcome.changes = {modelAccounts:[...(profile.modelAccounts ?? []),{id:task.modelProfile.id,pluginId,harness}]};
      }
    } catch (error) {
      outcome = failed(errors.includes(error?.code) ? error.code : 'unavailable');
    } finally {
      clearInterval(timer);
      await pending;
    }
    if (stop.aborted) return;
    if (configuring && outcome.status !== 'ready') outcome = failed('configuration_failed');
    if (action === 'login' && outcome.status !== 'ready' && outcome.code !== 'no_models') {
      outcome = failed(outcome.code ?? 'login_required');
    }
    const { changes, ...result } = outcome;
    if (changes) await authorize();
    stop.throwIfAborted();
    journal.finishSetup(profile, { id, ...result }, changes);
    committed = !!changes;
    await report({ id, ...result });
  } finally {
    if (staged && !committed) await rm(staged,{recursive:true,force:true});
  }
}
