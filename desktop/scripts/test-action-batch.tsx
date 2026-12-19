import assert from 'node:assert/strict'
import type { ReactNode } from 'react'
import { SettingsProvider } from '../src/renderer/src/lib/settings'
import { readFileSync } from 'node:fs'
import { ASSISTANT_ACTION_ICON_CLASS, ASSISTANT_ACTION_ROW_CLASS } from '../src/renderer/src/pages/assistant/assistant-action-row-layout'
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server'
import type { AssistantActivity } from '../src/shared/assistant/contracts'

import { AssistantTimelineActionBatch } from '../src/renderer/src/pages/assistant/AssistantTimelineActionBatch'
import { TimelineToolCallList } from '../src/renderer/src/pages/assistant/AssistantTimelineToolCalls'
import { getTimelineEntries } from '../src/renderer/src/pages/assistant/assistant-timeline-helpers'

const renderToStaticMarkup = (node: ReactNode) => renderMarkup(<SettingsProvider>{node}</SettingsProvider>)
const first: AssistantActivity = {
    id: 'first', kind: 'command', tone: 'tool', summary: 'Running command', createdAt: '2026-09-29T12:00:00Z',
    payload: { toolName: 'bash', command: 'echo synthetic', status: 'running' }
}
const chunk = { ...first, payload: { ...first.payload, output: 'STREAM BODY' } }
const done = { ...first, payload: { ...chunk.payload, status: 'completed' } }
const saved = { ...first, payload: { ...first.payload, status: 'completed', historyBodyRef: {
    version: 1, canonicalChatId: 'synthetic', entryIndex: 0, entryId: 'entry-0', entrySha256: 'a'.repeat(64)
} } }
const next = { ...first, id: 'second', createdAt: '2026-09-29T12:00:01Z' }
for (const displayMode of ['minimal', 'detailed'] as const) {
    for (const frame of [[first], [chunk], [done], [next, done], [saved], [done], [next, saved]]) {
        const entries = getTimelineEntries([], frame)
        assert.equal(entries.length, 1)
        const row = entries[0]!
        assert.equal(row.type, 'activity-group')
        assert.equal(row.id, 'tool-group-first')
        const markup = renderToStaticMarkup(<TimelineToolCallList activities={row.activities} displayMode={displayMode} toolOutputDefaultMode="expanded" />)
        assert.equal(markup.match(/data-assistant-action-batch-trigger=/g)?.length, 1, `${displayMode}: one batch from first tool through history hydration`)
        assert.match(markup, /aria-expanded="false"/)
        assert.doesNotMatch(markup, /data-assistant-(?:tool-call|typed-action|action-batch-scroll)=|STREAM BODY|Loading action details/)
    }
}
const revealed = renderToStaticMarkup(<TimelineToolCallList activities={[done]} revealActivityRequest={{ activityId: first.id }} />)
assert.match(revealed, /aria-expanded="true"/)
assert.match(revealed, /data-assistant-tool-call="detailed"/)
const failed = { ...first, payload: { ...first.payload, status: 'failed' } }
assert.match(renderToStaticMarkup(<TimelineToolCallList activities={[failed]} />), /data-assistant-tool-call="detailed"/)
for (const prompt of [{ approvalPending: true }, { toolName: 'request_user_input' }]) {
    assert.deepEqual(getTimelineEntries([], [{ ...first, payload: prompt }]), [], 'interactive prompts stay on their dedicated surfaces')
}

const edit = (id: string, additions: number, deletions: number, status = 'completed'): AssistantActivity => ({
    id, kind: 'file-change', tone: 'tool', summary: 'Edited file', createdAt: '2026-09-29T12:00:00Z',
    payload: { additions, deletions, status, actionBatchIntent: 'Updating settings' }
})
const render = (activities: AssistantActivity[]) => renderToStaticMarkup(<AssistantTimelineActionBatch activities={activities}>
    {Array.from({ length: 150 }, (_, index) => <div key={index} data-fixture-action={index}>Action {index}</div>)}
</AssistantTimelineActionBatch>)
const html = render([edit('one', 12, 4), edit('two', 8, 2), edit('failed', 100, 100, 'failed'), edit('running', 100, 100, 'running')])
const trigger = html.split('data-assistant-action-batch-trigger="true"')[1]!.split('</button>')[0]!
assert.match(trigger, /data-assistant-action-diff-stats="true"/, 'collapsed titles expose edit totals without enabling Action statistics')
assert.match(trigger, /data-diff-additions="20"/)
assert.match(trigger, /data-diff-deletions="6"/)
assert.match(trigger, /data-rolling-diff-number="20"/)
assert.match(trigger, /data-rolling-diff-number="6"/)
assert.match(trigger, /var\(--status-success\)/)
assert.match(trigger, /var\(--status-danger\)/)
assert.match(trigger, /aria-label="20 lines added, 6 lines removed"/)
assert.match(trigger, /Failed action in batch/, 'failure indicator survives the change summary')
assert.doesNotMatch(html, /data-assistant-action-batch-scroll="true"/, 'collapsed groups do not mount a scroll region')
assert.ok(html.includes(ASSISTANT_ACTION_ROW_CLASS))
assert.ok(html.includes(ASSISTANT_ACTION_ICON_CLASS))
for (const name of ['AssistantTimelineActionShell', 'AssistantTimelineToolCallCard', 'AssistantTimelineNetworkRecovery']) {
    const source = readFileSync(new URL(`../src/renderer/src/pages/assistant/${name}.tsx`, import.meta.url), 'utf8')
    assert.match(source, /ASSISTANT_ACTION_ROW_CLASS/, `${name} uses the same padding, height and gap`)
    assert.match(source, /ASSISTANT_ACTION_ICON_CLASS/, `${name} centers its icon in the same fixed slot`)
}
assert.doesNotMatch(readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantTimelineToolCallCard.tsx', import.meta.url), 'utf8'), /assistant-tool-call-card px-/, 'tool cards do not add extra horizontal padding outside the common row grid')
assert.equal((html.match(/data-fixture-action=/g) || []).length, 0, 'collapsed groups do not mount their action list; native expansion checks retain every item')
assert.doesNotMatch(html, /Show more|Next page|Load more/)
assert.doesNotMatch(render([edit('failed', 12, 4, 'failed')]).split('data-assistant-action-batch-trigger="true"')[1]!.split('</button>')[0]!, /data-assistant-action-diff-stats/, 'failed edits do not report applied changes')
assert.doesNotMatch(render([edit('zero', 0, 0)]), /data-assistant-action-diff-stats/, 'zero line changes do not add empty counters')
assert.doesNotMatch(render([{ ...edit('read', 50, 50), kind: 'file-read' }]), /data-assistant-action-diff-stats/, 'only file changes contribute')
assert.doesNotMatch(render([{ ...edit('unknown', 0, 0), payload: { status: 'completed' } }]), /data-assistant-action-diff-stats/, 'unknown counts are not invented')
const managedServer: AssistantActivity = {
    ...edit('server', 0, 0, 'running'), kind: 'command',
    payload: { status: 'running', jobId: 'cmd-server', background: true, toolLifecyclePhase: 'end', command: 'npm run dev', actionBatchIntent: 'Starting the preview' }
}
assert.doesNotMatch(render([managedServer]), /assistant-title-shimmer|motion-safe:animate-spin/, 'a background server cannot keep the finished action batch Working')
assert.match(render([managedServer]), /data-settled-action-intent="Starting the preview"/)
assert.match(render([{ ...managedServer, kind: 'command.checkpoint', payload: { ...managedServer.payload, background: false, toolLifecyclePhase: 'start' } }]), /assistant-title-shimmer/, 'a real foreground status check still shows progress')
console.log('Action batch: successful edit totals, semantic colors, bounded keyboard-scrollable full list and preserved failures: ok')
