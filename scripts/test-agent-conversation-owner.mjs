import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { ChildThreadWorker } from '../src/agent-server/child-thread-worker.mjs';
import { ZyraAgentServer } from '../src/agent-server/server.mjs';

const project = mkdtempSync(path.join(tmpdir(), 'zyra-owner-lease-'));
const client = { surface: 'desktop', clientId: 'client-1', attachedSessionIds: new Set() };
const parent = { canonicalChatId: 'parent-session', project };
// A legacy fleet transcript has an owner and a run. An independent side chat has no run.
const child = {
  canonicalChatId: 'child-session', agentCreatedBy: parent.canonicalChatId, agentConversationKind: 'thread',
  agentThread: true, agentRunId: 'child-run', project,
};
const sibling = { providerSessionId: 'other-session', agentRunId: 'other-run', cwd: project };
const agent = { providerSessionId: child.canonicalChatId, agentRunId: child.agentRunId, cwd: path.join(project, 'child') };
const agents = { [sibling.agentRunId]: sibling, [agent.agentRunId]: agent };
const requests = [];
const attachments = [];

class OwnerWorker extends EventEmitter {
  isAlive() { return !this.disposed; }
  dispose() { this.disposed = true; }
  async request(type, payload) {
    requests.push(type);
    if (type === 'connect') {
      assert.equal(payload.session, parent.canonicalChatId);
      assert.equal(payload.localThreadId, undefined);
      return { threadId: parent.canonicalChatId, fleet: { agents } };
    }
    assert.equal(type, 'agents.inspectSession');
    assert.equal(payload.agentRunId, child.agentRunId, 'The restored fleet must inspect the requested run');
    assert.equal(client.attachedSessionIds.has(parent.canonicalChatId), false, 'Detach the parent before connecting the child');
    return { threadId: agent.providerSessionId, agentPermissionMode: 'read-only' };
  }
}

const server = new ZyraAgentServer({
  root: project, stateDirectory: path.join(project, 'state'), channel: 'owner-fixture', endpoint: 0,
  createWorker: () => new OwnerWorker(),
  catalog: {
    registerProject: value => value,
    resolveAlias: id => id,
    async find(id) { return [child, parent].find(chat => chat.canonicalChatId === id) || null; },
    recordAttachment(input) { attachments.push([input.canonicalChatId, input.localThreadId]); },
  },
});
server.idleTimeoutMs = 25;
// Observe the real child connect payload before it is translated into a fleet request.
const childRequests = mock.method(ChildThreadWorker.prototype, 'request');
const openChild = () => server.attachSession(client, {
  project, session: child.canonicalChatId, localThreadId: 'local-child', permissionMode: 'read-only',
});
try {
  server.updateMaintenance = {};
  await assert.rejects(openChild(), { code: 'AGENT_SERVER_UPDATE_PENDING' });
  server.updateMaintenance = null;
  server.retiring = true;
  await assert.rejects(openChild(), { code: 'AGENT_SERVER_UPDATE_PENDING' });
  server.retiring = false;
  assert.deepEqual(requests, [], 'Real admission rejects maintenance and retirement before owner restoration');

  child.agentConversationKind = 'subagent';
  await assert.rejects(openChild(), /Open the owning chat/);
  assert.deepEqual(requests, [], 'Supporting workers are not automatically restored as conversations');
  child.agentConversationKind = 'thread';
  parent.deleted = true;
  await assert.rejects(openChild(), /Open the owning chat/);
  assert.deepEqual(requests, [], 'Deleted owners cannot be restored');
  parent.deleted = false;

  const result = await openChild();
  const owner = server.sessions.get(parent.canonicalChatId);
  const view = server.sessions.get(child.canonicalChatId);
  assert.equal(result.canonicalChatId, child.canonicalChatId);
  assert.equal(result.presence.permissionLimit, 'worker-read');
  assert.equal(view.parentOwner, owner);
  assert.equal(view.connectedResult.project, owner.connectedResult.project);
  assert.equal(view.connectedResult.cwd, agent.cwd);
  assert.equal(owner.clients.has(client), false);
  assert.equal(view.clients.has(client), true);
  assert.deepEqual([...client.attachedSessionIds], [child.canonicalChatId]);
  assert.deepEqual(attachments, [[parent.canonicalChatId, undefined], [child.canonicalChatId, 'local-child']]);
  assert.deepEqual(requests, ['connect', 'agents.inspectSession']);
  const [type, input] = childRequests.mock.calls[0].arguments;
  assert.equal(type, 'connect');
  assert.equal(input.permissionMode, 'read-only');
  assert.equal(input.noSession, true);
  assert.equal(input.memoryEnabled, false);

  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(owner.disposed, false, 'An attached completed child must retain its restored owner past the idle deadline');
  assert.equal(view.disposed, false);
  assert.equal(owner.hasBackgroundAgentWork(), false, 'An attached completed child does not count as running background work');
  view.detach(client);
  assert.ok(owner.idleTimer, 'Last child detach rearms owner cleanup');
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(owner.disposed, true, 'The owner can be reclaimed after all child clients detach');
  assert.equal(view.disposed, true);

  delete agents[agent.agentRunId];
  await assert.rejects(openChild(), /Open the owning chat/);
  assert.deepEqual(requests, ['connect', 'agents.inspectSession', 'connect'],
    'A restored owner without this transcript must not route it to a sibling');
  assert.equal(client.attachedSessionIds.size, 0);
} finally {
  childRequests.mock.restore();
  await server.stop('fixture cleanup');
  rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log('Fleet-owned conversation attach: post-restart owner lookup, run routing, read-only scope, idle leases and rejection cases passed');
