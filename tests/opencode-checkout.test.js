import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inspectRepository, openCheckout } from '../apps/cli/opencode-checkout.js';

function git(cwd, ...args) {
  return execFileSync('git', ['-c','core.hooksPath=/dev/null','-c','user.name=Test',
    '-c','user.email=test@localhost', ...args], {
    cwd, encoding:'utf8', stdio:'pipe',
    env:{ PATH:process.env.PATH, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1' },
  }).trim();
}

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'opencode project-')));
  const root = join(home,'repo'), cwd = join(home,'checkout');
  mkdirSync(root);
  git(root,'init','--quiet','--template=');
  git(root,'commit','--allow-empty','-m','project');
  writeFileSync(join(root,'readme'),'pinned');
  git(root,'add','readme');
  git(root,'commit','-m','content');
  return { root, home, cwd, [Symbol.dispose]() { rmSync(home,{ recursive:true,force:true }); } };
}

test('OpenCode gets isolated Git history and resumes only in the original checkout', async () => {
  using f = fixture();
  const { root, home, cwd } = f;
  git(root,'remote','add','origin',join(home,'unused.git'));
  writeFileSync(join(root,'.env'),'private');
  writeFileSync(join(root,'readme'),'newer');
  const repo = await inspectRepository(root);
  assert.equal(await openCheckout(repo,cwd,false), cwd);
  assert.equal(git(cwd,'log','--format=%H'), git(root,'log','--format=%H'));
  assert.equal(git(cwd,'remote'),'');
  assert(!existsSync(join(cwd,'.git','FETCH_HEAD')));
  assert(!existsSync(join(cwd,'.env')));
  assert.equal(readFileSync(join(cwd,'readme'),'utf8'),'pinned');
  writeFileSync(join(cwd,'readme'),'unfinished work');
  await assert.rejects(openCheckout(repo,cwd,false));
  await assert.rejects(openCheckout({...repo,commit:'0'.repeat(40)},cwd,true));
  assert.equal(await openCheckout(repo,cwd,true),cwd);
  assert.equal(readFileSync(join(cwd,'readme'),'utf8'),'unfinished work');
  assert.equal(readFileSync(join(root,'readme'),'utf8'),'newer');
  const other = join(home,'copy');
  git(home,'clone','--no-local',root,other);
  await assert.rejects(openCheckout(await inspectRepository(other),cwd,true));
  const saved = join(home,'saved');
  renameSync(cwd,saved);
  mkdirSync(cwd,{mode:0o700});
  renameSync(join(saved,'.git'),join(cwd,'.git'));
  await assert.rejects(openCheckout(repo,cwd,true));
  assert.equal(readFileSync(join(saved,'readme'),'utf8'),'unfinished work');
},30000);

test('OpenCode refuses unsafe sources, redirected checkouts and changed repository grants', async () => {
  using f = fixture();
  const { root, home, cwd } = f;
  const repo = await inspectRepository(root);
  await assert.rejects(inspectRepository('.'));
  await assert.rejects(inspectRepository(join(root,'.git')));
  symlinkSync(root,join(home,'alias'));
  await assert.rejects(inspectRepository(join(home,'alias')));
  const alternate = join(root,'.git','objects','info','alternates');
  mkdirSync(dirname(alternate), {recursive:true});
  writeFileSync(alternate,home);
  await assert.rejects(inspectRepository(root));
  rmSync(alternate);
  git(root,'config','remote.origin.promisor','true');
  await assert.rejects(inspectRepository(root));
  git(root,'config','--unset','remote.origin.promisor');
  await openCheckout(repo,cwd,false);
  git(cwd,'remote','add','origin',root);
  await assert.rejects(openCheckout(repo,cwd,true));
  symlinkSync('readme',join(root,'bad-link'));
  git(root,'add','bad-link');
  git(root,'commit','-m','changed');
  await assert.rejects(openCheckout(repo,join(home,'changed'),false));
  await assert.rejects(openCheckout(await inspectRepository(root),join(home,'bad'),false));
  assert(!existsSync(join(home,'bad','bad-link')));
},30000);
