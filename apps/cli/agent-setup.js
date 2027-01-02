import { isDeepStrictEqual } from 'node:util';
import { WORKSPACE_ID } from '../../packages/resource-wire.js';
import { HARNESS_IDS, MAX_HARNESSES, isHarnessId } from '../../packages/harness-wire.js';
import { agentRecipes, setupRecipe } from '../../packages/agent-plugins/recipes.js';
import { uuid } from './repositories.js';
import { externalLauncher, scan } from './local.js';
import { installOfficial } from './official-agents.js';
import { managedAgent } from './managed-agent.js';

const fields = ['id', 'pluginId', 'revision', 'action', 'recipeId'];
const errors = ['unavailable', 'login_required', 'unsupported', 'install_failed', 'conflict', 'missing_dependency', 'offline'];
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
    if (result.code === 'login_required') return console.log('请运行 dubhive harnesses --login bamboo 配置模型。');
    if (result.status === 'ready') return;
  } catch {}
  console.warn('Bamboo 预装未完成，已保留设备配对。可在插件页检查并重试。');
}

export async function runAgentSetup(journal, profile, task, signal, report, provision = managedAgent) {
  if (!allowsAgentSetup(profile) || !uuid(task?.id) || signal.aborted) return;
  const { id, action, pluginId, revision, recipeId } = task;
  const authorize = async () => {
    const response = await report({ id, status:'running' });
    if (response?.ok !== true) throw new Error('未确认接入授权。');
    signal.throwIfAborted();
    journal.heartbeat();
  };
  await authorize();
  const recipe = typeof recipeId === 'string' && setupRecipe(pluginId, recipeId);
  if (!Object.keys(task).every(key => fields.includes(key)) || !isHarnessId(pluginId) || pluginId === 'custom' ||
      !Number.isSafeInteger(revision) || revision < 1 || !['detect', 'install'].includes(action) ||
      (!recipe && (recipeId !== undefined || action === 'install'))) {
    return report({ id, ...failed('unsupported') });
  }
  const receipt = journal.claimSetup(id, JSON.stringify([pluginId, revision, action, recipeId]));
  if (receipt) return report(receipt);

  // Package downloads may outlive a normal heartbeat. Stop the installer on
  // denial or loss of contact and require fresh permission before binding.
  const revoked = new AbortController();
  const stop = AbortSignal.any([signal, revoked.signal, AbortSignal.timeout(action === 'install' ? 330000 : 90000)]);
  let pending;
  const timer = setInterval(() => {
    if (!pending && !stop.aborted) pending = authorize().catch(() => revoked.abort()).finally(() => { pending = null; });
  }, 6000);
  let outcome;
  try {
    outcome = await prepare(journal.home, profile, task, recipe, stop, provision);
  } catch (error) {
    outcome = failed(errors.includes(error?.code) ? error.code : 'unavailable');
  } finally {
    clearInterval(timer);
    await pending;
  }
  if (stop.aborted) return;
  const { changes, ...result } = outcome;
  if (changes) await authorize();
  journal.finishSetup(profile, { id, ...result }, changes);
  await report({ id, ...result });
}
