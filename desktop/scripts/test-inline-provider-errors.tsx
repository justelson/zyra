import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import type { AssistantActivity, AssistantMessage } from '../src/shared/assistant/contracts'
import { getTimelineEntries, buildTimelineRows } from '../src/renderer/src/pages/assistant/assistant-timeline-helpers'
import { groupTimelineRowsIntoWorkSummaries } from '../src/renderer/src/pages/assistant/assistant-turn-work'
import { TimelineIssueList } from '../src/renderer/src/pages/assistant/AssistantTimelineIssueList'

const at = '2026-12-19T10:33:00.000Z'
const messages: AssistantMessage[] = [{ id:'request', turnId:'t', text:'Hello', role:'user', createdAt:at, updatedAt:at }]
const failure: AssistantActivity = { id:'failed', kind:'error', turnId:'t', tone:'error', turnTerminalOutcome:'failed', summary:'Assistant error', createdAt:'2026-12-19T10:33:01.000Z', payload:{status:'failed'} }
function project(activities:AssistantActivity[]) {
    return groupTimelineRowsIntoWorkSummaries({rows:buildTimelineRows(getTimelineEntries(messages,activities),false,null),messages,latestAssistantMessageId:null,latestTurnStartedAt:null,isWorking:false})
}
for (const [detail,route] of [
    ['No ChatGPT account is available for this model. Check accounts and usage rules in Providers > Limits.', '/settings/providers/limits'],
    ['Connect a ChatGPT account in Providers.', '/settings/providers'],
    ['You are signed out. Sign in to continue.', '/settings/providers'],
    ['Authentication failed for this model.', '/settings/providers'],
    ['You do not have enough free credits to continue.', '/settings/providers/limits'],
    ['Your usage limit has been reached. Try again tomorrow.', '/settings/providers/limits']
]) {
    const activity = {...failure,detail}
    const rows = project([activity])
    assert.deepEqual(rows.map(r=>r.kind), ['message','activity'], 'a blocked prompt has no work timer')
    const html = renderToStaticMarkup(<MemoryRouter><TimelineIssueList activities={[activity]}/></MemoryRouter>)
    const expected = detail.startsWith('No ChatGPT account') ? 'No ChatGPT account available for this model.' : detail
    assert(html.includes(expected) && html.includes(`href="${route}"`), 'shows the reason and the correct provider settings action')
    assert.doesNotMatch(html,/Error occurred|Worked for|Check accounts and usage rules|Details/)
}
const task: AssistantActivity = {...failure, id:'command', turnTerminalOutcome:undefined, kind:'command', createdAt:'2026-12-19T10:33:00.500Z',payload:{command:'echo fixture',status:'completed'},tone:'tool'}
const mixed = project([{...failure,detail:'Insufficient credits.'},task])
assert.deepEqual(mixed.map(r=>r.kind), ['message','turn-work-summary','activity'])
assert.equal(mixed[1].kind==='turn-work-summary' && mixed[1].rows.length,1)
assert.equal(project([{...task,tone:'error',detail:'Authentication failed'}])[1].kind,'turn-work-summary')
console.log('Inline provider errors: prompt, settings destinations, retained work and command isolation passed')
