import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Exercise the real SDK defaults. A default prompt is smaller than the set
// of registered tools, while an explicit allowlist must stay restrictive.
const root = await mkdtemp(path.join(tmpdir(), 'zyra-parent-tools-'));
const project = path.join(root, 'project');
const home = path.join(root, 'home');
await mkdir(project);
await mkdir(home);
Object.assign(process.env, { HOME:home, USERPROFILE:home, ZYRA_CALLER_CWD:project, ZYRA_ROOT:process.cwd(),
  ZYRA_DATA_ROOT:path.join(root, 'data'), ZYRA_MEMORY_BACKGROUND:'0' });
globalThis.fetch = async () => { throw new Error('Offline fixture'); };
const { createZyraSession } = await import('../src/zyra-sdk.mjs');
const create = options => createZyraSession({
  project, sessions:path.join(root, 'chats'), noSession:true, enableFleet:true, persistStartupPreferences:false,
  skipGuide:true, skipMemoryInjection:true, skipMemoryStartup:true, skipModelAvailability:true, skipProfileInjection:true,
  skipProjectMemory:true, getPermissionMode:()=> 'approval-required', permissionRequest:async ()=>'deny', ...options
});

try {
  await writeFile(path.join(project,'sample.txt'),'Search fixture');
  for (const options of [{}, {excludeTools:['grep']}, {tools:['read','bash','agent']}]) {
    const runtime = await create(options);
    try {
      const fleet = runtime.fleet;
      const denied = fleet.unavailableParentTools();
      if (options.tools) {
        for (const tool of ['find','grep','ls','edit','write']) assert.ok(denied.includes(tool),tool);
      } else if (options.excludeTools) {
        assert.ok(denied.includes('grep'));
      } else {
        for (const tool of ['find','grep','ls','edit','write','read','bash']) assert.ok(!denied.includes(tool),tool);
        const reader = await fleet.sessionFactory.create({ agentRunId:'explorer', noSession:true,
          tools:['read','ls','find','grep'], readScope:['.'], permissionMode:'read-only', label:'Workspace search' });
        try {
          const ls = reader.session.getToolDefinition('ls');
          assert.ok(ls);
          assert.equal(reader.session.getActiveToolNames().includes('bash'),false);
          const output = await ls.execute('list',{path:'.'});
          assert.match(output.content[0].text,/sample\.txt/);
          await assert.rejects(ls.execute('outside',{path:'..'}),/outside/);
          runtime.session.setActiveToolsByName(['agent']);
          await assert.rejects(ls.execute('revoked',{path:'.'}),/unavailable/);
        } finally { await reader.session.dispose(); }
      }
    } finally {
      await runtime.fleet.dispose();
      await runtime.session.dispose();
    }
  }
  console.log('Parent defaults, scoped explorer search, revocation and explicit tool restrictions passed.');
} finally {
  if (path.dirname(root) === tmpdir() && path.basename(root).startsWith('zyra-parent-tools-')) {
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
