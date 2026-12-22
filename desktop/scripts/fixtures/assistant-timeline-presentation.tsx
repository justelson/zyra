import { forwardAssistantComposerWheel } from '../../src/renderer/src/pages/assistant/assistant-timeline-scroll-events'
import { createPendingAssistantUserMessage, useAssistantPendingMessages } from '../../src/renderer/src/pages/assistant/useAssistantPendingMessages'
import { createRef, useEffect, useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import type { LegendListRef } from '@legendapp/list/react'
import { AssistantVirtualTimeline } from '../../src/renderer/src/pages/assistant/AssistantVirtualTimeline'
import type { TimelineDisplayRow } from '../../src/renderer/src/pages/assistant/assistant-timeline-helpers'
import { TimelineTurnWorkSummary } from '../../src/renderer/src/pages/assistant/AssistantTimelineWorkSummary'
import { useAssistantVisibleText } from '../../src/renderer/src/pages/assistant/useAssistantVisibleText'
import { assistantStreamPresentation } from '../../src/renderer/src/lib/assistant/assistant-stream-presentation'
import type { AssistantDomainEvent } from '../../src/shared/assistant/contracts'
import { useAssistantQueuedComposer } from '../../src/renderer/src/pages/assistant/useAssistantQueuedComposer'
import { TimelineWorkingIndicator } from '../../src/renderer/src/pages/assistant/AssistantTimelineWorkingIndicator'
import { hasActiveAssistantCompaction } from '../../src/shared/assistant/compaction-state'
import { useNonPassiveWheel } from '../../src/renderer/src/lib/useNonPassiveWheel'
import { TimelineMessage } from '../../src/renderer/src/pages/assistant/AssistantTimelineRows'
import { projectVoiceLiveTimelineMessages } from '../../src/renderer/src/pages/assistant/assistant-voice-live-timeline'
import { TimelineVoiceTaskStatus } from '../../src/renderer/src/pages/assistant/AssistantTimelineVoiceTask'
import { AssistantTimeline } from '../../src/renderer/src/pages/assistant/AssistantTimeline'
import { VoiceAgentStatusSetting } from '../../src/renderer/src/pages/settings/VoiceAgentStatusSetting'
import { VOICE_AGENT_STATUS_STORAGE_KEY, writeVoiceAgentStatusPreference } from '../../src/renderer/src/pages/assistant/voice-agent-status-preference'
import { buildPromptWithContextFiles } from '../../src/renderer/src/pages/assistant/assistant-composer-utils'
import { getTimelineEntries, buildTimelineRows } from '../../src/renderer/src/pages/assistant/assistant-timeline-helpers'

const container = document.getElementById('root')!
const root = createRoot(container)
const listRef = createRef<LegendListRef>()
const scrollContainerRef = createRef<HTMLDivElement>()
const results: string[] = []
type TimelineProps = ComponentProps<typeof AssistantVirtualTimeline>
const pause = () => new Promise<void>(resolve => setTimeout(resolve, 20))

function check(condition: boolean, label: string) {
    if (!condition) throw new Error(label)
}

async function waitFor(condition: () => boolean, label: string) {
    const deadline = performance.now() + 2_000
    while (!condition() && performance.now() < deadline) await pause()
    if (!condition()) {
        const viewport = scrollContainerRef.current
        const state = listRef.current?.getState()
        throw new Error(`${label}: ${JSON.stringify({ scrollTop: viewport?.scrollTop, scrollHeight: viewport?.scrollHeight, clientHeight: viewport?.clientHeight, contentLength: state?.contentLength, scrollLength: state?.scrollLength })}`)
    }
}

function rows(key: string): TimelineDisplayRow[] {
    return (['user', 'assistant'] as const).map(role => {
        const id = `${key}-${role}`
        const createdAt = '2026-01-01T00:00:00.000Z'
        return {
            id, kind: 'message', createdAt,
            message: { id, role, text: `${role} greeting`, turnId: key, streaming: false, createdAt, updatedAt: createdAt }
        }
    })
}

function render(key: string, overrides: Partial<TimelineProps> = {}) {
    flushSync(() => root.render(<AssistantVirtualTimeline
        rows={rows(key)} windowKey={key} listRef={listRef} scrollContainerRef={scrollContainerRef}
        contentInsetEndAdjustment={0} isWorking={false} selectionHydrating={false} coldStart
        hasOlder={false} hasNewer={false} loadingOlder={false} loadingNewer={false}
        loadOlderError={null} loadNewerError={null} onLoadOlder={() => false}
        renderRow={row => row.kind === 'message' ? <p>{row.message.text}</p> : null}
        {...overrides}
    />))
}

function loading() {
    return container.textContent?.includes('Loading chat') === true
}

async function expectVisible(key: string, label: string) {
    await waitFor(() => {
        const message = container.querySelector(`[data-assistant-timeline-row-id="${key}-assistant"]`)
        return Boolean(message && getComputedStyle(message).visibility === 'visible' && !loading())
    }, label)
    results.push(label)
}

function DelayedLiveWork() {
    const [measured, setMeasured] = useState(false)
    useEffect(() => {
        const timer = window.setTimeout(() => setMeasured(true), 80)
        return () => window.clearTimeout(timer)
    }, [])
    return <TimelineTurnWorkSummary startedAt="2026-01-01T00:00:00Z" completedAt={null} running hasWork
        renderChildren={() => <div data-delayed-work-ready={measured} style={{ height: measured ? 6_000 : 120 }}>Late live work measurement</div>} />
}

let pendingSendApi: ReturnType<typeof useAssistantPendingMessages>
let acknowledgePendingSend: (messages: import('../../src/shared/assistant/contracts').AssistantMessage[]) => void
function PendingSendFixture() {
    const [canonical, setCanonical] = useState<import('../../src/shared/assistant/contracts').AssistantMessage[]>([])
    pendingSendApi = useAssistantPendingMessages('send-session', 'send-thread', canonical)
    acknowledgePendingSend = setCanonical
    return <>{pendingSendApi.messages.map(message => <TimelineMessage key={message.id} message={message} />)}</>
}

async function run() {
    const previousBridge = (window as any).devscope
    let resolveImage!: (value: unknown) => void
    ;(window as any).devscope = { assistant: { resolveClipboardAttachment: () => new Promise(resolve => { resolveImage = resolve }) } }
    const attachmentPrompt = buildPromptWithContextFiles('Inspect this image', [{ id: 'pending-image', path: 'clipboard://pending-image.png', name: 'pending-image.png', kind: 'image', source: 'paste', mimeType: 'image/png' }])
    flushSync(() => root.render(<TimelineMessage message={{id:'pending-image-message',role:'user',text:attachmentPrompt,turnId:'image-turn',streaming:false,createdAt:'2026-11-07T10:00:00Z',updatedAt:'2026-11-07T10:00:00Z'}} />))
    await pause()
    check(!container.textContent?.includes('Retry attachment') && !container.textContent?.includes('Cached image unavailable'), 'An unresolved attachment remains pending instead of flashing failure before lookup finishes')
    resolveImage({success:false,error:'Synthetic missing image'})
    await pause()
    check(container.textContent?.includes('Retry attachment') === true, 'A real missing attachment retains explicit recovery')
    results.push('Pending attachment lookup does not flash a failure; real failures remain recoverable')
    flushSync(() => root.render(<PendingSendFixture />))
    const thumbnail = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="116" height="84"><rect width="116" height="84" fill="#356b93"/><text x="58" y="45" text-anchor="middle" fill="white" font-size="11">Attachment</text></svg>')
    const sendInput = { sessionId:'send-session', threadId:'send-thread', prompt:'Queued image appears immediately', files:[{id:'preview',path:'clipboard://preview.png',name:'preview.png',kind:'image' as const,source:'paste' as const,mimeType:'image/png',previewDataUrl:thumbnail},{id:'text',path:'clipboard://context.txt',name:'context.txt',kind:'doc' as const,source:'paste' as const,mimeType:'text/plain',content:'Shared context'}],queueEntryId:'stable-entry',targetTurnId:'active-send-turn',startedAt:'2026-11-07T10:00:00Z' }
    const pendingSend = createPendingAssistantUserMessage(sendInput)
    flushSync(() => pendingSendApi.begin(pendingSend))
    check(container.textContent?.includes(sendInput.prompt) === true && container.querySelector('img')?.getAttribute('src') === thumbnail, 'The pending bubble and original attachment thumbnail render before delivery or resolution')
    const pendingCard = container.querySelector<HTMLElement>('[data-attachment-pending="true"]')
    check(container.querySelectorAll('[data-attachment-pending="true"]').length === 2, 'Image and text attachment previews both retain their pending presentation')
    check(pendingCard?.style.opacity === '0.55' && !container.textContent?.includes('Retry attachment'), 'The pending attachment is quietly dimmed without a false recovery action')
    flushSync(() => pendingSendApi.begin(createPendingAssistantUserMessage(sendInput)))
    check(container.querySelectorAll('[data-assistant-message-surface]').length === 1, 'A queued retry shares one stable message identity')
    flushSync(() => acknowledgePendingSend([{...pendingSend.message}]))
    await pause()
    check(container.querySelectorAll('[data-assistant-message-surface]').length === 1, 'The canonical acknowledgement replaces the pending bubble without duplication')
    resolveImage({success:true,path:thumbnail})
    await waitFor(() => !container.querySelector('[data-attachment-pending="true"]'), 'A loaded canonical attachment returns to normal opacity')
    const rejected = createPendingAssistantUserMessage({...sendInput,prompt:'Retain the draft after failure',queueEntryId:'rejected-entry',files:[]})
    flushSync(() => pendingSendApi.begin(rejected))
    check(container.textContent?.includes('Retain the draft after failure') === true, 'Plain pending sends are immediate too')
    flushSync(() => pendingSendApi.remove(rejected.message.id))
    check(!container.textContent?.includes('Retain the draft after failure'), 'An unaccepted or cancelled send removes only its pending projection')
    const replayed = createPendingAssistantUserMessage({...sendInput, prompt:'Provider-replayed instruction', queueEntryId:'replay-entry', targetTurnId:undefined, files:[]})
    flushSync(() => pendingSendApi.begin(replayed))
    flushSync(() => pendingSendApi.accept(replayed.message.id, 'admitted-turn'))
    const canonicalReplay = {...replayed.message, id:'pi-message:canonical-user', turnId:'admitted-turn'}
    flushSync(() => acknowledgePendingSend([canonicalReplay]))
    await pause()
    check(container.querySelectorAll('[data-assistant-message-surface]').length === 1, 'An admitted provider replay replaces the optimistic UUID')
    flushSync(() => acknowledgePendingSend([]))
    check(!container.textContent?.includes('Provider-replayed instruction'), 'A replayed pending bubble cannot resurrect when its canonical turn leaves the resident window')
    const repeated = createPendingAssistantUserMessage({...sendInput, prompt:canonicalReplay.text, queueEntryId:'repeat-entry', targetTurnId:'different-turn', files:[]})
    flushSync(() => { pendingSendApi.begin(repeated); acknowledgePendingSend([canonicalReplay]) })
    check(container.querySelectorAll('[data-assistant-message-surface]').length === 2, 'Identical instructions in different turns remain independent')
    flushSync(() => pendingSendApi.remove(repeated.message.id))
    ;(window as any).devscope = previousBridge
    results.push('Queued/plain pending bubbles, stable delivery identity, retained dim thumbnail, canonical replacement and failure cleanup')
    for (const coldStart of [true, false]) {
    let sparsePages = 0
    const showSparse = () => render(`sparse-history-${coldStart}`, { coldStart,
        rows: Array.from({ length: sparsePages + 1 }, (_, index) => sparsePages - index).flatMap(index => rows(`sparse-${index}`)),
        hasOlder: sparsePages < 60,
        onLoadOlder: async () => { sparsePages++; await pause(); showSparse(); return true },
        renderRow: row => row.kind === 'message' ? <p style={{height:36,margin:0}}>{row.message.text}</p> : null
    })
    showSparse()
    await waitFor(() => sparsePages > 3 && !loading(), 'Short initial pages fill the viewport beyond the old three-page cutoff without scrolling')
    await waitFor(() => {
        const viewport = scrollContainerRef.current
        return Boolean(viewport && viewport.scrollHeight > viewport.clientHeight && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 2)
    }, 'The filled short-turn history is aligned at the bottom before it is shown')
    check(sparsePages < 60, 'Initial backfill stops once the viewport and context are filled')
    results.push(`${coldStart ? 'Cold' : 'Cached'} sparse history fills the measured viewport, exceeds three pages when needed, and opens at the true bottom`)
    }


    // Real React, LegendList, layout and animation frames; no mocked readiness state.
    render('first')
    await expectVisible('first', 'A cold one-turn chat reveals without a further render or user input')
    const originalList = listRef.current

    render('second')
    await expectVisible('second', 'Switching the reused timeline completes the new presentation')
    check(originalList === listRef.current, 'Chat switching must preserve the virtual list instance')

    const rapidLongRows = Array.from({ length: 80 }, (_, index) => rows(`rapid-long-${index}`)).flat()
    const rapidShortRows: TimelineDisplayRow[] = [...rows('rapid-short'), {
        kind: 'turn-work-summary', id: 'rapid-short-work', createdAt: '2026-01-01T00:00:01.000Z', turnId: 'rapid-short',
        startedAt: '2026-01-01T00:00:00.000Z', completedAt: null, running: true, terminalResponseVisible: false, outcome: null, rows: [], liveNarrationRow: null
    }]
    const rapidRenderer = (row: TimelineDisplayRow) => row.kind === 'turn-work-summary'
        ? <TimelineTurnWorkSummary startedAt={row.startedAt} completedAt={null} running hasWork renderChildren={() => <p>Current short-chat action</p>} />
        : <div style={{ height: 100 }}>{row.kind === 'message' ? row.message.text : ''}</div>
    for (let index = 0; index < 12; index++) {
        render('rapid-long', { rows: rapidLongRows, renderRow: rapidRenderer, coldStart: false })
        await new Promise(resolve => setTimeout(resolve, index % 3))
        render('rapid-short', { rows: rapidShortRows, renderRow: rapidRenderer, coldStart: false, isWorking: true })
        await new Promise(resolve => setTimeout(resolve, index % 2))
    }
    await waitFor(() => {
        const user = container.querySelector<HTMLElement>('[data-assistant-timeline-row-id="rapid-short-user"]')
        const assistant = container.querySelector<HTMLElement>('[data-assistant-timeline-row-id="rapid-short-assistant"]')
        const viewport = scrollContainerRef.current
        return Boolean(user && assistant && viewport && getComputedStyle(user).visibility === 'visible'
            && user.getBoundingClientRect().bottom > viewport.getBoundingClientRect().top
            && assistant.getBoundingClientRect().bottom > viewport.getBoundingClientRect().top
            && viewport.scrollHeight <= viewport.clientHeight + 2 && !loading())
    }, 'Rapid long/working-short switches retain the conversation and discard old virtual-list space')
    check(listRef.current === originalList, 'Rapid switching continues reusing the list without a remount workaround')
    results.push('Repeated rapid switches preserve messages, live work, and current-chat list geometry')

    render('hydrating', { rows: [], selectionHydrating: true })
    await pause()
    check(loading(), 'A chat with pending hydration stays in its loading presentation')
    render('hydrating')
    await expectVisible('hydrating', 'Delayed hydration reveals the newly received messages')

    let pageRequests = 0
    let resolvePage!: (accepted: boolean) => void
    const page = new Promise<boolean>(resolve => { resolvePage = resolve })
    render('paging', { hasOlder: true, onLoadOlder: () => { pageRequests++; return page } })
    await waitFor(() => pageRequests === 1, 'The underfilled initial viewport requests older history')
    check(loading(), 'Initial paging keeps the incomplete one-turn view hidden')
    render('paging', { rows: [...rows('older'), ...rows('paging')] })
    resolvePage(true)
    await expectVisible('paging', 'The completed initial page reveals the filled timeline')
    check(pageRequests === 1, 'Initial history requests cannot overlap')

    render('failed-page', { hasOlder: true, onLoadOlder: async () => { throw new Error('Page unavailable') } })
    await expectVisible('failed-page', 'A failed older page still reveals the available messages')

    let resolveAbandonedPage!: (accepted: boolean) => void
    let abandonedPageStarted = false
    const abandonedPage = new Promise<boolean>(resolve => { resolveAbandonedPage = resolve })
    render('abandoned', { hasOlder: true, onLoadOlder: () => { abandonedPageStarted = true; return abandonedPage } })
    await waitFor(() => abandonedPageStarted, 'The old chat starts paging')
    render('current', { rows: [], selectionHydrating: true })
    resolveAbandonedPage(true)
    await pause()
    check(loading(), 'An abandoned page cannot reveal the next chat before it hydrates')
    render('current')
    await expectVisible('current', 'Navigation during paging leaves the current chat usable')
    const historyRows = Array.from({ length: 80 }, (_, index) => rows(`send-history-${index}`)).flat()
    const renderTallRow = (row: TimelineDisplayRow) => <div style={{ height: 120 }}>{row.kind === 'message' ? row.message.text : 'Current work'}</div>
    const distanceFromEnd = () => {
        const element = scrollContainerRef.current!
        return element.scrollHeight - element.scrollTop - element.clientHeight
    }
    let reads = 0
    let pendingViewport: Parameters<NonNullable<TimelineProps['onLoadOlder']>>[1]
    const paging: Partial<TimelineProps> = {
        rows: historyRows, renderRow: renderTallRow, coldStart: false, hasOlder: true,
        onLoadOlder: (_, readViewport) => {
            reads++
            pendingViewport = readViewport
            return true
        }
    }
    render('paging', paging)
    await waitFor(() => !loading() && distanceFromEnd() < 2, 'Paging fixture opens at the end')
    await pause()
    const reader = scrollContainerRef.current!
    forwardAssistantComposerWheel(reader, -900)
    reader.scrollTop = 150
    await pause()
    render('paging', { ...paging, rows: [...historyRows, ...rows('appended')] })
    await pause()
    check(distanceFromEnd() > 500, 'Scrolling over the composer detaches live follow')
    reader.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }))
    await pause()
    check(reads === 1 && pendingViewport?.()?.nearEdge, 'A page can read the current visible range before commit ' + JSON.stringify({ reads, top: reader.scrollTop, state: listRef.current?.getState().scroll, visible: pendingViewport?.() }))
    render('paging', { ...paging, loadingOlder: true })
    await pause()
    render('paging', { ...paging, rows: [...rows('prepended'), ...historyRows] })
    await pause()
    await pause()
    check(reads === 1, 'Rerendering a loaded page cannot chain another request on stale velocity')
    reader.dispatchEvent(new WheelEvent('wheel', { deltaY: 140 }))
    check(pendingViewport?.() === null, 'Reversing direction invalidates the in-flight page')
    results.push('Composer scroll, visible range, one fetch per gesture sample and reversal during paging')

    render('send-regression', { rows: historyRows, renderRow: renderTallRow, coldStart: false })
    await waitFor(() => Boolean(scrollContainerRef.current) && distanceFromEnd() < 96, 'The scroll fixture opens at the latest message')
    const viewport = scrollContainerRef.current!
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
    viewport.scrollTop = 1_000
    await waitFor(() => distanceFromEnd() > 500, 'Reading an older prompt deliberately leaves end-follow')
    await pause()
    render('send-regression', { rows: historyRows, renderRow: renderTallRow, coldStart: false, followLatestRequestKey: 'send:one' })
    const newPromptRows = [...historyRows, rows('new-prompt')[0]!]
    render('send-regression', { rows: newPromptRows, renderRow: renderTallRow, coldStart: false, isWorking: true, followLatestRequestKey: 'send:one' })
    await waitFor(() => distanceFromEnd() < 96, 'Sending a prompt resumes the latest edge instead of restoring an older prompt anchor')
    results.push('Sending from history abandons the previous prompt anchor and follows the new prompt')
    render('send-regression', { rows: [...newPromptRows, rows('new-prompt')[1]!], renderRow: renderTallRow, coldStart: false, isWorking: true, followLatestRequestKey: 'send:one' })
    await waitFor(() => distanceFromEnd() < 96, 'New updates remain visible after the send realigns the list')
    results.push('Follow-end remains active as the new response grows')
    const responseRows = [...newPromptRows, rows('new-prompt')[1]!]
    const renderVeryTallRow = (row: TimelineDisplayRow) => <div style={{ height: row.id === 'new-prompt-assistant' ? 2_000 : 120 }}>{row.kind === 'message' ? row.message.text : 'Current work'}</div>
    render('send-regression', { rows: responseRows.map(row => row.id === 'new-prompt-assistant' && row.kind === 'message' ? { ...row, message: { ...row.message, text: 'A much longer response', updatedAt: '2026-01-01T00:00:02.000Z' } } : row), renderRow: renderVeryTallRow, coldStart: false, isWorking: true, followLatestRequestKey: 'send:one' })
    await waitFor(() => distanceFromEnd() < 2, 'A response taller than the viewport cannot break active end-follow')
    results.push('Large response inserts and late row measurements keep the live edge visible')

    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
    viewport.scrollTop = 1_000
    await pause()
    const readingPosition = viewport.scrollTop
    render('send-regression', { rows: [...responseRows, rows('later-update')[1]!], renderRow: renderVeryTallRow, coldStart: false, isWorking: true, followLatestRequestKey: 'send:one' })
    await pause()
    check(distanceFromEnd() > 500 && Math.abs(viewport.scrollTop - readingPosition) < 2, `New response updates cannot steal the viewport after deliberate upward navigation: before=${readingPosition}, after=${viewport.scrollTop}, gap=${distanceFromEnd()}`)
    results.push('Manual history reading remains anchored until a fresh send or latest request')

    const anchor = viewport.querySelector<HTMLElement>('[data-assistant-timeline-row-id]')!
    anchor.dispatchEvent(new CustomEvent('assistant:timeline-disclosure-toggle', { bubbles: true, detail: { anchor, duration: 600 } }))
    render('send-regression', { rows: [...responseRows, rows('second-send')[0]!], renderRow: renderTallRow, coldStart: false, isWorking: true, followLatestRequestKey: 'send:two' })
    await waitFor(() => distanceFromEnd() < 2, 'A fresh send clears an older disclosure anchor')
    await new Promise(resolve => setTimeout(resolve, 750))
    check(distanceFromEnd() < 2, 'An older disclosure timeout cannot snap back after the send')
    results.push('Pending disclosure anchoring cannot reclaim the viewport after a second prompt')

    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
    viewport.scrollTop = 1_000
    await pause()
    viewport.dispatchEvent(new CustomEvent('assistant:timeline-follow-end', { detail: { animated: false } }))
    await waitFor(() => distanceFromEnd() < 2, 'The latest button explicitly resumes end-follow')
    render('send-regression', { rows: [...responseRows, ...rows('second-send'), rows('after-latest')[1]!], renderRow: renderTallRow, coldStart: false, isWorking: true, followLatestRequestKey: 'send:two' })
    await waitFor(() => distanceFromEnd() < 2, 'Updates keep following after clicking the latest button')
    results.push('The latest button restores ongoing follow rather than behaving like a history jump')

    render('focused-history', { rows: historyRows, renderRow: renderTallRow, coldStart: false, focusMessageId: 'send-history-20-user' })
    await listRef.current?.scrollToIndex({ index: 40, viewPosition: 0.5, animated: false })
    await new Promise(resolve => setTimeout(resolve, 150))
    check(distanceFromEnd() > 500, 'Opening an explicit search result cannot be overridden by startup end alignment')
    const focused = container.querySelector<HTMLElement>('[data-assistant-timeline-row-id="send-history-20-user"]')!
    check(focused && focused.getBoundingClientRect().bottom > scrollContainerRef.current!.getBoundingClientRect().top
        && focused.getBoundingClientRect().top < scrollContainerRef.current!.getBoundingClientRect().bottom, 'The requested older message remains in view')
    results.push('Explicit message-search navigation keeps ownership instead of snapping to the live end')

    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
    viewport.scrollTop = 1_000
    await pause()
    const liveRows = [...Array.from({ length: 30 }, (_, index) => rows(`working-history-${index}`)).flat(), ...rows('live-working')]
    const liveRenderer = (row: TimelineDisplayRow) => <div style={{ height: row.id === 'live-working-assistant' ? 3_000 : 120 }}>{row.kind === 'message' ? row.message.text : 'Live work'}</div>
    render('live-working-chat', { rows: liveRows, renderRow: liveRenderer, isWorking: true, coldStart: false })
    await waitFor(() => distanceFromEnd() < 2, 'Opening a working chat reaches the latest work instead of its prompt')
    render('live-working-chat', { rows: [...liveRows, rows('live-new-update')[1]!], renderRow: liveRenderer, isWorking: true, coldStart: false })
    await waitFor(() => distanceFromEnd() < 2, 'The reopened working chat continues following new updates')
    results.push('Switching from history into an already-working chat reaches and follows the live end')

    const summaryRows: TimelineDisplayRow[] = liveRows.map(row => row.id === 'live-working-assistant'
        ? { id: row.id, kind: 'turn-work-summary', createdAt: row.createdAt, turnId: 'live-working', startedAt: '2026-01-01T00:00:00Z', completedAt: null, running: true, terminalResponseVisible: false, outcome: null, rows: [], liveNarrationRow: null }
        : row)
    const summaryRenderer = (row: TimelineDisplayRow) => row.kind === 'turn-work-summary'
        ? <TimelineTurnWorkSummary key={row.id} startedAt={row.startedAt} completedAt={row.completedAt} running={row.running} outcome={row.outcome} hasWork collapseForTerminalResponse={row.terminalResponseVisible}
            renderChildren={() => <div style={{ height: 3_000 }}>Latest agent work</div>} />
        : liveRenderer(row)
    let reopenDisclosures = 0
    const countReopenDisclosure = () => { reopenDisclosures++ }
    container.addEventListener('assistant:timeline-disclosure-toggle', countReopenDisclosure)
    render('live-summary-chat', { rows: summaryRows, renderRow: summaryRenderer, isWorking: true, coldStart: false })
    const restoredPanel = container.querySelector<HTMLElement>('[data-assistant-work-summary-shell] [data-state]')!
    check(restoredPanel?.getAttribute('data-state') === 'open' && restoredPanel.getBoundingClientRect().height >= 3_000, 'Restored work has its real height on the first committed layout')
    await new Promise(resolve => setTimeout(resolve, 500))
    check(distanceFromEnd() < 2, 'Opening actual live work does not replay its disclosure or leave the viewport at the prompt')
    check(reopenDisclosures === 0, 'Reopening existing work never replays an expansion event')
    container.removeEventListener('assistant:timeline-disclosure-toggle', countReopenDisclosure)
    results.push('Reopening real expanded work has its full height immediately without a prompt-first expansion')
    render('live-summary-chat', { rows: summaryRows.map(row => row.kind === 'turn-work-summary' ? {...row, terminalResponseVisible:true} : row), renderRow: summaryRenderer, isWorking:true, coldStart:false })
    await new Promise(resolve => setTimeout(resolve, 320))
    check(container.querySelector('[data-assistant-work-summary-shell] button')?.getAttribute('aria-expanded') === 'false', 'A final phase collapses work before the turn settles')
    check(container.querySelector('[data-assistant-work-summary-shell] button')?.textContent?.includes('Working for') === true, 'A live turn keeps the timed work label')
    render('live-summary-chat', { rows: summaryRows, renderRow: summaryRenderer, isWorking:true, coldStart:false })
    await new Promise(resolve => setTimeout(resolve, 450))
    check(container.querySelector('[data-assistant-work-summary-shell] button')?.getAttribute('aria-expanded') === 'true', 'Steering back into active work restores the disclosure')
    const topBeforeStop = scrollContainerRef.current!.scrollTop
    render('live-summary-chat', { rows: summaryRows.map(row => row.kind === 'turn-work-summary' ? { ...row, running: false, outcome: 'interrupted', completedAt: '2026-01-01T00:00:01Z' } : row), renderRow: summaryRenderer, isWorking: false, coldStart: false })
    await new Promise(resolve => setTimeout(resolve, 450))
    check(container.querySelector('[data-assistant-work-summary-shell] [data-state]')?.getAttribute('data-state') === 'open', 'Stop preserves the expanded partial work')
    check(Math.abs(scrollContainerRef.current!.scrollTop - topBeforeStop) < 2, 'Stop does not run completion alignment or move the viewport')
    results.push('Stopping preserves disclosure, partial work and scroll position')

    for (let attempt = 0; attempt < 8; attempt++) {
        scrollContainerRef.current!.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
        scrollContainerRef.current!.scrollTop = 1_000
        await pause()
        render('other-chat', { coldStart: false })
        await expectVisible('other-chat', 'The intervening chat is readable')
        render('reopened-delayed-work', { rows: liveRows, isWorking: true, coldStart: false,
            renderRow: row => row.id === 'live-working-assistant' ? <DelayedLiveWork /> : liveRenderer(row) })
        await waitFor(() => Boolean(container.querySelector('[data-delayed-work-ready="true"]')), 'Delayed work content has mounted')
        await waitFor(() => {
            const work = container.querySelector<HTMLElement>('[data-assistant-timeline-row-id="live-working-assistant"]')
            return Boolean(work && work.getBoundingClientRect().height >= 6_000 && distanceFromEnd() < 2)
        }, 'Repeated reopening follows the actual end after late work measurements settle')
        await new Promise(resolve => setTimeout(resolve, 100))
        check(distanceFromEnd() < 2, 'Settled late work cannot reclaim the old prompt position')
        check(listRef.current === originalList, 'Working-chat reopening preserves the list instance')
    }
    results.push('Eight working-chat reopens abandon old reading positions and follow delayed 6000px work layouts')

    for (const working of [false, true]) {
        const key = `late-history-${working}`
        render(key, { rows: [], selectionHydrating: true, isWorking: working })
        await new Promise(resolve => setTimeout(resolve, 120))
        render(key, { rows: liveRows, renderRow: liveRenderer, selectionHydrating: false, isWorking: working })
        await waitFor(() => distanceFromEnd() < 2, 'Hydrated long history opens at the actual latest edge')
    }
    results.push('Late completed and working history both open at the latest content')

    const completionStyle = document.createElement('style')
    completionStyle.textContent = '[data-state]{display:grid;transition:grid-template-rows .26s ease}[data-state="open"]{grid-template-rows:1fr}[data-state="closed"]{grid-template-rows:0fr}[data-state]>div{min-height:0;overflow:hidden}'
    document.head.append(completionStyle)
    const finishedRows: TimelineDisplayRow[] = [rows('background-completion')[0]!, {
        kind: 'turn-work-summary', id: 'background-completion-work', createdAt: '2026-01-01T00:00:00Z',
        turnId: 'background-completion', startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:13:57Z',
        running: false, outcome: 'completed', rows: []
    }, rows('background-completion')[1]!]
    const finishedRenderer = (row: TimelineDisplayRow) => row.kind === 'turn-work-summary'
        ? <TimelineTurnWorkSummary key={row.id} startedAt={row.startedAt} completedAt={row.completedAt} running={row.running}
            hasWork outcome={row.outcome} renderChildren={() => <div style={{height: 6000}}>Working tool output</div>} />
        : <div style={{height: 80}}>{row.kind === 'message' ? row.message.text : ''}</div>
    for (let attempt = 0; attempt < 12; attempt++) {
        render('background-completion', { rows: finishedRows.slice(0, 2).map(row => row.kind === 'turn-work-summary' ? {...row, running: true, completedAt: null, outcome: null} : row), isWorking: true, renderRow: finishedRenderer, coldStart: false })
        await pause()
        // Settings unmounts Chat while its server work continues.
        if (attempt % 2 === 0) flushSync(() => root.render(<div>Settings</div>))
        else render('intervening-chat', { coldStart: false })
        render('background-completion', { rows: finishedRows, renderRow: finishedRenderer, coldStart: false })
        await waitFor(() => {
            const answer = container.querySelector<HTMLElement>('[data-assistant-timeline-row-id="background-completion-assistant"]')
            const viewport = scrollContainerRef.current
            return Boolean(answer && viewport && answer.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom + 2
                && answer.getBoundingClientRect().top >= viewport.getBoundingClientRect().top && distanceFromEnd() < 2)
        }, 'Returning after background completion reveals the final answer beside collapsed work')
    }
    completionStyle.remove()
    results.push('Settings/chat navigation across background completion retains the visible final answer without blank virtual space')

    const messageId = 'reopened-response'
    const ingest = (type: string, payload: Record<string, unknown>) => flushSync(() => assistantStreamPresentation.ingestEvent({
        type, payload: { messageId, ...payload }
    } as AssistantDomainEvent))
    let presentation: ReturnType<typeof useAssistantVisibleText>
    function Response({ text, streaming }: { text: string; streaming: boolean }) {
        presentation = useAssistantVisibleText({ streamId: messageId, channel: 'message', text, streaming, mode: 'stream' })
        return <p>{presentation.text}</p>
    }
    assistantStreamPresentation.clear()
    ingest('thread.message.assistant.delta', { delta: 'Partial response' })
    ingest('thread.message.assistant.completed', { text: 'Partial response, now fully complete.' })
    flushSync(() => root.render(<Response text="Partial response" streaming />))
    check(presentation!.text === 'Partial response, now fully complete.' && !presentation!.presenting,
        'Reopening a cached completed response shows all text immediately without replay')
    flushSync(() => root.render(<div />))
    assistantStreamPresentation.clear()
    ingest('thread.message.assistant.delta', { delta: 'The work so far.' })
    flushSync(() => root.render(<Response text="The work so far." streaming />))
    check(presentation!.text === 'The work so far.', 'Reopened live text catches up immediately')
    ingest('thread.message.assistant.delta', { delta: ' New live update.' })
    check(presentation!.text === 'The work so far.' && presentation!.presenting, 'New live updates still animate')
    await waitFor(() => presentation!.text === 'The work so far. New live update.', 'New live updates drain normally')
    results.push('Completed history is immediate, reopened live text catches up, and new deltas keep streaming')

    const voiceStartedAt = '2026-10-04T10:00:00.000Z'
    const firstSpeech = projectVoiceLiveTimelineMessages({ transcript: [{ id: 'voice-intro', role: 'assistant', text: 'I will check', final: false }], canonicalMessages: [], voiceStartedAt, nowMs: Date.parse(voiceStartedAt) + 1000 })
    const task = { id: 'primary-task', kind: 'voice.strong-task', tone: 'tool' as const, summary: 'Primary agent working', turnId: 'primary-task', createdAt: '2026-10-04T10:00:02.000Z', payload: { status: 'running' } }
    const showVoice = (speech: typeof firstSpeech) => render('voice-stream', {
        rows: buildTimelineRows(getTimelineEntries(speech.messages, [task]), false, null),
        renderRow: row => row.kind === 'message' ? <TimelineMessage message={row.message} /> : row.kind === 'activity' ? <TimelineVoiceTaskStatus activity={row.activity} /> : null
    })
    showVoice(firstSpeech)
    await waitFor(() => Boolean(container.querySelector('[data-assistant-streaming-markdown]')) && container.textContent!.includes('I will check'), 'Assistant speech renders before completion in the real chat rail')
    const continuedSpeech = projectVoiceLiveTimelineMessages({ transcript: [{ id: 'voice-intro', role: 'assistant', text: 'I will check the available plugins.', final: false }], canonicalMessages: [], activities: [task], voiceStartedAt, previousAnchors: firstSpeech.anchors, nowMs: Date.parse(voiceStartedAt) + 3000 })
    showVoice(continuedSpeech)
    await waitFor(() => container.textContent!.includes('I will check the available plugins.'), 'Assistant speech grows live as more words arrive')
    check(container.textContent!.indexOf('I will check') < container.textContent!.indexOf('Primary agent working'), 'The primary task stays below its spoken introduction')
    results.push('Real Voice message rows stream unfinished assistant words above primary-agent activity')

    localStorage.removeItem(VOICE_AGENT_STATUS_STORAGE_KEY)
    const completedTask = { ...task, payload: { status: 'completed', startedAt: task.createdAt, completedAt: '2026-10-04T10:00:06.000Z' } }
    function VoiceStatusHarness() {
        return <><VoiceAgentStatusSetting /><div style={{ height: 500 }}><AssistantTimeline messages={continuedSpeech.messages} activities={[completedTask]} windowKey="voice-status-preference" /></div></>
    }
    flushSync(() => root.render(<VoiceStatusHarness />))
    await pause()
    check(!container.textContent!.includes('Primary agent finished'), 'Voice agent completion rows are absent by default in the actual timeline')
    check(container.textContent!.includes('I will check the available plugins.'), 'Hiding agent status preserves the spoken reply')
    const statusToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Show voice agent status"]')
    check(statusToggle && statusToggle.getAttribute('aria-checked') === 'false', 'The real Settings toggle starts off')
    flushSync(() => statusToggle!.click())
    await waitFor(() => container.textContent!.includes('Primary agent finished'), 'Opting in immediately reveals retained statuses in the actual timeline')
    check(localStorage.getItem(VOICE_AGENT_STATUS_STORAGE_KEY) === 'true', 'Settings opt-in persists on this device')
    flushSync(() => root.render(<div />))
    flushSync(() => root.render(<VoiceStatusHarness />))
    await waitFor(() => container.textContent!.includes('Primary agent finished'), 'Opt-in survives leaving and reopening the voice chat')
    flushSync(() => container.querySelector<HTMLButtonElement>('button[aria-label="Show voice agent status"]')!.click())
    await waitFor(() => !container.textContent!.includes('Primary agent finished'), 'Turning status off removes the rows immediately')
    check(container.textContent!.includes('I will check the available plugins.'), 'Toggle changes never remove conversation text')
    writeVoiceAgentStatusPreference(false)
    results.push('Voice status defaults off; the real Settings toggle persists and changes actual timeline rows without removing speech')

    const sent: string[] = []
    let interrupted = 0
    let queued: ReturnType<typeof useAssistantQueuedComposer>
    function Composer({ compacting }: { compacting: boolean }) {
        queued = useAssistantQueuedComposer({
            selectedSessionId: 'compaction-chat',
            sessionStates: [{ sessionId: 'compaction-chat', threadState: 'ready', latestTurnId: 'compacting-turn', latestTurnState: compacting ? 'running' : 'completed',
                pendingApprovalCount: 0, pendingUserInputCount: 0, compacting }],
            isAssistantBusy: false, commandPending: false, isThreadWorking: false,
            activeTurnId: 'previous-turn', busyMessageMode: 'steer',
            dispatchPrompt: async (_id, prompt, files) => { sent.push(`${prompt}:${files.length}`); return true },
            interruptTurn: async () => { interrupted++ }
        })
        return <div>{queued.queuedComposerMessageItems.map(item => <p key={item.id}>{item.prompt}</p>)}
            <TimelineWorkingIndicator startedAt="2026-01-01T00:00:00Z" label={compacting ? 'Letting compaction finish' : 'Working...'} />
        </div>
    }
    const compaction = { id: 'compaction', kind: 'context.compaction', tone: 'tool', summary: 'AUTO-COMPACTING',
        createdAt: '2026-01-01T00:00:00Z', payload: { status: 'running' } } as const
    check(hasActiveAssistantCompaction([compaction]), 'Projected running compaction is recognized')
    flushSync(() => root.render(<Composer compacting />))
    check(await queued!.handleSendPrompt('next request', [{ id: 'file', name: 'example.ts', path: 'example.ts' } as any],
        { dispatchMode: 'force' } as any), 'Send accepts a message during compaction')
    await pause()
    check(sent.length === 0 && interrupted === 0, 'Sending during compaction waits without force-aborting maintenance')
    check(queued!.queuedComposerMessageItems[0]?.status === 'compacting' && container.textContent!.includes('Letting compaction finish'),
        'The accepted message remains visible with the compaction waiting status')
    await queued!.handleForceQueuedMessage(queued!.queuedComposerMessageItems[0]!.id)
    await pause()
    check(interrupted === 0 && sent.length === 0, 'Even a force attempt cannot cancel ongoing compaction')
    const finished = { ...compaction, payload: { status: 'completed' } }
    check(!hasActiveAssistantCompaction([finished]), 'The projected completion clears compaction availability')
    flushSync(() => root.render(<Composer compacting={false} />))
    await waitFor(() => sent.length === 1 && queued!.queuedComposerMessageCount === 0, 'Compaction completion dispatches the accepted message once')
    check(sent[0] === 'next request:1', 'Queued message text and attachments survive compaction')
    check(container.textContent!.includes('Working for') && !container.textContent!.includes('Letting compaction finish'),
        'The status changes to Working after compaction')
    results.push('Send during compaction accepts and retains the message, never interrupts, then dispatches once with its attachments')
    flushSync(() => root.render(<TimelineTurnWorkSummary startedAt="2026-01-01T00:00:00Z" completedAt={null}
        running statusLabel="Letting compaction finish" renderChildren={() => <div>Prior turn context maintenance</div>} />))
    check(container.textContent!.includes('Letting compaction finish') && !container.textContent!.includes('Working for'),
        'A prior turn still marked running shows compaction waiting rather than falsely starting new work')

    let wheelCalls = 0
    function WheelSurface({ enabled = true }: { enabled?: boolean }) {
        const ref = useNonPassiveWheel<HTMLDivElement>(enabled ? event => { event.preventDefault(); wheelCalls++ } : undefined)
        return <div ref={ref}>Composer wheel surface</div>
    }
    flushSync(() => root.render(<WheelSurface />))
    const wheelElement = container.firstElementChild!
    const event = new WheelEvent('wheel', { cancelable: true, bubbles: true, deltaY: 40 })
    check(!wheelElement.dispatchEvent(event) && event.defaultPrevented && wheelCalls === 1,
        'Composer wheel routing can prevent the native default without a passive listener warning')
    flushSync(() => root.render(<WheelSurface enabled={false} />))
    check(wheelElement.dispatchEvent(new WheelEvent('wheel', { cancelable: true, bubbles: true, deltaY: 40 })),
        'Disabling wheel forwarding restores normal native handling')
    flushSync(() => root.render(<div />))
    wheelElement.dispatchEvent(new WheelEvent('wheel', { cancelable: true, bubbles: true, deltaY: 40 }))
    check(wheelCalls === 1, 'Unmounted wheel surfaces release their listener')
    results.push('Composer wheel forwarding is cancelable, updates without duplicate listeners, and cleans up on unmount')
    root.unmount()
    return results
}

Object.assign(window, { timelinePresentationCheck: run() })

let previewRoot: ReturnType<typeof createRoot> | null = null
Object.assign(window, { attachmentPresentationPreview: async (ready: boolean) => {
    previewRoot?.unmount()
    previewRoot = createRoot(container)
    let resolve!: (value: unknown) => void
    ;(window as any).devscope = { assistant: { resolveClipboardAttachment: () => new Promise(done => { resolve = done }) } }
    document.body.style.cssText = 'background:var(--color-bg);color:var(--color-text);font-family:system-ui'
    const thumbnail = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="280" height="180"><rect width="280" height="180" fill="#243d52"/><path d="M0 155L85 60L150 120L200 80L280 165V180H0Z" fill="#81a7bd"/><circle cx="220" cy="42" r="18" fill="#f2c386"/></svg>')
    flushSync(() => previewRoot!.render(<main style={{maxWidth:760,margin:'60px auto',padding:'0 24px'}}><PendingSendFixture /></main>))
    const pending = createPendingAssistantUserMessage({sessionId:'send-session',threadId:'send-thread',prompt:'Can you check this screenshot?',files:[{id:'visual',path:'clipboard://screenshot.png',name:'Screenshot.png',kind:'image',source:'paste',mimeType:'image/png',previewDataUrl:thumbnail}],targetTurnId:'visual-turn',startedAt:'2026-11-07T10:00:00Z'})
    flushSync(() => pendingSendApi.begin(pending))
    await pause()
    if (ready) {
        flushSync(() => acknowledgePendingSend([{...pending.message}]))
        resolve({success:true,path:thumbnail})
        await waitFor(() => !container.querySelector('[data-attachment-pending="true"]'), 'Visual ready attachment loads')
    }
    await new Promise(done => setTimeout(done, 220))
    check(document.documentElement.scrollWidth <= innerWidth, 'Attachment preview fits the viewport')
} })
