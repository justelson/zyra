import assert from 'node:assert/strict'
import { mock, setSystemTime } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AssistantActivity } from '../src/shared/assistant/contracts'

let stats = false
mock.module('../src/renderer/src/lib/settings', () => ({ useSettings: () => ({ settings: { assistantShowActionStats: stats } }) }))
const { AssistantTimelineActionBatch } = await import('../src/renderer/src/pages/assistant/AssistantTimelineActionBatch')
const activity: AssistantActivity = { id: 'clock', kind: 'command', tone: 'tool', summary: 'Running command', createdAt: '2026-09-29T12:00:00Z', payload: { status: 'running' } }
const render = () => renderToStaticMarkup(<AssistantTimelineActionBatch activities={[activity]}>{null}</AssistantTimelineActionBatch>)
setSystemTime(new Date('2026-09-29T12:00:09Z'))
try {
    assert.doesNotMatch(render(), /1 action ·/)
    stats = true
    assert.match(render(), /1 action · [^<]+ · 9s/)
    activity.payload = { status: 'completed', completedAt: '2026-09-29T12:00:04Z' }
    assert.match(render(), /1 action · [^<]+ · 4s/)
} finally {
    setSystemTime()
}
