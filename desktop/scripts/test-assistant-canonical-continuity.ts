import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { AssistantMessage, AssistantSessionTurnUsageEntry, AssistantThread } from '../src/shared/assistant/contracts'
import { reconcileAssistantUserTurnIds } from '../src/shared/assistant/turn-reconciliation'
import { preserveCanonicalUserReplayBoundaries, reconcileAssistantMessageReplays } from '../src/shared/assistant/message-reconciliation'
import { resolveAssistantMessageReferenceId } from '../src/shared/assistant/message-identity'
import { isAssistantTransportFailure } from '../src/shared/assistant/transport-failure'
import { isCanonicalPresenceActive, resolveCanonicalPresenceAttention } from '../src/main/assistant/service-canonical-presence'
import { ZyraAgentServerWorker } from '../src/main/assistant/zyra-agent-server-worker'
import { buildAssistantDiffTurns } from '../src/renderer/src/pages/assistant/assistant-diff-turns'
import { buildAssistantTurnUsageIndex } from '../src/renderer/src/pages/assistant/assistant-turn-usage-index'

const users = [
    { id: 'user-1', turnId: 'canonical-turn-1', createdAt: '2026-08-19T19:00:00.050Z' },
    { id: 'user-2', turnId: 'canonical-turn-2', createdAt: '2026-08-19T19:02:03.300Z' },
    { id: 'user-3', turnId: 'canonical-turn-3', createdAt: '2026-08-19T19:04:00.050Z' }
]
const persistedTurns = [
    { id: 'local-turn-1', requestedAt: '2026-08-19T19:00:00.000Z' },
    { id: 'local-turn-2', requestedAt: '2026-08-19T19:01:00.493Z' },
    { id: 'local-turn-3', requestedAt: '2026-08-19T19:04:00.000Z' }
]
const reconciled = reconcileAssistantUserTurnIds(users, persistedTurns)
assert.equal(reconciled.resolvedTurnIdByMessageId.get('user-2'), 'local-turn-2', 'a 63-second compaction delay remains one turn between reliable neighboring anchors')
assert.equal(reconciled.turnIdAliases.get('canonical-turn-2'), 'local-turn-2')
const partialHistoryReconciliation = reconcileAssistantUserTurnIds([
    { id: 'partial-user', turnId: 'provider-current', createdAt: '2026-08-19T20:00:00.000Z' }
], [
    { id: 'unloaded-old-turn', requestedAt: '2026-08-19T11:00:00.000Z' }
])
assert.equal(partialHistoryReconciliation.resolvedTurnIdByMessageId.get('partial-user'), 'provider-current', 'an unanchored partial-history tail cannot ordinal-match an unrelated persisted turn')

const delayedReplayMessages = reconcileAssistantMessageReplays([
    {
        id: 'assistant-message-optimistic-delayed',
        role: 'user',
        text: 'same delayed prompt',
        turnId: 'assistant-turn-2',
        createdAt: '2026-08-19T19:01:00.493Z',
        updatedAt: '2026-08-19T19:01:00.493Z'
    },
    {
        id: 'assistant-message-user-zyra-message:user:delayed',
        role: 'user',
        text: 'same delayed prompt',
        turnId: 'shared-turn:chat:zyra-message:user:delayed',
        createdAt: '2026-08-19T19:02:03.300Z',
        updatedAt: '2026-08-19T19:02:03.300Z'
    }
] as AssistantMessage[])
assert.deepEqual(delayedReplayMessages.map((message) => message.id), ['assistant-message-user-zyra-message:user:delayed'], 'delayed canonical replay replaces its optimistic user boundary')
const preservedBoundary = preserveCanonicalUserReplayBoundaries([
    {
        id: 'assistant-message-optimistic-delayed',
        role: 'user',
        text: 'same delayed prompt',
        turnId: 'assistant-turn-2',
        createdAt: '2026-08-19T19:01:00.493Z',
        updatedAt: '2026-08-19T19:01:00.493Z'
    }
] as AssistantMessage[], delayedReplayMessages)
assert.equal(preservedBoundary[0]?.createdAt, '2026-08-19T19:01:00.493Z', 'canonical replacement preserves the real send boundary so work stays below its user prompt')
const repeatedPromptMessages = reconcileAssistantMessageReplays([
    { id: 'assistant-message-user-pi-message:user:first', role: 'user', text: 'repeat me', turnId: 'first', createdAt: '2026-08-19T19:00:00.000Z', updatedAt: '2026-08-19T19:00:00.000Z' },
    { id: 'assistant-message-local-second', role: 'user', text: 'repeat me', turnId: 'turn:second', createdAt: '2026-08-19T19:02:00.000Z', updatedAt: '2026-08-19T19:02:00.000Z' },
    { id: 'assistant-message-user-pi-message:user:second', role: 'user', text: 'repeat me', turnId: 'shared-turn:chat:pi-message:user:second', createdAt: '2026-08-19T19:02:30.000Z', updatedAt: '2026-08-19T19:02:30.000Z' }
] as AssistantMessage[])
assert.deepEqual(repeatedPromptMessages.map((message) => message.id), [
    'assistant-message-user-pi-message:user:first',
    'assistant-message-user-pi-message:user:second'
], 'legitimate repeated prompts remain separate canonical turns')

const replayImageText = (imagePath: string) => `Screenshot prompt\n\nAttached files (1):\n1. screenshot.png [IMAGE]\npath: ${imagePath}\nmime: image/png\nsize: 330091\norigin: Canonical Zyra transcript`
const legacyImageReplay: AssistantMessage = {
    id: 'assistant-message-user-pi-message:user:1789943312336', role: 'user',
    text: replayImageText('C:/assistant/canonical-media/old.png'),
    turnId: 'shared-turn:chat:pi-message:user:1789943312336',
    createdAt: '2026-09-20T22:28:32.336Z', updatedAt: '2026-09-20T22:28:32.336Z'
}
const currentImageReplay: AssistantMessage = {
    ...legacyImageReplay,
    id: 'assistant-message-user-zyra-message:user:1789943312336',
    text: replayImageText('C:/assistant/canonical-media/new.png'),
    turnId: 'shared-turn:chat:zyra-message:user:1789943312336'
}
assert.deepEqual(
    reconcileAssistantMessageReplays([legacyImageReplay, currentImageReplay]).map((message) => message.id),
    [currentImageReplay.id],
    'a legacy Pi projection and its Zyra projection render a screenshot prompt once'
)
assert.equal(
    reconcileAssistantMessageReplays([{ ...legacyImageReplay, createdAt: '2026-09-20T22:29:00.000Z' }, currentImageReplay]).length,
    1,
    'replayed timestamps do not change the identity of a legacy canonical message'
)

// A timing window alone does not establish which of several identical sends
// a canonical row acknowledges. The same history is reconciled at several layers.
const sent = (id: string, ms: number, text = 'repeat') => ({
    ...repeatedPromptMessages[0]!, id, text, turnId: 'turn:a',
    createdAt: new Date(Date.UTC(2026, 7, 19) + ms).toISOString()
})
const localA = sent('assistant-message-local-a', 0)
const localB = sent('assistant-message-local-b', 500)
const firstAck = sent('assistant-message-user-zyra-message:user:1', 500)
const secondAck = sent('assistant-message-user-zyra-message:user:2', 950)
function assertUserReplays(messages: AssistantMessage[], expected: AssistantMessage[], label: string) {
    for (const ordered of [messages, messages.slice().reverse()]) {
        const retained = reconcileAssistantMessageReplays(ordered)
        assert.deepEqual(retained.map(row => row.id).sort(), expected.map(row => row.id).sort(), label)
        assert.deepEqual(reconcileAssistantMessageReplays(retained), retained, 'second pass of ' + label)
    }
}
for (const delay of [1, 500, 1_000, 1_001]) {
    const afterReply = sent('assistant-message-later', 500 + delay)
    assertUserReplays([firstAck, afterReply], [firstAck, afterReply], 'a prior answer cannot own the new send')
}
assertUserReplays([localA, localB, secondAck], [localA, localB, secondAck], 'ambiguous repeated instructions')
assertUserReplays([localA, localB, firstAck, secondAck], [firstAck, secondAck], 'two matched sends on one turn')
assertUserReplays([localA, firstAck], [firstAck], 'one real acknowledgement')
assertUserReplays([localB, firstAck], [firstAck], 'same tick acknowledgement')
assertUserReplays([localA, localB, secondAck, secondAck], [localA, localB, secondAck, secondAck], 'overlap is one acknowledgement')
assertUserReplays([localA, firstAck, { ...firstAck }], [firstAck, firstAck], 'one send with overlapping canonical snapshots')
assertUserReplays([localA, firstAck, secondAck], [localA, firstAck, secondAck], 'two possible later acknowledgements')
const earlierAck = sent('previous-canonical', -1)
assertUserReplays([earlierAck, localA, firstAck], [earlierAck, firstAck], 'a prior canonical send remains separate')
const outsideAck = sent('future-canonical', 300_001)
assertUserReplays([localA, firstAck, outsideAck], [firstAck, outsideAck], 'an out-of-window send cannot be a second acknowledgement')
const undated = { ...sent('damaged', 250, 'different'), createdAt: 'invalid' }
assertUserReplays([localA, undated, firstAck], [localA, undated, firstAck], 'an undated user is still a boundary')
const legacyAck = { ...firstAck, id: 'assistant-message-user-pi-message:user:1' }
assertUserReplays([legacyAck, firstAck], [firstAck], 'a unique legacy alias still resolves')
{
    const first = { ...sent('assistant-message-user-pi-message:user:42', 0), turnId: 'shared-turn:chat:root-a' }
    const reply: AssistantMessage = {
        ...sent('assistant-message-zyra-message:assistant:43', 1_000, 'answer'),
        role: 'assistant', turnId: first.turnId
    }
    const second = { ...sent('assistant-message-user-zyra-message:user:42', 86_400_000), turnId: 'shared-turn:chat:root-b' }
    const distinct = [first, reply, second]
    assertUserReplays(distinct, distinct, 'a numeric alias cannot erase a distinct canonical user turn')
    const pi = { ...first, turnId: 'shared-turn:chat:pi-message:user:42' }
    const renamed = { ...second, turnId: 'shared-turn:chat:zyra-message:user:42' }
    assertUserReplays([pi, renamed], [renamed], 'renamed message and turn form one alias')
    const other = { ...renamed, turnId: 'shared-turn:other:zyra-message:user:42' }
    assertUserReplays([pi, other], [pi, other], 'the same timestamp in another conversation cannot claim this turn')
}
for (const id of ['', ' ', '\ufeff' + legacyAck.id, legacyAck.id + ' ', legacyAck.id + '\u0000suffix']) {
    const malformed = { ...legacyAck, id }
    const rows = [localA, malformed, firstAck]
    assertUserReplays(rows, rows, 'a damaged ID cannot authorize removal or be normalized into an alias')
    assert.deepEqual(preserveCanonicalUserReplayBoundaries([localA, malformed], [firstAck]), [firstAck])
}
for (const marker of ['\u0000', '\ufeff']) {
    const malformed = { ...legacyAck, text: marker + legacyAck.text }
    assertUserReplays([malformed, firstAck], [malformed, firstAck], 'raw user text survives alias normalization')
}
const literal = { ...localA, text: 'Screenshot prompt\u0000image:image/png:330091' }
const image = { ...firstAck, text: replayImageText('image.png') }
assertUserReplays([literal, image], [literal, image], 'literal text cannot impersonate an attachment signature')
for (const conflict of [
    [localA, sent(localA.id, -1), firstAck],
    [localA, sent(firstAck.id, -1), firstAck],
    [localA, { ...firstAck, turnId: 'other' }, firstAck],
    [legacyAck, { ...legacyAck }, firstAck],
    [legacyAck, sent(legacyAck.id, 250), firstAck]
]) assertUserReplays(conflict, conflict, 'a decoded ID collision cannot erase multiple rows')
for (const [left, right] of [
    ['turn:a', 'turn:b'], ['assistant-turn-a', 'assistant-turn-b'], ['shared-turn:chat:a', 'shared-turn:chat:b'],
    ['unknown', 'shared-turn:chat:b']
] as const) {
    const rows = [{ ...localA, turnId: left }, { ...firstAck, turnId: right }]
    assertUserReplays(rows, rows, 'distinct assigned turns remain separate')
}
const answer: AssistantMessage = { ...sent('final', 200, 'done'), role: 'assistant', phase: 'final_answer', turnId: 'other' }
const sameTurnAnswer = { ...answer, id: 'second-final', turnId: localA.turnId, createdAt: sent('later', 300).createdAt }
for (const boundary of [
    answer, { ...answer, phase: undefined }, { ...answer, turnId: null },
    { ...answer, createdAt: localA.createdAt }, { ...answer, createdAt: firstAck.createdAt }
]) {
    const rows = [localA, boundary, firstAck]
    assertUserReplays(rows, rows, 'an answer separates identical prompts without one established turn')
}
const twoAnswers = [localA, answer, sameTurnAnswer, firstAck]
assertUserReplays(twoAnswers, twoAnswers, 'a same-turn response cannot hide an intervening answer from another turn')
// Removing a completed reply on the first pass must not let its replacement
// consume a separate user send on the next hydration.
const localReply = { ...answer, id: 'assistant-message-reply', turnId: 'turn:b' }
const storedReply = { ...sameTurnAnswer, turnId: localReply.turnId }
const resumed = { ...storedReply, streaming: true, createdAt: localReply.createdAt }
assertUserReplays([localReply, resumed], [resumed], 'a live stream replaces the exact inactive prefix on reconnect')
for (const rows of [
    [localReply, { ...resumed, createdAt: storedReply.createdAt }],
    [localReply, { ...resumed, turnId: 'turn:c' }],
    [localReply, { ...resumed, phase: 'commentary' as const }],
    [localReply, { ...resumed, text: 'a different answer' }],
    [{ ...localReply, streaming: true }, { ...resumed, streaming: false }],
    [localA, localReply, resumed],
    [localA, localReply, resumed, firstAck]
]) assertUserReplays(rows, rows, 'an ambiguous stream cannot replace a completed answer')
for (const [live, stored] of [
    [{ ...localReply, createdAt: firstAck.createdAt }, { ...storedReply, createdAt: secondAck.createdAt }],
    [localReply, { ...storedReply, createdAt: localA.createdAt }],
    [{ ...localReply, turnId: null }, sameTurnAnswer],
    [{ ...localReply, turnId: 'shared-turn:chat:root' }, sameTurnAnswer],
    [localReply, { ...storedReply, streaming: true }],
    [localReply, { ...storedReply, phase: 'commentary' as const }]
] as const) {
    const rows = [localA, live, stored, firstAck]
    assertUserReplays(rows, rows, 'a response replay cannot erase an intervening answer')
}
const otherReply = { ...localReply, id: 'assistant-message-different', turnId: 'turn:c' }
for (const streaming of [false, true]) {
    for (const turnId of [null, 'shared-turn:chat:source']) {
        const contenders = [otherReply, localReply, { ...resumed, streaming, turnId }]
        assertUserReplays(contenders, contenders, 'one canonical row cannot own two local responses')
    }
}
for (const streaming of [false, true]) {
    for (const ms of [199, 200, 201]) {
        const firstStream = { ...resumed, streaming, createdAt: sent('stream', ms).createdAt }
        const competing = [localReply, firstStream, { ...firstStream, id: 'another-stream' }]
        assertUserReplays(competing, competing, 'a shared prefix cannot identify a stream or response')
    }
}
const tiedReplies = [localA, localReply, { ...storedReply, id: 'another-final', turnId: 'turn:c' }, storedReply, firstAck]
assertUserReplays(tiedReplies, tiedReplies, 'equal-time canonical replies are independent of page order')
const uncertainSend = [
    { ...localA, turnId: null }, firstAck, { ...localReply, turnId: firstAck.turnId, createdAt: firstAck.createdAt },
    { ...sameTurnAnswer, createdAt: secondAck.createdAt }
]
assertUserReplays(uncertainSend, uncertainSend, 'a tied answer cannot disappear when the original send has no known turn')
for (const progress of [sameTurnAnswer, { ...answer, streaming: true }, { ...answer, phase: 'commentary' as const }]) {
    assertUserReplays([localA, progress, firstAck], [progress, firstAck], 'a delayed acknowledgement survives same-turn work and progress')
}
for (const boundary of [undated, answer, sent(firstAck.id, -1), sent(localA.id, -1), secondAck]) {
    assert.deepEqual(preserveCanonicalUserReplayBoundaries([localA, boundary], [firstAck]), [firstAck],
        'an ambiguous acknowledgement cannot move across a history boundary')
}
const shifted = preserveCanonicalUserReplayBoundaries([localA], [firstAck])
assert.equal(shifted[0]?.createdAt, localA.createdAt)
assert.deepEqual(preserveCanonicalUserReplayBoundaries([localA], shifted), shifted, 'reapplying a preserved boundary is stable')
for (const t of [0, 250, 500]) {
    const boundary = sent('other-send', t, 'change direction')
    assertUserReplays([localA, boundary, firstAck], [localA, boundary, firstAck], 'intervening user including endpoint ties')
}
const interleaved = [localA, localB, secondAck, sent('assistant-message-local-c', 1_500), sent('third-ack', 2_000)]
assertUserReplays(interleaved, interleaved, 'a later match cannot expose an earlier send to a second pass')
const ambiguousRows = [sent(localA.id, -2000, 'different text'), localA, firstAck]
assertUserReplays(ambiguousRows, ambiguousRows, 'ambiguous decoded IDs cannot authorize removal')
assert.deepEqual(preserveCanonicalUserReplayBoundaries([localA, localB], [secondAck]), [secondAck], 'an ambiguous acknowledgement cannot move')
assert.deepEqual(preserveCanonicalUserReplayBoundaries([localA, localB], [firstAck, secondAck]).map(row => row.createdAt),
    [localA.createdAt, localB.createdAt], 'distinct sends get distinct boundaries')

const terminalGreeting = {
    id: 'assistant-message-pi-message:assistant:1790723517628', role: 'assistant',
    text: 'Synthetic final answer\n', turnId: 'local-turn',
    createdAt: '2026-09-29T23:20:55.213Z', updatedAt: '2026-09-29T23:20:55.213Z'
} as AssistantMessage
const canonicalGreeting = {
    ...terminalGreeting, id: 'assistant-message-zyra-message:assistant:1790723517628',
    text: 'Synthetic final answer', turnId: 'canonical-turn',
    createdAt: '2026-09-29T23:11:57.628Z', updatedAt: '2026-09-29T23:11:57.628Z'
}
for (const messages of [[terminalGreeting, canonicalGreeting], [canonicalGreeting, terminalGreeting]]) {
    const result = reconcileAssistantMessageReplays(messages)
    assert.deepEqual(result.map(message => message.id), [canonicalGreeting.id], 'terminal replay and canonical history survive refresh as one response despite rewritten timestamps and a trailing newline')
    assert.equal(resolveAssistantMessageReferenceId(result, terminalGreeting.id), canonicalGreeting.id, 'legacy turn completion still resolves its final answer')
    assert.equal(resolveAssistantMessageReferenceId(result, 'pi-message:assistant:1790723517628'), canonicalGreeting.id)
}
assert.equal(reconcileAssistantMessageReplays([canonicalGreeting, { ...canonicalGreeting, id: 'assistant-message-zyra-message:assistant:1790723517999' }]).length, 2, 'equal text in different actual responses remains separate')
for (const marker of ['\u0000', '\ufeff']) {
    const raw = { ...terminalGreeting, text: marker + canonicalGreeting.text }
    assert.deepEqual(reconcileAssistantMessageReplays([raw, canonicalGreeting]), [raw, canonicalGreeting], 'a raw reply remains distinct from its normalized alias')
}

const usageEntry = {
    id: 'local-turn-2',
    sessionId: 'session',
    threadId: 'thread',
    model: 'openai-codex/gpt-test',
    state: 'completed',
    requestedAt: persistedTurns[1]!.requestedAt,
    startedAt: persistedTurns[1]!.requestedAt,
    completedAt: '2026-08-19T19:03:00.000Z',
    assistantMessageId: 'assistant-2',
    usage: null,
    updatedAt: '2026-08-19T19:03:00.000Z'
} satisfies AssistantSessionTurnUsageEntry
const usageMessages = users.map((user, index) => ({
    ...user,
    role: 'user' as const,
    text: index === 1 ? 'Delayed canonical prompt' : `Anchor ${index + 1}`,
    updatedAt: user.createdAt
})) satisfies AssistantMessage[]
const usageEntries = persistedTurns.map((turn, index) => index === 1 ? usageEntry : ({
    ...usageEntry,
    id: turn.id,
    requestedAt: turn.requestedAt,
    startedAt: turn.requestedAt,
    completedAt: new Date(Date.parse(turn.requestedAt) + 30_000).toISOString(),
    assistantMessageId: `assistant-${index + 1}`,
    updatedAt: new Date(Date.parse(turn.requestedAt) + 30_000).toISOString()
})) satisfies AssistantSessionTurnUsageEntry[]
const usageIndex = buildAssistantTurnUsageIndex(usageMessages, usageEntries)
assert.equal(usageIndex.get('canonical-turn-2'), usageEntry, 'timeline work summaries resolve canonical message ids to persisted start/completion timing')

const activityOnlyTurns = buildAssistantDiffTurns({
    messages: [],
    activities: [{
        id: 'edit-activity',
        kind: 'file-change',
        tone: 'tool',
        summary: 'Edited file',
        detail: 'src/example.ts',
        turnId: 'canonical-turn-not-loaded-yet',
        createdAt: '2026-08-19T19:01:30.000Z',
        payload: {
            patch: ['--- a/src/example.ts', '+++ b/src/example.ts', '@@ -1 +1 @@', '-old', '+new'].join('\n'),
            paths: ['src/example.ts']
        }
    }],
    turns: [{
        id: 'local-running-turn',
        requestedAt: '2026-08-19T19:01:00.000Z',
        startedAt: '2026-08-19T19:01:00.000Z',
        completedAt: null
    }]
})
assert.equal(activityOnlyTurns.length, 1, 'partial history cannot manufacture a separate File-change activity turn')
assert.equal(activityOnlyTurns[0]?.id, 'local-running-turn')
const currentProviderTurns = buildAssistantDiffTurns({
    messages: [{
        id: 'active-user',
        role: 'user',
        text: 'Active prompt',
        turnId: 'provider-active',
        createdAt: '2026-08-19T19:01:25.000Z',
        updatedAt: '2026-08-19T19:01:25.000Z'
    }],
    activities: [{
        id: 'active-edit',
        kind: 'file-change',
        tone: 'tool',
        summary: 'Edited active file',
        turnId: 'provider-active',
        createdAt: '2026-08-19T19:01:30.000Z',
        payload: {
            patch: ['--- a/src/active.ts', '+++ b/src/active.ts', '@@ -1 +1 @@', '-old', '+new'].join('\n'),
            paths: ['src/active.ts']
        }
    }],
    turns: [{
        id: 'persisted-previous',
        requestedAt: '2026-08-19T19:01:00.000Z',
        startedAt: '2026-08-19T19:01:00.000Z',
        completedAt: '2026-08-19T19:01:20.000Z'
    }]
})
assert.equal(currentProviderTurns.find((turn) => turn.id === 'provider-active')?.files.length, 1, 'an explicit active provider turn cannot be moved into the previous completed turn')
assert.equal(currentProviderTurns.find((turn) => turn.id === 'persisted-previous')?.files.length, 0)

assert.equal(resolveCanonicalPresenceAttention({
    currentHasPendingApprovals: false,
    currentHasPendingUserInputs: false,
    hasLocalPendingApproval: false,
    hasLocalPendingInput: false,
    presence: {
        state: 'running',
        activeTurnId: 'turn',
        clients: [],
        backgroundWorkActive: false,
        attention: 'user-input'
    }
}).hasPendingUserInputs, true, 'app-server user-input attention survives Desktop reattachment')
assert.equal(isCanonicalPresenceActive({ state: 'running' } as AssistantThread['canonicalPresence']), true)
assert.equal(isCanonicalPresenceActive({ state: 'background' } as AssistantThread['canonicalPresence']), true)
assert.equal(isCanonicalPresenceActive({ state: 'ready' } as AssistantThread['canonicalPresence']), false)
assert.equal(isAssistantTransportFailure(Object.assign(new Error('Zyra agent-server connection closed.'), { code: 'AGENT_SERVER_DISCONNECTED' })), true)
assert.equal(isAssistantTransportFailure(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), true)
assert.equal(isAssistantTransportFailure(Object.assign(new Error('Agent-server request server.status timed out.'), { code: 'AGENT_SERVER_TIMEOUT' })), true)

const detachEvents: unknown[] = []
const worker = new ZyraAgentServerWorker({ detach() {} } as any, 'C:/workspace')
worker.bindSession('canonical-chat', { localThreadId: 'local-thread' })
worker.onEvent((event) => detachEvents.push(event))
worker.markRemoteDetached()
assert.deepEqual(detachEvents, [{ type: 'server.transport.detached', sessionKey: 'canonical-chat' }], 'socket loss is observable before another user action is required')

const runtimeSource = readFileSync(new URL('../src/main/assistant/zyra-runtime.ts', import.meta.url), 'utf8')
const workerSource = readFileSync(new URL('../src/main/assistant/zyra-agent-server-worker.ts', import.meta.url), 'utf8')
const serviceSource = readFileSync(new URL('../src/main/assistant/service.ts', import.meta.url), 'utf8')
assert.match(runtimeSource, /context\.connected && context\.worker\.isAlive\(\)/, 'a stale connected flag cannot suppress reattachment')
assert.match(runtimeSource, /type === 'server\.transport\.detached'[\s\S]*reconnectDetachedSession\(context\)/, 'transport loss starts bounded automatic reattachment')
assert.match(workerSource, /agentServerOrphanedTurnId/, 'journal state that says running without a live server request is reported explicitly')
assert.match(workerSource, /listener\(\{ type: 'server\.transport\.detached'/, 'the worker reports socket loss to its owning runtime')
assert.match(runtimeSource, /agentServerOrphanedTurnId[\s\S]*outcome: 'interrupted'/, 'an unrecoverable app-server restart settles the orphan instead of leaving an empty running turn')
assert.match(serviceSource, /void this\.recoverActiveCanonicalRuntimes\(\)/, 'startup begins restoring active canonical workers without delaying the renderer shell')

console.log('Assistant canonical continuity: ok')
