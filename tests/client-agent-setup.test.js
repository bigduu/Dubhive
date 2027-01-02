import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentRecipes } from '../packages/agent-plugins/recipes.js';
import { WORKSPACE_ID } from '../packages/resource-wire.js';
import { allowsAgentSetup, runAgentSetup } from '../apps/cli/agent-setup.js';
import { openJournal } from '../apps/cli/journal.js';
import { externalLauncher, inventory, scan } from '../apps/cli/local.js';
import { daemon } from '../apps/cli/service.js';

const recipe = agentRecipes.find(r => r.pluginId === 'x-qwen-code');
const request = () => ({ id:randomUUID(), pluginId:recipe.pluginId, action:'install', revision:2, recipeId:recipe.id });
const confirmed = () => ({ ok:true });

function fixture(extra = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-setup-')));
  const workspace = join(home, 'workspace'), trace = join(home, 'trace');
  mkdirSync(workspace);
  const harness = { id:'bamboo', name:'Bamboo', status:'missing', supportsMcp:false };
  const profile = { workspace:{real:workspace}, projectId:WORKSPACE_ID, agentSetup:true, mcp:[], skills:[],
    harness, harnesses:[harness], defaultHarnessId:harness.id, ...extra };
  const journal = openJournal(home);
  journal.register(profile);
  const entry = { manifest:recipe.manifest, command:process.execPath,
    args:[join(import.meta.dir, 'client-peer.js'), 'delivery', trace] };
  return { home, journal, profile, entry, signal:new AbortController().signal,
    calls:() => readFileSync(trace,'utf8').trim().split('\n').map(line => JSON.parse(line).method),
    [Symbol.dispose]() { this.journal.close(); rmSync(home,{recursive:true,force:true}); } };
}

test('only enrolled workspace discovery profiles can accept setup requests', async () => {
  using f = fixture();
  expect(allowsAgentSetup(f.profile)).toBe(true);
  let calls = 0;
  for (const change of [{ agentSetup:undefined }, { agentSetup:false }, { projectId:randomUUID() },
    { externalOnly:true }, { harnesses:undefined }]) {
    await runAgentSetup(f.journal, { ...f.profile, ...change }, request(), f.signal, () => calls++, () => calls++);
  }
  expect(calls).toBe(0);
  for (const change of [{ recipeId:'elsewhere' }, { pluginId:'x-other' }, { recipeId:undefined },
    { command:'qwen' }, { env:{} }, { args:[] }, { path:'/bin' }, { url:'http://localhost' }, { revision:0 }]) {
    const task = { ...request(), ...change };
    const reports = [];
    await runAgentSetup(f.journal, f.profile, task, f.signal, body => { reports.push(body); return confirmed(); }, () => calls++);
    expect(reports.at(-1)).toEqual({ id:task.id, status:'failed', code:'unsupported' });
  }
  expect(calls).toBe(0);
});

test('local CLI consent is profile-specific and cannot widen a narrow launcher', () => {
  using f = fixture({agentSetup:undefined});
  const toggle = flag => {
    f.journal.close();
    const result = Bun.spawnSync([process.execPath, 'apps/cli/index.js', 'harnesses', flag], {
      env:{...process.env, DUBHIVE_CLIENT_HOME:f.home},
    });
    f.journal = openJournal(f.home);
    return result.exitCode;
  };
  expect(toggle('--agent-setup')).toBe(0);
  expect(allowsAgentSetup(f.journal.profile())).toBe(true);
  expect(toggle('--no-agent-setup')).toBe(0);
  expect(allowsAgentSetup(f.journal.profile())).toBe(false);
  f.journal.updateHarnesses(f.profile, { externalOnly:true, agentSetup:false });
  expect(toggle('--agent-setup')).toBe(1);
  expect(f.journal.profile().agentSetup).toBe(false);
});

test('registration and receipt commit together after reauthorization, without prompts or duplicate installation', async () => {
  using f = fixture();
  const task = request(), reports = [];
  const before = structuredClone(f.profile.harness);
  let attempts = 0;
  const provision = () => { attempts++; return f.entry; };
  const report = body => {
    reports.push(body);
    if (body.status === 'ready') throw new Error('lost response');
    return confirmed();
  };
  await expect(runAgentSetup(f.journal, f.profile, task, f.signal, report, provision)).rejects.toThrow(/lost response/);
  expect(reports).toEqual(['running','running','ready'].map(status => ({id:task.id,status})));
  expect(f.profile.harness).toEqual(before);
  expect(f.profile.defaultHarnessId).toBe(before.id);
  expect(f.calls()).toEqual(['initialize']);
  f.journal.close();
  f.journal = openJournal(f.home);
  const profile = f.journal.profile();
  expect(profile.plugins).toHaveLength(1);
  expect(inventory(profile).harnesses.at(-1)).toMatchObject({ id:task.pluginId, status:'ready' });
  expect(JSON.stringify(inventory(profile))).not.toContain(f.home);
  // The test launcher cannot pass a real managed-package integrity check.
  const refreshed = await scan(profile, {home:f.home,path:'',systemDirs:[]});
  expect(refreshed.harnesses.at(-1).status).toBe('unavailable');
  expect(f.calls()).toEqual(['initialize']);
  for (const revision of [2,3]) {
    await runAgentSetup(f.journal, profile, { ...task, revision }, f.signal,
      body => { reports.push(body); return confirmed(); }, provision);
    expect(reports.at(-1)).toEqual(revision === 2 ? {id:task.id,status:'ready'} : {id:task.id,status:'failed',code:'conflict'});
  }
  expect(attempts).toBe(1);
  const detect = { ...request(), action:'detect' };
  await runAgentSetup(f.journal, profile, detect, f.signal, body => { reports.push(body); return confirmed(); });
  expect(reports.at(-1)).toEqual({id:detect.id,status:'failed',code:'conflict'});
  expect(f.journal.profile().harnesses.at(-1).status).toBe('unavailable');
});

test('denial before launch or commit prevents binding and interrupted tasks cannot reinstall', async () => {
  using f = fixture();
  const task = request();
  let attempts = 0;
  const provision = () => { attempts++; return f.entry; };
  for (const deny of [1,2]) {
    let count = 0;
    await expect(runAgentSetup(f.journal, f.profile, task, f.signal,
      () => ({ok:++count !== deny}), provision)).rejects.toThrow();
    expect(attempts).toBe(deny-1);
    expect(f.journal.profile().plugins).toBeUndefined();
  }
  const reports = [];
  await runAgentSetup(f.journal, f.profile, task, f.signal, body => { reports.push(body); return confirmed(); }, provision);
  expect(reports.at(-1)).toEqual({id:task.id,status:'failed',code:'offline'});
  expect(attempts).toBe(1);
});

test('only approved error codes leave the Client and installer output must match the shipped manifest', async () => {
  using f = fixture();
  for (const [code, provision] of [
    ['unavailable', () => { throw Object.assign(new Error(f.home),{code:'secret'}); }],
    ['missing_dependency', () => { throw Object.assign(new Error(f.home),{code:'missing_dependency'}); }],
    ['conflict', () => ({ ...f.entry, manifest:{ ...recipe.manifest, name:'wrong' } })],
    [null, () => null],
  ]) {
    const task = { ...request(), action:'detect' }, reports = [];
    await runAgentSetup(f.journal, f.profile, task, f.signal, body => { reports.push(body); return confirmed(); }, provision);
    expect(reports.at(-1)).toEqual(code ? { id:task.id, status:'failed', code } : { id:task.id, status:'missing' });
    expect(f.journal.profile().plugins).toBeUndefined();
  }
});

test('idle poll probes a preconfigured plugin only and sends the public inventory on the next poll', async () => {
  using f = fixture();
  const task = { id:randomUUID(), action:'detect', pluginId:'x-local', revision:1 };
  const plugin = externalLauncher({ ...f.entry, manifest:{ ...recipe.manifest, id:task.pluginId, name:'Local' } });
  const polls = [], reports = [];
  const server = Bun.serve({ hostname:'127.0.0.1', port:0, async fetch(req) {
    const body = await req.json();
    if (req.url.endsWith('/poll')) {
      polls.push(body);
      return Response.json({job:null, setupTask:polls.length === 1 ? task : null});
    }
    reports.push(body);
    return Response.json({ok:true});
  } });
  try {
    const controller = new AbortController();
    f.journal.updateHarnesses(f.profile,{server:server.url.origin,plugins:[plugin]});
    await daemon(f.journal, f.profile, controller.signal, {
      wait() { if (polls.length >= 2) controller.abort(); },
    });
    expect(reports.map(row => row.status)).toEqual(['running','running','ready']);
    expect(polls[0].agentSetup).toBe(true);
    expect(polls[0].harnesses).toHaveLength(1);
    expect(polls[1].harnesses.at(-1)).toMatchObject({id:task.pluginId,status:'ready'});
    expect(JSON.stringify([polls,reports])).not.toContain(f.home);
    expect(f.calls()).toEqual(['initialize']);
    expect(f.profile.plugins).toEqual([plugin]);
  } finally { server.stop(true); }
});
