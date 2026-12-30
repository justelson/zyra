import assert from 'node:assert/strict';
import { threadStartOptions, resolveThreadStartSettings } from '../src/threads/start-settings.mjs';

import { chatPermissionLimit, isIndependentChat } from '../src/agent-server/side-chat.mjs';

const independent = { agentCreatedBy: 'parent', agentConversationKind: 'thread' };
assert.equal(isIndependentChat(independent), true);
for (const old of [{ agentThread: true }, { agentRunId: 'worker' }]) {
  assert.equal(isIndependentChat({ ...independent, ...old }), false);
  assert.equal(chatPermissionLimit(old, { activeToolNames: ['edit', 'write', 'bash'] }), 'worker');
}
for (const [activeToolNames, expected] of [
  [undefined, undefined], [['edit', 'write', 'bash'], undefined],
  [['edit', 'write'], 'shell'], [['read', 'bash'], 'files'], [[], 'shell-and-files'],
]) assert.equal(chatPermissionLimit(independent, { activeToolNames }), expected);

const sender = { project: process.cwd() };
const source = { runtimeMode: 'full-access', model: 'fixture/sol', config: { thinking: 'high', codexServiceTier: 'ultrafast' } };
const choose = (input, chat = source, defaults) => resolveThreadStartSettings(input, sender, chat, defaults);
assert.equal(threadStartOptions(sender, source).defaults.permissionMode, 'full-access');
assert.equal(choose({}).permissionMode, 'full-access');
assert.equal(choose({ permissionMode: 'writer' }).runtimeMode, 'edits-only');
assert.deepEqual(threadStartOptions(sender, source).permissionModes, ['approval-required', 'auto-review', 'writer', 'full-access']);
assert.equal(choose({ permissionMode: 'approval-required' }).runtimeMode, 'approval-required');
assert.throws(() => choose({ permissionMode: 'read-only' }), /unavailable.*No chat was started.*supporting worker/);
const inspection = resolveThreadStartSettings({ permissionMode: 'read-only' }, { ...sender, ephemeral: true }, source);
assert.equal(inspection.permissionMode, 'read-only');
assert.deepEqual(inspection.tools, ['read', 'grep', 'find', 'ls']);
assert.equal(choose({}, source, { runtimeMode: 'auto-review' }).runtimeMode, 'auto-review');
assert.equal(choose({}, { ...source, runtimeMode: 'approval-required' }, { runtimeMode: 'full-access' }).runtimeMode, 'approval-required');
assert.throws(() => choose({ permissionMode: 'full-access' }, { runtimeMode: 'auto-review' }), /unavailable/);
assert.throws(() => choose({ writeScope: ['elsewhere'] }), /scope/i);
assert.throws(() => choose({ tools: ['bash'], permissionMode: 'read-only' }), /read-only/i);
assert.equal(choose({ tools: ['bash'] }).runtimeMode, 'full-access');
assert.equal(choose({}).codexServiceTier, 'ultrafast');
assert.equal(choose({ model: 'fixture/other' }).codexServiceTier, 'default');
assert.equal(choose({}, source, { model: 'fixture/other', thinking: 'low', codexServiceTier: 'priority' }).model, 'fixture/other');
console.log('PASS side chats use New Chat choices within the originating authority and honor narrower modes');
