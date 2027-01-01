import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openJournal } from '../apps/cli/journal.js';
import { sessionPool } from '../apps/cli/sessions.js';
import { daemon, execute, setup } from '../apps/cli/service.js';
import { createServer } from '../apps/server/index.js';
import { connection } from './http.js';

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
    '-c', 'user.email=test@localhost', ...args], {
    cwd, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ALLOW_PROTOCOL: 'file' },
    encoding: 'utf8', stdio: 'pipe',
  }).trim();
}

function seed(root) {
  const origin = join(root, 'origin.git'), dev = join(root, 'write');
  git(root, 'init', '--bare', '--initial-branch=main', origin);
  git(root, 'clone', origin, dev);
  writeFileSync(join(dev, 'sum.js'), 'export const sum = (a, b) => 0;\n');
  writeFileSync(join(dev, 'sum.test.js'), [
    "import { test, expect } from 'bun:test';",
    "import { sum } from './sum.js';",
    "test('addition regression R-07', () => expect(sum(2, 3)).toBe(5));",
  ].join('\n'));
  git(dev, 'add', 'sum.js', 'sum.test.js');
  git(dev, 'commit', '-m', 'base');
  git(dev, 'push', 'origin', 'HEAD:main');
  for (const mode of ['read', 'test']) git(root, 'clone', origin, mode);
  return { origin, base: git(dev, 'rev-parse', 'HEAD') };
}

for (const variant of ['legacy', 'live', 'restarted', 'checkpoint']) test(
  'real QA failure returns to development with a ' + variant + ' client', async () => {
  const threaded = variant !== 'legacy';
  const checkpoint = variant === 'checkpoint';
  const restart = variant === 'restarted' || checkpoint;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive delivery-')));
  const server = createServer({ home: join(root, 'server'), port: 0, clientPort: 0 });
  const journals = [], pools = [], retained = new Set();
  try {
    const { origin, base } = seed(root);
    const destination = join(root,'ci.git');
    if (checkpoint) {
      git(root,'init','--bare','--initial-branch=main',destination);
      git(join(root,'write'),'remote','add','checks',destination);
    }
    expect(server.clientUrl).not.toBe(server.url);
    const tunnel = connection({ url: server.clientUrl });
    await tunnel.request('board', undefined, 404);
    await tunnel.request('setup', { name: 'client port', password: 'test-password' }, 404);
    const owner = connection(server);
    await owner.request('setup', { name: '负责人', password: 'delivery-test-only' });
    const project = await owner.request('projects', { name: '本机交付' });
    const post = (path, input, status) => owner.project(project, path, input, status);
    const board = () => owner.board(project);

    async function register(mode, name) {
      const { code } = await post('pair', {});
      const workspace = join(root, mode), config = workspace + '.json';
      const trace = workspace + '.trace', answer = workspace + '.reply';
      const harness = { name: 'Scripted ACP', command: process.execPath,
        args: [join(import.meta.dir, 'client-peer.js'), 'delivery', trace, answer, ...(threaded ? ['resumable'] : [])] };
      const check = mode === 'test' ? { name: 'bun test', command: process.execPath, args: ['test'] } : undefined;
      writeFileSync(config, JSON.stringify({ harness, machine: mode === 'write' ? 'Laptop' : 'Desk', git: {
        ...(checkpoint && {branch:'main'}),
        ...(checkpoint && mode==='write' && {publish:{repo:'example/addition',prefix:'ci/',remote:'checks',transport:'local'}}),
        repository: 'addition', remote: 'origin', base, files: ['sum.js'], check,
      } }));
      const journal = openJournal(workspace + '.client');
      journals.push(journal);
      const sessions = threaded ? sessionPool() : undefined;
      if (sessions) pools.push(sessions);
      const endpoint = mode === 'write' ? server : { url: server.clientUrl };
      await setup(journal, { server: endpoint.url, name, code, workspace, config });
      const profile = journal.profile();
      const bot = await post('bots', { name, deviceId: profile.deviceId, instructions: '执行' + name });
      const step = { name, botId: bot.id, botRevision: bot.revision, mode, onFailure: mode === 'write' ? null : 0 };
      async function run(reply, input, sourceId) {
        const { job } = await connection(endpoint, profile.token).client('poll', threaded ? { sessions: true, nativeSessions: true } : {});
        expect(job).toMatchObject({ started: false, git: { mode, base, input, sourceId } });
        if (threaded) expect(job.retainSession).toBe(mode === 'write');
        writeFileSync(answer, reply);
        await execute(journal, profile, job, undefined, sessions);
        const { receipt, last } = journal.status();
        expect(receipt, receipt?.notice).toMatchObject({ id: job.id, status: 'completed' });
        expect(last.acknowledged).toBe(1);
        const messages = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
          .filter(row => row.sessionId === receipt.sessionId);
        const { cwd } = messages.find(row => row.method === 'session/new').params;
        if (threaded && job.retainSession) {
          expect(readdirSync(cwd)).toEqual([]);
          retained.add(cwd);
          // The daemon keeps the cwd, but must discard all stale data before re-checkout.
          if (!sourceId) {
            if (restart) {
              await sessions.close();
              // Simulate a crash between committing the receipt and cleanup.
              mkdirSync(cwd, { mode: 0o700 });
            }
            writeFileSync(join(cwd, 'stale.txt'), 'do not publish');
          } else if (restart) {
            const recovery = readdirSync(dirname(cwd)).find(name => name.startsWith('recovery-'));
            expect(readFileSync(join(dirname(cwd), recovery, 'checkout', 'stale.txt'), 'utf8')).toBe('do not publish');
            const resume = messages.find(row => row.method === 'session/resume');
            expect(resume.params.cwd).toBe(cwd);
            expect(resume.params.sessionId).toBe(receipt.sessionId);
            expect(resume.pid).not.toBe(messages[0].pid);
          }
          expect(messages.filter(row => row.method === 'session/new')).toHaveLength(1);
          expect(messages.filter(row => row.method === 'session/prompt')).toHaveLength(sourceId ? 2 : 1);
        } else expect(existsSync(cwd)).toBe(false);
        const prompt = messages.findLast(row => row.method === 'session/prompt').params.prompt[0].text;
        return { id: job.id, prompt, ...receipt.git };
      }
      return { step, run, journal, profile };
    }

    const dev = await register('write', '开发');
    const review = checkpoint ? null : await register('read', 'Review');
    const qa = await register('test', 'QA');
    let github;
    if(checkpoint){
      const resource={name:'加法',branch:'main',base,alias:'addition',deviceIds:[dev.profile.deviceId,qa.profile.deviceId],revision:0}
      await post('repositories',{...resource,operationId:'resource'})
      await post('repositories',{...resource,operationId:'stale'},409)
      github=await post('connections',{operationId:'github',action:'create',kind:'github',name:'加法检查',
        repo:'example/addition',alias:'addition',prefix:'ci/',workflow:'.github/workflows/ci.yml'})
    }
    const flow = await post('workflows', { operationId: 'plan', name: '研发', maxReworks: checkpoint ? 2 : 1,
      steps: checkpoint ? [{ ...dev.step, reviewRequired: true }, qa.step] : [dev.step, review.step, qa.step] });
    const parent = await post('tickets', { operationId: 'ticket', title: '实现加法', acceptance: '加法用例通过' });
    const leader = checkpoint ? await delegateGit({root,server,post,flow,parent,journals,pools}) : null;
    const ticket = checkpoint ? (await board()).tickets.find(t=>t.parentId===parent.id) : parent;
    const path = 'tickets/' + ticket.id + '/';
    const { workflow } = checkpoint ? (await board()).assignments.find(a=>a.id===ticket.assignmentId) :
      await post(path + 'dispatch', { operationId: 'dispatch', version: ticket.version,
        workflowId: flow.id, workflowRevision: flow.revision });

    const checks = [];
    let input = base, sourceId = null;
    for (const [before, after, exitCode] of [['0', 'a - b', 1], ['a - b', 'a + b', 0]]) {
      const edit = { path: 'sum.js', before, after };
      const update = await dev.run(JSON.stringify({ summary: '已修改加法', edits: [edit] }), input, sourceId);
      expect(update.prompt).toContain('=> ' + before + ';');
      if (sourceId) expect(update.prompt).toContain('addition regression R-07');
      expect(update.ref).toBe('refs/heads/dubhive/' + workflow.runId + '/' + update.id);
      expect(git(origin, 'rev-parse', update.ref + '^')).toBe(input);
      expect(git(origin, 'show', update.ref + ':sum.js')).toContain('=> ' + after + ';');
      input = update.head;
      sourceId = update.id;
      if (review) {
        const inspection = await review.run('只读审查完成', input, sourceId);
        expect(inspection.prompt).toContain('=> ' + after + ';');
      } else {
        const pending = await board();
        expect(pending.assignments.at(-1)).toMatchObject({ id: sourceId, pendingReview: true, git: { head: input } });
        await post(path + 'review', { operationId: 'approve-' + sourceId, assignmentId: sourceId,
          stageTarget:{lane:'step:QA',index:1},version: pending.tickets.find(t=>t.id===ticket.id).version, decision: 'approve', note: '核对提交 ' + input });
      }
      // The same positive response must not mask the first non-zero exit.
      const result = await qa.run('核对通过', input, sourceId);
      expect(result.check).toMatchObject({ name: 'bun test', exitCode });
      expect(result.check.output).toContain(exitCode ? '1 fail' : '1 pass');
      checks.push({ revision: checks.length + 1, assignmentId: result.id, head: input, exitCode });
      expect(result.prompt).toContain(JSON.stringify(result.check));
      const { assignments, tickets } = await board();
      const item=tickets.find(t=>t.id===ticket.id);
      const current = assignments.find(a => a.id === result.id);
      expect(current.git).toMatchObject({ input, head: input, check: result.check });
      if (exitCode) {
        expect(current).toMatchObject({ status: 'returned', outcome: 'fail', returnTo: 0 });
        expect(assignments.at(-1)).toMatchObject({ status: 'queued', workflow: { index: 0, reworks: 1 } });
        await post(path + 'review', { operationId: 'early', version: item.version, decision: 'accept', note: '' }, 409);
      } else {
        expect(current).toMatchObject({ status: 'review', outcome: 'pass' });
        expect(item.status).toBe('review');
        if(checkpoint){
          const wait = {ticketId:ticket.id,version:item.version,deadline:new Date(Date.now()+3600000).toISOString(),
            kind:'ci',ciMode:'repair',sha:input,instruction:'修复检查',connectionId:github.id,publishRevision:1}
          await post('automations',{...wait,publishRevision:2,operationId:'stale-rule'},409)
          const rule=await post('automations',{...wait,operationId:'rule'})
          const client=connection(server,dev.profile.token).client
          const poll=async()=> (await client('poll',{canPublish:true,sessions:true,nativeSessions:true})).publication
          const offer=await poll()
          expect(offer).toMatchObject({sha:input,ruleId:rule.id,branch:'ci/'+workflow.runId})
          expect(await poll()).toEqual(offer)
          const other=connection({url:server.clientUrl},qa.profile.token).client
          expect((await other('poll',{canPublish:true})).publication).toBeUndefined()
          await other('publication',{...offer,status:'published'},409)
          await client('publication',{...offer,status:'failed'})
          expect(await poll()).toBeUndefined()
          const failed=(await board()).automations.find(r=>r.id===rule.id)
          await post('repositories/retry',{operationId:'retry',revision:failed.revision,ruleId:rule.id})
          const stop=new AbortController()
          await daemon(dev.journal,dev.profile,stop.signal,{wait:async()=>stop.abort()})
          expect(git(destination,'rev-parse',offer.branch)).toBe(input)
          expect(await poll()).toBeUndefined()
          expect((await board()).automations.find(r=>r.id===rule.id).publication.status).toBe('published')
          await post(path+'review',{operationId:'before-green',version:item.version,decision:'accept'},409)
          await connection(server,github.token).request('links/'+github.id,{eventId:'github:1:1',repo:offer.repo,
            branch:offer.branch,workflow:'.github/workflows/ci.yml',sha:input,status:'success'})
        }
        await post(path + 'review', { operationId: 'accept', assignmentId:result.id, stageTarget:{lane:'accepted'}, version: item.version, decision: 'accept', note: '核验通过' });
      }
    }

    if (leader) {
      const summary=await leader.run('合并前请确认测试报告。');
      expect(summary.receipt.sessionId).toBe(leader.initial.receipt.sessionId);
      expect(summary.job.thread.previousId).toBe(leader.initial.job.id);
      expect(summary.job.prompt).toContain(input);
      expect(summary.job.prompt).toContain('bun test');
      const pending=(await board()).tickets.find(t=>t.id===parent.id);
      expect(pending.status).toBe('review');
      await post('tickets/'+parent.id+'/review',{operationId:'parent-accept',version:pending.version,
        assignmentId:pending.assignmentId,decision:'accept',note:'核验完成'});
    }
    const state = await board();
    const final={...state,assignments:state.assignments.filter(a=>a.ticketId===ticket.id)};
    expect(final.tickets.every(t=>t.status==='accepted')).toBe(true);
    expect(final.artifacts.filter(file => file.kind === 'check')).toMatchObject(checks);
    if (threaded) {
      const [first, repair] = final.assignments.filter(a => a.git.mode === 'write');
      expect(first.sessionMode).toBe('new');
      expect(repair).toMatchObject({ sessionMode: restart ? 'loaded' : 'resumed', resumable: true, thread: { id: first.id, previousId: first.id } });
      expect(git(origin, 'ls-tree', '-r', '--name-only', input)).not.toContain('stale.txt');
      expect(final.assignments.every(a => !a.sessionId)).toBe(true);
    }
    const machines = checkpoint ? ['Laptop', 'Desk'] : ['Laptop', 'Desk', 'Desk'];
    const submitted = checkpoint ? ['handed_off'] : ['handed_off', 'handed_off'];
    expect(final.assignments.map(a => a.machine)).toEqual([...machines, ...machines]);
    expect(final.assignments.map(row => row.status)).toEqual([...submitted, 'returned', ...submitted, 'accepted']);
    expect(JSON.stringify(final)).not.toContain(root);
    expect(git(origin, 'rev-parse', 'main')).toBe(base);
    for (const mode of ['write', 'read', 'test']) {
      expect(git(join(root, mode), 'status', '--porcelain')).toBe('');
      expect(git(join(root, mode), 'rev-parse', 'HEAD')).toBe(base);
    }
  } finally {
    await Promise.all(pools.map(pool => pool.close()));
    for (const journal of journals) journal.close();
    await server.stop();
    rmSync(root, { recursive: true, force: true });
    expect([...retained].some(cwd => existsSync(cwd))).toBe(false);
  }
}, variant === 'checkpoint' ? 45000 : 20000);

// Exercise one project end to end. The leader has a non-Git Client, with a
// single, explicitly approved Git flow available in addition to the roster.
async function delegateGit({root,server,post,flow,parent,journals,pools}){
  const workspace=join(root,'lead'), config=workspace+'.json', reply=workspace+'.reply';
  mkdirSync(workspace);
  writeFileSync(config,JSON.stringify({harness:{name:'Scripted ACP',command:process.execPath,
    args:[join(import.meta.dir,'client-peer.js'),'delivery',workspace+'.trace',reply,'resumable']}}));
  const journal=openJournal(workspace+'.client'), sessions=sessionPool();
  pools.push(sessions);
  journals.push(journal);
  await setup(journal,{server:server.clientUrl,name:'队长',code:(await post('pair',{})).code,workspace,config});
  const profile=journal.profile();
  const member=async name=>{
    const bot=await post('bots',{name,deviceId:profile.deviceId,instructions:name});
    return {botId:bot.id,botRevision:bot.revision};
  };
  const squad=await post('collaboration/squads',{operationId:'team',name:'研发小队',leader:await member('队长'),
    members:[{...await member('撰稿人'),role:'文档'}]});
  const args={ticketId:parent.id,version:parent.version,squadId:squad.id,squadRevision:1,autonomous:true,confirm:true};
  const gitWorkflow={workflowId:flow.id,workflowRevision:flow.revision};
  await post('collaboration/assign',{...args,operationId:'stale-delegation',gitWorkflow:{...gitWorkflow,workflowRevision:99}},409);
  await post('collaboration/assign',{...args,operationId:'delegate',gitWorkflow});
  async function run(answer) {
    const {job}=await connection({url:server.clientUrl},profile.token).client('poll',{sessions:true,nativeSessions:true});
    expect(job?.thread.ticketId).toBe(parent.id);
    writeFileSync(reply,answer);
    await execute(journal,profile,job,undefined,sessions);
    const {receipt}=journal.status();
    expect(receipt.status).toBe('completed');
    return {job,receipt};
  }
  const initial=await run(JSON.stringify({tasks:[{workflowId:flow.id,title:'修复加法',acceptance:'通过回归测试'}]}));
  expect(initial.job.prompt).toContain(flow.id);
  return {run,initial};
}
