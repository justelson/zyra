import { SidebarVoiceProvider } from '../src/renderer/src/pages/assistant/SidebarVoice'
import { idleVoiceWidgetState, type VoiceWidgetState } from '../src/shared/assistant/voice-widget'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import { SettingsProvider } from '../src/renderer/src/lib/settings'
import { AssistantAgentInboxSidebar } from '../src/renderer/src/pages/assistant/AssistantAgentInboxSidebar'
import type { AssistantSession, AssistantThread } from '../src/shared/assistant/contracts'
import { primeProjectDetailsCache } from '../src/renderer/src/lib/projectViewCache'
import { createDefaultSnapshot } from '../src/main/assistant/projector'
import { initializeAssistantPersistenceSchema } from '../src/main/assistant/persistence-utils'
import { readAssistantPersistenceRecord } from '../src/main/assistant/persistence-read'
import { replaceAssistantSnapshot } from '../src/main/assistant/persistence-write'
import { applyAssistantDomainEvent } from '../src/shared/assistant/projector'

const now = new Date().toISOString()
const thread = {
    id: 'work-thread', providerThreadId: 'canonical-work', source: 'root', state: 'ready', cwd: 'C:/workspace', model: 'fixture/model', lastError: null,
    parentThreadId: null, providerParentThreadId: null, subagentDepth: null, agentNickname: null, agentRole: null,
    runtimeMode: 'approval-required', interactionMode: 'default', lastSeenCompletedTurnId: null, activePlan: null, proposedPlans: [],
    messages: [{ id: 'reply', role: 'assistant', text: 'Saved answer', turnId: null, streaming: false, createdAt: now, updatedAt: now }],
    activities: [], pendingApprovals: [], pendingUserInputs: [], messageCount: 1, activityCount: 0,
    hasPendingApprovals: false, hasPendingUserInputs: false, latestTurn: null, createdAt: now, updatedAt: now
} as AssistantThread
const base = { id: 'work-chat', title: 'Investigate transcription', mode: 'work', projectPath: null, workingRoot: thread.cwd, projectId: null, chatScope: null, threads: [thread], threadIds: [thread.id], activeThreadId: thread.id, archived: false, playgroundLabId: null, pendingLabRequest: null, createdAt: now, updatedAt: now } as AssistantSession
const workContext = { folderPath: 'C:/workspace/zyra', kind: 'coding' as const, shortName: 'Chat scroll', updatedAt: now }
const render = (session: AssistantSession, state = idleVoiceWidgetState()) => renderToStaticMarkup(createElement(SettingsProvider, null, <SidebarVoiceProvider state={state}>{createElement(AssistantAgentInboxSidebar, { sessions: [session], activeSessionId: session.id, activeThreadId: thread.id, commandPending: false, pendingControlThreadIds: new Set<string>(), projectIconOverrides: {}, headerActions: null, onCreateProjectChat: () => {}, onSelectSession: () => {}, onRename: () => {}, getSessionMenuItems: () => [], onOpenContextMenu: () => {} })}</SidebarVoiceProvider>))
const voice: VoiceWidgetState = {
    ...idleVoiceWidgetState(), callId: 'call', status: 'active',
    launch: { conversationId: thread.id, sessionId: base.id, title: base.title, options: {
        voice: 'cove', outputModality: 'audio', instructions: '', executionConfiguration: {
            model: 'openai-codex/gpt-test', serviceTier: 'fast', runtimeMode: 'approval-required',
            effort: 'high', profile: 'default', interactionMode: 'default'
        }
    } }
}
for (const model of ['zyra-realtime/realtime-foreground', 'openai-codex/gpt-test']) {
    const row = render({ ...base, threads: [{ ...thread, model }] }, voice)
    assert.match(row, /data-agent-inbox-model="gpt-test"/)
    assert.match(row, /data-model-speed="Fast"/)
    assert.match(row, /In voice/)
    assert.doesNotMatch(row, /realtime-foreground/)
}
const changed = render({ ...base, threads: [{ ...thread, model: 'openai-codex/gpt-other', codexServiceTier: 'default' }] }, voice)
assert.match(changed, /data-agent-inbox-model="gpt-other"/)
assert.match(changed, /In voice/)
assert.doesNotMatch(changed, /data-model-speed="Fast"/)
for (const status of ['idle', 'stopping', 'error', 'connecting', 'requesting-microphone'] as const) {
    assert.doesNotMatch(render(base, { ...voice, status }), /In voice/)
}
for (const patch of [{ sessionId: 'other' }, { conversationId: 'other' }]) {
    assert.doesNotMatch(render(base, { ...voice, launch: { ...voice.launch!, ...patch } }), /In voice|gpt-test/)
}
const before = JSON.stringify(base)
assert.match(render(base), />Chat</, 'untouched chats remain neutral until substantial work is reported')
const coding = render({ ...base, workContext })
assert.match(coding, />Chat scroll</, 'the actual short work name leads the row without a repeated category prefix')
assert.match(coding, /data-agent-inbox-model="model"/, 'model detail remains tied to the actual thread')
assert.match(coding, />model</, 'model name is visible in the third row')
assert.match(coding, /data-agent-inbox-metadata/, 'metadata has its own row below the full-width title')
assert.match(coding, /data-work-label="true"[^>]*truncate/, 'work names stay on one line when sharing space with the running timer')
assert.doesNotMatch(coding.match(/<span data-work-label="true"[^>]*>/)?.[0] || '', /whitespace-normal|overflow-wrap|line-clamp/, 'work names cannot wrap or form multiple levels beside status')
assert.match(render({ ...base, workContext: { ...workContext, shortName: 'Preview build' } }), />Preview build</, 'same folder can describe a different task')
assert.match(render({ ...base, workContext: { ...workContext, folderPath: 'C:/media/2026-10-31_122530', kind: 'video', shortName: 'Classic edit' } }), />Classic edit</, 'timestamp folder never supplies the visible work name')
const legacy = render({ ...base, workContext: { folderPath: 'C:/media/2026-10-31_122530', kind: 'video', updatedAt: now } })
assert.match(legacy, />Video</, 'legacy metadata retains its honest category')
assert.doesNotMatch(legacy, />Video ·/, 'legacy names are not guessed from timestamp folders')
assert.match(coding, /data-work-kind="coding"/)
assert.match(coding, /lucide-code/)
assert.equal(JSON.stringify(base), before, 'rendering changes neither cwd nor Project membership')
const research = render({ ...base, workContext: { ...workContext, folderPath: null, kind: 'research' } })
assert.match(research, />Chat scroll</, 'semantic name is independent of the fallback artwork directory')
assert.match(render({ ...base, workContext: { ...workContext, folderPath: 'C:/media/export-selected-fullres-2026-11', kind: 'video', shortName: 'Classic edit' } }), />Classic edit</, 'export folder identity stays independent of semantic work name')
assert.match(research, /lucide-search/)
assert.match(render({ ...base, workContext: { ...workContext, kind: 'music' } }), /lucide-music/)
primeProjectDetailsCache({ path: 'C:/workspace/zyra', name: 'Zyra', type: 'node', projectIconPath: 'C:/workspace/zyra/public/icon.png', frameworks: [], markers: [] })
const branded = render({ ...base, workContext })
assert.match(branded, /icon\.png/, 'existing artwork resolver/cache wins over the category fallback')
assert.doesNotMatch(branded, /lucide-code/)
const SQL = await initSqlJs()
const db = new SQL.Database()
try {
    initializeAssistantPersistenceSchema(db)
    const snapshot = { ...createDefaultSnapshot(now), sessions: [{ ...base, workContext }], selectedSessionId: base.id }
    replaceAssistantSnapshot(db, snapshot)
    const restored = readAssistantPersistenceRecord(db)!.snapshot
    assert.deepEqual(restored.sessions[0].workContext, workContext, 'SQLite cache retains context on cold read')
    assert.equal(restored.sessions[0].projectPath, null)
    const changed = { ...workContext, folderPath: null, kind: 'music' as const, shortName: 'Piano arrangement', updatedAt: new Date(Date.parse(now) + 60_000).toISOString() }
    const next = applyAssistantDomainEvent(restored, { id: 'work-update', sequence: 1, type: 'session.updated', occurredAt: changed.updatedAt, sessionId: base.id, threadId: thread.id, payload: { sessionId: base.id, patch: { workContext: changed } } })
    assert.deepEqual(next.sessions[0].workContext, changed, 'ordinary session projection updates metadata without changing selected Chat')
    assert.equal(next.selectedSessionId, base.id)
    replaceAssistantSnapshot(db, next)
    assert.deepEqual(readAssistantPersistenceRecord(db)!.snapshot.sessions[0].workContext, changed)
    db.run("UPDATE assistant_meta SET value = ? WHERE key = ?", ['{"kind":"unknown"}', `workContext:${base.id}`])
    assert.equal(readAssistantPersistenceRecord(db)!.snapshot.sessions[0].workContext, undefined, 'corrupt cached metadata falls back safely')
} finally { db.close() }
console.log('PASS: actual Inbox work-folder/category/artwork rendering, current-folder fallback, untouched Project authority and SQLite cold-read/projection persistence')
