import assert from 'node:assert/strict'
import { areAssistantPageSelectionsEqual, areAssistantSessionsRailSelectionsEqual } from '../src/renderer/src/lib/assistant/assistant-store-selection-helpers'
import type { AssistantPageSelection, AssistantSessionsRailSelection } from '../src/renderer/src/lib/assistant/assistant-store-selection-types'

const selection = {
    activeSessionId: 'open-chat', activeThreadId: 'open-thread', connected: true, commandPending: false,
    playground: { rootPath: null, labs: [] },
    sessions: [{ id: 'open-chat', title: 'Open chat', createdAt: '2026-08-01T12:00:00.000Z', threads: [], settled: false, settlementManual: false }]
} as unknown as AssistantSessionsRailSelection
for (const patch of [{ settled: true }, { settlementManual: true }, { settled: undefined }]) {
    const updated = { ...selection, sessions: selection.sessions.map(session => ({ ...session, ...patch })) }
    assert.equal(areAssistantSessionsRailSelectionsEqual(selection, updated), false, 'a settlement-only event must invalidate the selected sidebar slice without navigating')
}
assert.equal(areAssistantSessionsRailSelectionsEqual(selection, structuredClone(selection)), true, 'unchanged settlement retains selector equality')
const workContext = { kind: 'design' as const, shortName: 'Weekly chart', folderPath: null, updatedAt: selection.sessions[0].createdAt }
const page = (selectedSession: typeof selection.sessions[number]) => ({
    selectedSession, phase: {}, activityFeed: [], pendingApprovals: [], pendingUserInputs: []
} as unknown as AssistantPageSelection)
for (const patch of [{ workContext }, { settled: true }, { settlementManual: true }, { archived: true }, { title: 'Review charts' }]) {
    const updated = { ...selection, sessions: selection.sessions.map(session => ({ ...session, ...patch })) }
    const name = Object.keys(patch)[0]
    assert.equal(areAssistantSessionsRailSelectionsEqual(selection, updated), false, `peer ${name} change must reach the sidebar`)
    assert.equal(areAssistantPageSelectionsEqual(page(selection.sessions[0]), page(updated.sessions[0])), false, `peer ${name} change must reach the open chat`)
}
const labeled = { ...selection, sessions: selection.sessions.map(session => ({ ...session, workContext })) }
assert.ok(areAssistantSessionsRailSelectionsEqual(labeled, structuredClone(labeled)))
assert.equal(areAssistantSessionsRailSelectionsEqual(labeled, { ...labeled, sessions: labeled.sessions.map(session => ({ ...session,
    workContext: { ...workContext, shortName: 'October chart' } })) }), false, 'same folder, kind and timestamp with a different label')
console.log('Canonical title, work, archive and settlement changes update both sidebar and open chat without navigation: ok')
