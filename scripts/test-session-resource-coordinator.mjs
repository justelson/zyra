import assert from 'node:assert/strict';
import { SessionResourceCoordinator } from '../src/agent-server/session-resource-coordinator.mjs';
import { SessionWorkerPool } from '../src/agent-server/session-worker-pool.mjs';

const sessions = new Map();
const server = { sessions, externalTools: { sessions: new Map() }, threads: { starting: new Map() }, canonicalMessageQueues: new Map(), appRequests: new Map(), desktopWorkspaceRequests: new Map(), memoryQueue: {}, removeSession: session => sessions.delete(session.key) };
let free = 50;
const coordinator = new SessionResourceCoordinator(server, { free: () => free, total: () => 100, residentTarget: 3 });
const pool = server.sessionWorkerPool = new SessionWorkerPool('.', () => ({ request: async () => ({}), dispose() { this.disposed = true; }, isAlive: () => true }), () => !coordinator.underPressure());
function add(key, overrides = {}) {
  const session = { key, connectedResult: {}, idleTimer: {}, canIdle: () => true, hasBackgroundWork: () => false, worker: {}, queueState: { steering: [], followUp: [] }, dispose() { this.disposed = true; }, ...overrides };
  for (const prop of ['pendingUserInputRequestIds','userInputContinuationWaiters','controlOwners','pendingAttentionEvents','pendingOperationEvents','pendingToolEvents']) session[prop] ??= new Set();
  sessions.set(key, session);
  return session;
}
const question = add('question', { pendingUserInputRequestIds: new Set(['async']) });
const idle = add('idle');
pool.prepare(); const spare = pool.spare;
coordinator.sweep(); assert.ok(!idle.disposed && !spare.disposed);
free = 1;
coordinator.sweep(); assert.ok(spare.disposed && !idle.disposed);
pool.prepare(); assert.equal(pool.spare, null);
const foreground = Array.from({ length: 4 }, () => pool.acquire({}));
assert.equal(new Set(foreground).size, 4);
server.pendingRequests = 1;
coordinator.sweep(); assert.ok(!idle.disposed);
server.pendingRequests = 0;
coordinator.sweep(); assert.ok(idle.disposed && !question.disposed);
free = 50;
const parent = add('parent');
add('view', { parentOwner: parent });
assert.equal(coordinator.underPressure(), false);
const extra = add('extra');
coordinator.sweep(); assert.ok(extra.disposed && !parent.disposed);
console.log('Pressure, concurrent foreground admission, spare-first reclamation and pin checks passed.');
