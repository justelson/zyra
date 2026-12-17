import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AssistantMessage, AssistantActivity } from '../src/shared/assistant/contracts'
import { buildTimelineRows, getTimelineEntries } from '../src/renderer/src/pages/assistant/assistant-timeline-helpers'
import { groupTimelineRowsIntoWorkSummaries } from '../src/renderer/src/pages/assistant/assistant-turn-work'
mock.module('../src/renderer/src/lib/settings', () => ({ useSettings: () => ({ settings: { assistantAllowCollapseWhileWorking: false } }) }))
const { TimelineTurnWorkSummary } = await import('../src/renderer/src/pages/assistant/AssistantTimelineWorkSummary')
const at = '2026-10-06T10:00:00.000Z'
const user: AssistantMessage = { id: 'user-phase', role: 'user', text: 'Repair the render', turnId: 'phase-turn', streaming: false, createdAt: at, updatedAt: at }
const action: AssistantActivity = { id: 'phase-action', kind: 'command', tone: 'tool', summary: 'Checking render', turnId: user.turnId, createdAt: '2026-10-06T10:00:01.000Z', payload: { status: 'running' } }
const response: AssistantMessage = { id: 'response-phase', role: 'assistant', text: '', turnId: user.turnId, streaming: true, phase: 'final_answer', createdAt: '2026-10-06T10:00:02.000Z', updatedAt: at }
function project(message: AssistantMessage, activities = [action]) {
    const messages = [user, message]
    return groupTimelineRowsIntoWorkSummaries({ rows: buildTimelineRows(getTimelineEntries(messages, activities), true, at), messages,
        isWorking: true, latestTurnStartedAt: at, latestAssistantMessageId: message.id })
}
for (const text of ['', 'The renderer is fixed.']) {
    const rows = project({ ...response, text })
    const work = rows.find(row => row.kind === 'turn-work-summary')
    assert.ok(work?.kind === 'turn-work-summary')
    assert.equal(work.terminalResponseVisible, true, 'the provider phase collapses work before any final text or turn completion')
    assert.equal(work.running, true, 'a final-response phase does not complete the owning turn')
    assert.equal(work.outcome, null)
    assert.ok(work.rows.every(row => row.kind !== 'message' || row.message.id !== response.id), 'streaming final text stays outside Work')
    if (text) assert.ok(rows.some(row => row.kind === 'message' && row.message.id === response.id))
}
const narration = project({ ...response, phase: 'commentary', text: 'A literal final_answer tag in narration.' })
assert.ok(narration.some(row => row.kind === 'turn-work-summary' && !row.terminalResponseVisible), 'narration and textual markers do not collapse work')
const markup = renderToStaticMarkup(<TimelineTurnWorkSummary startedAt={at} completedAt={null} running collapseForTerminalResponse renderChildren={() => <div>Checks</div>} />)
assert.match(markup, /aria-expanded="false"/, 'the ongoing-work preference allows the final-response collapse')
assert.doesNotMatch(markup, /disabled=""/, 'the collapsed work can be reopened while the response streams')
assert.doesNotMatch(markup, /data-assistant-working-spinner="true"/, 'a final response keeps the quiet disclosure presentation')
assert.match(markup, />Working for /, 'the active turn retains a timed status while its final response streams')
assert.equal(renderToStaticMarkup(<TimelineTurnWorkSummary startedAt={at} completedAt={null} running collapseForTerminalResponse hasWork={false} renderChildren={() => null} />), '', 'final-only replies have no empty disclosure')
for (const text of ['', 'Here is the answer.']) {
    const finalOnly = project({ ...response, text }, [])
    assert.ok(!finalOnly.some(row => row.kind === 'working' || row.kind === 'turn-work-summary'), 'final-only phase removes waiting chrome before the first text delta')
    if (text) assert.ok(finalOnly.some(row => row.kind === 'message' && row.message.id === response.id), 'final-only response streams normally')
}
assert.ok(project({ ...response, phase: 'commentary', text: '' }, []).some(row => row.kind === 'working'), 'waiting indicator remains before a final phase')
const compaction: AssistantActivity = { ...action, id: 'post-final-compaction', kind: 'context.compaction', createdAt: '2026-10-06T10:00:03.000Z', payload: { status: 'running', category: 'context-compaction' } }
const compacting = project({ ...response, text: 'Here is the answer.', streaming: false }, [compaction])
assert.ok(compacting.some(row => row.kind === 'activity' && row.activity.id === compaction.id), 'explicit post-response compaction remains visible')
const completedCompaction = { ...compaction, turnId: 'maintenance', payload: { ...compaction.payload, status: 'completed' } }
const postCompact: AssistantMessage = { ...response, phase: undefined, turnId: null, text: 'The renderer is fixed.', createdAt: '2026-10-06T10:00:04.000Z' }
const progress: AssistantMessage = { ...response, id: 'old-progress', phase: 'commentary', text: 'Checking.', streaming: false }
const beforeCompact = { ...action, payload: { status: 'completed' } }
for (const working of [true, false]) {
    const messages = [user, progress, { ...postCompact, streaming: working }]
    const rows = groupTimelineRowsIntoWorkSummaries({ rows: buildTimelineRows(getTimelineEntries(messages, [completedCompaction, beforeCompact]), working, at), messages,
        isWorking: working, latestTurnStartedAt: at, latestAssistantMessageId: progress.id })
    assert.deepEqual(rows.map(row => row.kind), ['message', 'turn-work-summary', 'message'], 'the trailing phase-less response survives a stale pointer after compaction')
    assert.equal(rows.at(-1)?.id, postCompact.id)
    const work = rows[1]
    assert.ok(work?.kind === 'turn-work-summary' && work.running === working && !work.terminalResponseVisible, 'unmarked streamed text remains visible without folding ongoing work')
    assert.ok(work.rows.some(row => row.id === completedCompaction.id), 'maintenance stays available inside Work')
}
assert.equal(postCompact.phase, undefined, 'presentation never fabricates provider metadata')
const unmarkedProgress = project({ ...postCompact, streaming: false, turnId: user.turnId, text: 'I found two causes. I will check the catalog.' }, [completedCompaction, beforeCompact])
assert.ok(unmarkedProgress.some(row => row.kind === 'turn-work-summary' && row.running && !row.terminalResponseVisible), 'finishing an unmarked progress message after compaction must not fold a running turn')
const phaseDuringMaintenance = project({ ...postCompact, phase: 'final_answer' }, [compaction, beforeCompact])
assert.ok(phaseDuringMaintenance.some(row => row.kind === 'turn-work-summary' && row.terminalResponseVisible), 'an explicit answer overrides a lingering compaction spinner')
assert.equal(phaseDuringMaintenance.at(-1)?.id, postCompact.id)
for (const rows of [
    project({ ...postCompact, phase: 'commentary' }, [completedCompaction, beforeCompact]),
    project(postCompact, [{ ...beforeCompact, id: 'later-tool', createdAt: '2026-10-06T10:00:05.000Z' }, completedCompaction, beforeCompact]),
    project(postCompact, [compaction, beforeCompact]),
    project(postCompact, [beforeCompact])
]) assert.ok(rows.some(row => row.kind === 'turn-work-summary' && row.running && !row.terminalResponseVisible), 'ordinary narration, ongoing maintenance and resumed tool use stay expanded')
console.log('Final phase timeline: immediate collapse, visible streamed answer, unchanged live turn ownership: ok')
