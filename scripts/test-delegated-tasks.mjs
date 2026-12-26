import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { WorktreeManager } from '../src/agents/runtime/worktree-manager.mjs';
import { WorkspaceGuard } from '../src/agents/runtime/workspace-guard.mjs';
import { ChildSessionHost } from '../src/agents/runtime/child-session-host.mjs';
import { mkdtemp, realpath, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { AgentFleetController } from '../src/agents/runtime/fleet-controller.mjs';
import { createFleetTools } from '../src/agents/tools.mjs';

// Windows runners may expose TEMP as an 8.3 alias. Worktree ownership requires the real path.
const project = await mkdtemp(path.join(await realpath(os.tmpdir()), 'zyra-delegation-'));
const model = { provider:'fixture', id:'inherited', reasoning:true };
const settings = { project, rootSession: { model, thinkingLevel:'high' }, rootSessionId:'root', fleetId:'test',
  modelCatalog: [{ model, ...model, key:'fixture/inherited', eligible:true, authenticated:true, availability:'available',
    rejectionReasons:[], contextWindow:256000, toolUse:true }],
  readRoleModels: () => ({}), getPermissionMode: () => 'edits-only', authorizeChild: async () => {} };
let release;
const gate = new Promise(resolve => { release = resolve; });
const starts = [];
const disposed = [];
const runner = { async run(run, options) {
  starts.push(run);
  const host = { dispose() { disposed.push(run.agentRunId); }, async send() { return { mode:'follow-up', text:'Done', usage:{} }; } };
  await options.onLinked({ host, sessionId:run.agentRunId, sessionFile:'fixture-transcript' });
  if (run.goal.startsWith('Hold')) await gate;
  return { host, text: run.goal.startsWith('Blocked') ? 'Blocked: no editable workspace.' : 'Verified.',
    sessionId:run.agentRunId, sessionFile:'fixture-transcript', usage:{} };
} };
const fleet = await new AgentFleetController({ ...settings, runner, residentLimit:1, residentIdleMs:100 }).initialize();
const [agent] = createFleetTools({ controller:fleet });
const call = async args => JSON.parse((await agent.execute('test', args)).content[0].text);
try {
  const a = await call({ action:'spawn', task:'Hold first', name:'Writer A' });
  const b = await call({ action:'spawn', task:'Hold second', type:'worker', label:'Writer B' });
  assert.equal(a.label,'Writer A');
  assert.equal(b.label,'Writer B');
  await assert.rejects(fleet.wait(a.agentRunId,{ timeoutMs:15 }), /Timed out/);
  assert.equal(fleet.waiters.has(a.agentRunId), false);
  for (let n = 0; starts.length < 2 && n < 100; ++n) await new Promise(resolve => setTimeout(resolve,10));
  assert.equal(starts.length,2);
  for (const run of starts) {
    assert.equal(run.selectedModel, 'fixture/inherited');
    assert.equal(run.effort,'high');
    assert.equal(run.permissionMode,'writer');
    for (const tool of ['write','edit','bash']) assert.ok(run.tools.includes(tool),tool);
    assert.deepEqual(run.writeScope,['.']);
    assert.ok(run.maxTurns > 12);
    assert.equal(run.maxTokens, undefined, 'ordinary delegation does not impose a cumulative token cutoff');
  }
  release();
  await Promise.all([a,b].map(x => fleet.wait(x.agentRunId)));
  assert.ok(fleet.completedHosts.size <= 1);
  const original = a.agentRunId;
  const cold = disposed[0];
  assert.ok(cold);
  const firstGoal = fleet.status(cold).goal;
  const details = (await agent.execute('label',{ action:'status', agentRunId:cold })).details.agentIdentity;
  assert.equal(details.agentRunId,cold);
  assert.equal(details.label,fleet.status(cold).label);
  assert.equal(details.originalGoal,firstGoal);
  await call({action:'followup',agentRunId:cold,task:'Additional work'});
  assert.equal((await fleet.wait(cold)).attempt,2);
  assert.equal(fleet.status(cold).originalGoal, firstGoal);
  assert.equal(fleet.status(cold).goal, 'Additional work');
  assert.equal(fleet.status(original).label,'Writer A');
  const count = Object.keys(fleet.snapshot().agents).length;
  await assert.rejects(call({action:'spawn',task:'No tools',permissionMode:'writer',writeScope:['.'], tools:['read']}), /edit|write tool/i);
  assert.equal(Object.keys(fleet.snapshot().agents).length,count);
  const read = await call({action:'spawn',task:'Inspect buttons',type:'explorer',task_name:'Button review'});
  const readRun = await fleet.wait(read.agentRunId);
  assert.equal(readRun.label,'Button review');
  assert.equal(readRun.permissionMode,'read-only');
  assert.ok(!readRun.tools.some(tool => ['write','bash','edit'].includes(tool)));
  const limited = await call({action:'spawn',prompt:'Scoped edit',permissionMode:'writer',writeScope:['src']});
  const legacy = await fleet.wait(limited.agentRunId);
  assert.ok(legacy.tools.includes('edit') && !legacy.tools.includes('bash'));
  const blocked = await call({action:'spawn',task:'Blocked by scope'});
  const result = await fleet.wait(blocked.agentRunId);
  assert.notEqual(result.status,'completed');
  assert.equal(result.error.code,'CHILD_BLOCKED');
  await new Promise(resolve => setTimeout(resolve,180));
  assert.equal(fleet.completedHosts.size,0);
  const locks = new WorkspaceGuard({project});
  const lock = await locks.acquire('a', ['source.txt']);
  const other = await locks.acquire('b', ['other.txt'], {wait:false});
  const controller = new AbortController();
  const cancelled = locks.acquire('c',['source.txt'],{signal:controller.signal});
  for (let i=0; i<20 && !locks.waiters.size; ++i) await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(locks.waiters.size,1);
  controller.abort();
  await assert.rejects(cancelled,/cancelled/);
  assert.equal(locks.waiters.size,0);
  const pending = locks.acquire('d',['source.txt']);
  lock.release();
  (await pending).release();
  other.release();
  for (const maxTokens of [undefined, 1_000_000]) {
    let emit, aborted = false;
    const live = [], reminders = [];
    const session = {
      messages: [], isStreaming:true, subscribe(fn) { emit = fn; }, abort() { aborted = true; },
      async sendCustomMessage(message) { reminders.push(message.content); },
      async prompt() {
        for (let i = 1; i <= 12; ++i) {
          emit({type:'turn_start'});
          if (aborted) return;
          const message = {role:'assistant', timestamp:i, stopReason:i === 12 ? 'stop' : 'toolUse', content:`step ${i}`,
            usage:{input:9000,output:1000,cacheRead:90000,totalTokens:100000}};
          session.messages.push(message);
          emit({type:'message_end',message});
          emit({type:'turn_end',message});
        }
      }
    };
    const host = new ChildSessionHost({factory:{create:async()=>({session})},maxTurns:12,maxTokens,onUsage:usage=>live.push(usage.requests)});
    await host.open();
    if (maxTokens) {
      await assert.rejects(host.run('bounded'), {code:'CHILD_MAX_TOKENS'});
      assert.equal(session.messages.length,10);
    } else {
      const result = await host.run('ordinary');
      assert.equal(result.usage.totalTokens,1_200_000);
      assert.equal(result.text,'step 12');
      assert.equal(reminders.length,1);
      assert.match(reminders[0], /Partial:/);
    }
    assert.equal(live.length,session.messages.length);
    host.dispose();
  }
  for (const budget of ['stallMs','timeoutMs']) {
    let rejectPrompt;
    const session = { messages:[], subscribe:()=>()=>{}, prompt:()=>new Promise((_,reject)=>{rejectPrompt=reject;}),
      abort:()=>rejectPrompt(new Error('aborted')), dispose:()=>{} };
    const host = new ChildSessionHost({ [budget]:20, factory:{ create:async()=>({session}) } });
    await host.open();
    const timeout = setTimeout(()=>rejectPrompt(new Error('unexpected timeout')),2000);
    try { await assert.rejects(host.run('test'), {code:budget === 'stallMs'?'CHILD_STALLED':'CHILD_DEADLINE'}); }
    finally { clearTimeout(timeout); host.dispose(); }
  }
  const git = (cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgSign=false',...args],{cwd,windowsHide:true,stdio:'pipe'});
  git(project,'init');
  await writeFile(path.join(project,'.gitignore'),'ignored.txt\n.zyra/\n');
  git(project,'add','.gitignore');
  git(project,'commit','-m','fixture');
  const manager = new WorktreeManager({project});
  const clean = await manager.create('clean');
  assert.equal((await manager.inspect('clean')).dirty,false);
  const unverified = new WorktreeManager({project});
  unverified.restore([{ ...clean, ownership:'wrong-owner' }]);
  assert.equal((await unverified.finish('clean')).status,'retained','A clean worktree still requires verified ownership');
  assert.equal((await manager.finish('clean')).status,'removed');
  await assert.rejects(readFile(path.join(clean.directory,'.gitignore')), {code:'ENOENT'});
  await manager.create('clean');
  assert.equal((await manager.finish('clean')).status,'removed');
  for (const name of ['untracked.txt','ignored.txt','committed.txt','.gitignore']) {
    const {directory} = await manager.create(name);
    const file = path.join(directory,name);
    await writeFile(file,'keep');
    if (name === 'committed.txt') { git(directory,'add',name); git(directory,'commit','-m','work'); }
    const record = await manager.finish(name);
    assert.equal(record.status,'retained');
    const restored = new WorktreeManager({project});
    restored.restore([record]);
    assert.equal((await restored.create(name)).directory,directory);
    assert.equal(await readFile(file,'utf8'),'keep');
  }
  console.log('Worktree preservation, pressure limits, writer contention and cancellation passed.');
  console.log('Delegation defaults, inherited models, parallel work, metadata, budgets, waits, eviction and cold follow-up passed.');
} finally {
  release();
  await fleet.dispose();
  await rm(project,{recursive:true,force:true});
}
