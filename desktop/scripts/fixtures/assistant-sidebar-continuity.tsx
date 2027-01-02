import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Bot } from 'lucide-react'
import { SidebarRowContext } from '../../src/renderer/src/components/ui-parts/SidebarRowContents'
import { validateRowLayout, type SidebarRowLayout } from '../../src/shared/sidebar-row-layout'
import type { UiPartConfig } from '../../src/shared/ui-parts'
import { rowStyle } from '../../src/renderer/src/components/ui-parts/row-style'
import { AssistantConversationHeader } from '../../src/renderer/src/pages/assistant/AssistantConversationHeader'
import { AssistantAgentInboxSidebar } from '../../src/renderer/src/pages/assistant/AssistantAgentInboxSidebar'
import { RailButton } from '../../src/renderer/src/pages/assistant/AssistantRailButton'
import { AssistantTimelineThreadMessage } from '../../src/renderer/src/pages/assistant/AssistantTimelineThreadMessage'
import { TimelineMessage } from '../../src/renderer/src/pages/assistant/AssistantTimelineRows'
import { TimelineTurnWorkSummary } from '../../src/renderer/src/pages/assistant/AssistantTimelineWorkSummary'
import { buildTimelineRows, getTimelineEntries } from '../../src/renderer/src/pages/assistant/assistant-timeline-helpers'
import { groupTimelineRowsIntoWorkSummaries } from '../../src/renderer/src/pages/assistant/assistant-turn-work'
import { projectThreadMessage } from '../../src/shared/assistant/thread-message'
import { applyAssistantDomainEvents, createDefaultAssistantSnapshot } from '../../src/shared/assistant/projector'
import { assistantStore } from '../../src/renderer/src/lib/assistant/assistant-store-core'
import type { AssistantSession, AssistantThread } from '../../src/shared/assistant/contracts'
import { checkVoiceRecorderInput } from './voice-recorder-input'
import { checkConversationMarkers } from './conversation-markers'
import { useAssistantThreadView } from '../../src/renderer/src/pages/assistant/useAssistantThreadView'
import { getAssistantChatNavigationSnapshot, performAssistantChatOrderOperation } from '../../src/renderer/src/pages/assistant/assistant-chat-navigation'
import { cycleAssistantChat, selectAssistantChatAt } from '../../src/renderer/src/pages/assistant/assistant-chat-cycling'
import { setAssistantInboxGroupOrder } from '../../src/renderer/src/pages/assistant/assistant-agent-inbox-order'

const root = createRoot(document.getElementById('root')!)
const now = new Date().toISOString()
const results: string[] = []
const sleep = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))
function check(value: unknown, label: string) {
    if (!value) throw new Error(label)
    document.documentElement.dataset.sidebarCheckpoint = label.slice(0, 160)
}
async function waitForCheck(condition: () => boolean, label: string) {
    const deadline = performance.now() + 2000
    while (!condition() && performance.now() < deadline) await sleep(30)
    check(condition(), label)
}
async function movePointer(x: number, y: number, click = false, eventType?: 'mouseDown' | 'mouseUp', keyCode?: string) {
    const request = { x, y, click, eventType, keyCode, done: false }
    ;(window as any).sidebarPointerRequest = request
    for (let frame = 0; !request.done && frame < 120; frame++) await sleep(16)
    check(request.done, 'Hidden Electron delivered the pointer event')
}
function header(displayMode: 'minimal' | 'detailed', isAgent = true) {
    const thread = sessions.find(item => item.id === 'child')!.threads[0]
    return <div className="h-10 w-[640px] [--accent-secondary:var(--color-secondary)]" data-header-fixture>
        <AssistantConversationHeader displayMode={displayMode} rightPanelOpen={false} rightPanelMode="none"
            selectedSessionTitle="Hi" canonicalThreadId={thread.id} canonicalPresence={thread.canonicalPresence}
            activeThreadIsSubagent={isAgent} activeThreadLabel="Xara" selectedProjectTooltip="" selectedProjectPath={null}
            latestProjectLabel="" projectDirectoryLocked={false} onCreateThread={() => undefined} onRenameChat={() => undefined}
            onCreateProjectChat={() => undefined} onChooseProject={() => undefined} onArchiveChat={() => undefined}
            onDeleteChat={() => undefined} onToggleRightSidebar={() => undefined} />
    </div>
}
function session(id: string, working = false): AssistantSession {
    const thread = { id: `${id}-thread`, source: 'root', providerThreadId: id,
        agentNickname: id === 'child' ? 'Xara' : null, providerParentThreadId: id === 'child' ? 'parent-canonical' : null,
        model: 'openai/gpt-test', messages: [{ id: `${id}-answer`, role: 'assistant', text: 'Saved answer', createdAt: now, updatedAt: now }],
        activities: [], pendingApprovals: [], pendingUserInputs: [], state: 'ready', messageCount: 1, activityCount: 0,
        createdAt: now, updatedAt: now, canonicalPresence: { state: working ? 'running' : 'ready', clients: id === 'child' ? [
            { clientId: 'tui', surface: 'tui' }, { clientId: 'phone', surface: 'mobile', displayName: 'Test phone' }
        ] : [] },
        latestTurn: { id: `${id}-turn`, state: working ? 'running' : 'completed', requestedAt: now, startedAt: now, completedAt: working ? null : now },
        lastSeenCompletedTurnId: working ? null : `${id}-turn`
    } as unknown as AssistantThread
    return { id, title: `${id} chat with a long readable title`, createdAt: id === 'child' ? new Date(Date.parse(now) - 60_000).toISOString() : now, updatedAt: now, projectPath: null, threads: [thread], activeThreadId: thread.id, threadIds: [thread.id], archived: false } as AssistantSession
}
let sessions = [session('drawing'), session('child'), session('other', true)]
let selected = 'drawing'
let disabled = false
let pinnedIds = new Set<string>()
function CompletionViewReporter() {
    useAssistantThreadView(sessions.find(session => session.id === selected)?.threads[0])
    return null
}
let sidebarLayout: SidebarRowLayout | undefined
let overrides: UiPartConfig['overrides'] = {}
function render() {
    const config: UiPartConfig = { version: 1, overrides, ...(sidebarLayout && { sidebarRowLayout: sidebarLayout }) }
    flushSync(() => root.render(<SidebarRowContext.Provider value={config}><style>{rowStyle(config, false)}</style><div id="rail" className="flex h-full w-[300px] flex-col p-2">
        {location.search.includes('unreadCompletion=1') && <CompletionViewReporter />}
        <AssistantAgentInboxSidebar sessions={sessions} pinnedSessionIds={pinnedIds} activeSessionId={selected} activeThreadId={`${selected}-thread`} commandPending={disabled}
            pendingControlThreadIds={new Set()} projectIconOverrides={{}} onSelectSession={id => { selected = id; render() }}
            onCreateProjectChat={() => undefined} onRename={() => undefined} getSessionMenuItems={() => [{ id: 'rename', label: 'Rename chat', onSelect: () => undefined }, { id: 'copy-thread-id', label: 'Copy thread ID', disabled: true, onSelect: () => undefined }]} onOpenContextMenu={() => undefined}
            headerActions={<RailButton label="New chat" icon={<Bot size={16} />} disabled={disabled} onClick={() => undefined} />} />
        <div hidden data-agent-reference><Bot size={15} strokeWidth={1.9} /></div>
    </div></SidebarRowContext.Provider>))
}
function row(id: string) { return document.querySelector<HTMLElement>(`[data-agent-inbox-layout-id="${id}"]`)! }
function rowIds(assertCommitted = true) {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-agent-inbox-layout-id]'))
    const ids = rows.map(element => element.dataset.agentInboxLayoutId).join(',')
    // A movement publishes persistence before React commits. Poll observable DOM
    // and navigation agreement; do not throw in the first pre-commit probe.
    if (!assertCommitted && (getAssistantChatNavigationSnapshot().targetIds.join(',') !== ids || rows.slice(0, 9).some((element, index) => element.dataset.shortcutCommand !== `app.chat${index + 1}`))) return ''
    check(getAssistantChatNavigationSnapshot().targetIds.join(',') === ids, `navigation snapshot matches actual FINAL rendered rows: ${JSON.stringify({ navigation: getAssistantChatNavigationSnapshot().targetIds, dom: ids })}`)
    rows.slice(0, 9).forEach((element, index) => check(element.dataset.shortcutCommand === `app.chat${index + 1}`, 'numbered hint annotation follows rendered row order'))
    return ids
}
function section(id: string) {
    let sibling = row(id)?.previousElementSibling
    while (sibling?.hasAttribute('data-agent-inbox-layout-id')) sibling = sibling.previousElementSibling
    return sibling?.textContent?.trim()
}
function titleReadable(id: string) {
    const element = row(id).querySelector<HTMLElement>('span[aria-label]:not([aria-label="Agent-created chat"])')!
    const inner = element.firstElementChild as HTMLElement
    check(element.getBoundingClientRect().width > 40, `${id}: title has usable width ${JSON.stringify({ title: element.getBoundingClientRect().width, row: row(id).getBoundingClientRect().width, parent: element.parentElement?.getBoundingClientRect().width, html: element.parentElement?.outerHTML.slice(0, 1800) })}`)
    check(Number(getComputedStyle(inner).opacity) >= .8, `${id}: first animation frame never hides title`)
    check(getComputedStyle(row(id)).contentVisibility !== 'auto', `${id}: rows remain painted during switching`)
    check(getComputedStyle(row(id)).clipPath === 'none', `${id}: row animation does not clip labels`)
}

async function checkExplicitOrderControls() {
    const key = 'assistant-agent-inbox-order-v1'
    const originalStorage = localStorage.getItem(key)
    const original = rowIds().split(',')
    const initialSelected = selected
    selectAssistantChatAt(0)
    check(selected === original[0], 'numbered shortcut selects actual first rendered row')
    cycleAssistantChat(1)
    check(selected === original[1], 'next shortcut follows actual rendered rows')
    cycleAssistantChat(-1)
    check(selected === original[0], 'previous shortcut follows actual rendered rows')
    selected = initialSelected; render()
    const inspected = getAssistantChatNavigationSnapshot()
    const agentMove = performAssistantChatOrderOperation({ action: 'move', owner: inspected.owner!, expectedRevision: inspected.revision, group: 'chats', sessionId: original.at(-1)!, beforeSessionId: original[0]! })
    check(agentMove.success, 'agent move applies through the live sidebar owner')
    await waitForCheck(() => rowIds(false) === [original.at(-1)!, ...original.slice(0, -1)].join(','), 'agent operation updates real rendered order')
    check(!document.querySelector('[data-assistant-toast]'), 'successful agent reorder is quiet')
    const undoSnapshot = getAssistantChatNavigationSnapshot()
    const agentUndo = performAssistantChatOrderOperation({ action: 'undo', owner: undoSnapshot.owner!, expectedRevision: undoSnapshot.revision, undoToken: agentMove.undoToken! })
    check(agentUndo.success, 'explicit agent Undo remains available without a toast')
    await waitForCheck(() => rowIds(false) === original.join(','), 'agent Undo restores rendered order')
    const dragged = original.at(-1)!
    const target = original[0]!
    const menuTrigger = row(target).querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
    menuTrigger.click()
    await waitForCheck(() => Boolean(document.querySelector('[role="menu"]')), 'chat options open on the first click')
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    check(!/Move up|Move down/.test(menu.textContent || ''), 'manual direction commands are absent from chat options')
    check(menu.getBoundingClientRect().width <= 166, 'chat options use a compact menu width')
    const menuItem = menu.querySelector<HTMLElement>('[role="menuitem"]')!
    check(menuItem.getBoundingClientRect().height <= 29, 'chat menu rows are compact')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitForCheck(() => !document.querySelector('[role="menu"]'), 'chat options dismiss cleanly')
    let nativeDragStarts = 0
    const observeNativeDrag = () => { nativeDragStarts++ }
    document.addEventListener('dragstart', observeNativeDrag)
    const move = async (draggedId = dragged, targetId = target, placement: 'before' | 'after' = 'before', release = true) => {
        await waitForCheck(() => !document.getAnimations().some(animation => animation.playState === 'running' && (animation.effect as KeyframeEffect)?.target?.matches('[data-agent-inbox-layout-id]')), 'the previous reorder settles before a new drag gesture')
        const source = row(draggedId).querySelector<HTMLElement>('[data-sidebar-drag-id]')!
        const destination = row(targetId).querySelector<HTMLElement>('[data-sidebar-drag-id]')!
        check(source && destination && !document.querySelector('[draggable="true"]'), 'movable rows expose no native draggable or drag image')
        const preview = rowIds(false).split(',').filter(id => id !== draggedId)
        preview.splice(preview.indexOf(targetId) + (placement === 'after' ? 1 : 0), 0, draggedId)
        const savedOrder = localStorage.getItem(key)
        const selectedBefore = selected
        // Trusted pointer movement activates the accepted 4px hover slide.
        // Compare the fixed action slot, excluding that intentional transform.
        const menuDockX = (button: HTMLElement) => button.getBoundingClientRect().x - new DOMMatrix(getComputedStyle(button.closest<HTMLElement>('.absolute.right-0')!).transform).m41
        const buttonBeforeX = menuDockX(row(targetId).querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!)
        const origin = source.getBoundingClientRect()
        let pointerId = -1
        source.addEventListener('pointerdown', event => { pointerId = event.pointerId }, { once: true })
        await movePointer(origin.left + 20, origin.top + 20)
        await movePointer(origin.left + 20, origin.top + 20, false, 'mouseDown')
        await movePointer(origin.left + 22, origin.top + 21)
        check(!document.documentElement.hasAttribute('data-assistant-sidebar-dragging'), 'below-threshold movement remains a normal click')
        const destinationBounds = destination.getBoundingClientRect()
        const dropPoint = { x: destinationBounds.left + 20, y: placement === 'after' ? destinationBounds.bottom - 8 : destinationBounds.top + 8 }
        await movePointer(dropPoint.x, dropPoint.y)
        await waitForCheck(() => rowIds(false) === preview.join(','), 'real pointer drag has a live reordered preview before release')
        check(localStorage.getItem(key) === savedOrder, 'preview does not persist an unfinished drag')
        check(source.dataset.sidebarDragging === 'true' && destination.dataset.sidebarDrop === placement, 'preview marks its dragged row and drop edge')
        check(!row(targetId).getAttribute('title'), 'chat row has no oversized inherited native tooltip')
        const buttonAfter = row(targetId).querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
        check(!buttonAfter.hasAttribute('title') && Math.abs(menuDockX(buttonAfter) - buttonBeforeX) < 1, 'chat menu has no tooltip banner and its fixed action slot never shifts')
        await sleep(350)
        const actualDropTarget = document.elementFromPoint(dropPoint.x, dropPoint.y)?.closest<HTMLElement>('[data-sidebar-drag-id]')
        check(actualDropTarget === source, 'the live preview moves the dragged row beneath the stationary pointer')
        check(document.querySelector('[data-sidebar-scroll="chats"]')!.hasPointerCapture(pointerId), 'the stable viewport captures the real pointer across row DOM reorders')
        const assertGrabbing = () => {
            check(getComputedStyle(source).cursor === 'grabbing' && getComputedStyle(buttonAfter).cursor === 'grabbing' && getComputedStyle(document.body).cursor === 'grabbing', 'grabbing cursor overrides row, controls and outside sidebar throughout the gesture')
        }
        assertGrabbing()
        await movePointer(450, dropPoint.y); assertGrabbing()
        check(!document.querySelector('[draggable="true"]') && nativeDragStarts === 0, 'actual mouse movement never starts OS native dragging or its ghost')
        await movePointer(dropPoint.x, dropPoint.y); assertGrabbing()
        if (release) {
            await movePointer(dropPoint.x, dropPoint.y, false, 'mouseUp')
            check(selected === selectedBefore, 'only the drag-generated click is suppressed')
            check(!document.documentElement.hasAttribute('data-assistant-sidebar-dragging'), 'release restores the normal cursor')
        }
        return { ...dropPoint, pointerId }
    }
    const expected = [dragged, ...original.filter(id => id !== dragged)].join(',')
    const storageBeforePointerMove = localStorage.getItem(key)
    await move(); await waitForCheck(() => rowIds(false) === expected, 'pointer drag persists explicit within-section order')
    check(!document.querySelector('[data-assistant-toast]'), 'successful pointer reorder creates no toast')
    const resetPointerOrder = () => setAssistantInboxGroupOrder('chats', JSON.parse(storageBeforePointerMove || '{}').chats || [])
    resetPointerOrder(); await waitForCheck(() => rowIds(false) === original.join(','), 'fixture resets exact saved order for the next gesture')
    await move(original[0], original[1], 'after')
    await waitForCheck(() => rowIds(false) === [original[1], original[0], ...original.slice(2)].join(','), 'dropping adjacent downward beneath the stationary pointer persists its preview')
    check(!document.querySelector('[data-assistant-toast]'), 'downward pointer reorder is also quiet')
    resetPointerOrder()
    await waitForCheck(() => rowIds(false) === original.join(','), 'fixture restores exact order after downward move')
    const cancelledStorage = localStorage.getItem(key)
    const cancelledSelection = selected
    const assertCancelled = async (label: string) => {
        await waitForCheck(() => rowIds(false) === original.join(','), `${label}: exact original order restored`)
        check(localStorage.getItem(key) === cancelledStorage && selected === cancelledSelection, `${label}: no persistence or selection`)
        check(!document.documentElement.hasAttribute('data-assistant-sidebar-dragging') && !document.querySelector('[data-sidebar-dragging="true"]'), `${label}: cursor and preview cleaned`)
    }
    let cancelPoint = await move(dragged, target, 'before', false)
    await movePointer(0, 0, false, undefined, 'Escape')
    await movePointer(cancelPoint.x, cancelPoint.y, false, 'mouseUp')
    await assertCancelled('Escape')
    await move(dragged, target, 'before', false)
    await movePointer(450, 400, false, 'mouseUp')
    await assertCancelled('outside release')
    cancelPoint = await move(dragged, target, 'before', false)
    window.dispatchEvent(new Event('blur'))
    await movePointer(cancelPoint.x, cancelPoint.y, false, 'mouseUp')
    await assertCancelled('window blur')
    cancelPoint = await move(dragged, target, 'before', false)
    const viewport = document.querySelector<HTMLElement>('[data-sidebar-scroll="chats"]')!
    check(viewport.hasPointerCapture(cancelPoint.pointerId), 'cancel the actual captured pointer')
    viewport.dispatchEvent(new PointerEvent('pointercancel', { pointerId: cancelPoint.pointerId, bubbles: true }))
    await movePointer(cancelPoint.x, cancelPoint.y, false, 'mouseUp')
    await assertCancelled('pointercancel after real mouse gesture')
    await move(dragged, target, 'before', false)
    flushSync(() => root.render(<div />))
    check(!document.documentElement.hasAttribute('data-assistant-sidebar-dragging'), 'unmount restores global cursor')
    await movePointer(450, 400, false, 'mouseUp')
    render(); await assertCancelled('unmount')

    // Ordinary real clicks remain usable after cancelled and completed drags.
    await movePointer(row(target).getBoundingClientRect().left + 20, row(target).getBoundingClientRect().top + 20, true)
    check(selected === target, 'next independent row click selects normally')
    const trigger = row(target).querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
    await movePointer(trigger.getBoundingClientRect().x + 8, trigger.getBoundingClientRect().y + 8)
    await sleep(180)
    await movePointer(trigger.getBoundingClientRect().x + 8, trigger.getBoundingClientRect().y + 8, true)
    await waitForCheck(() => Boolean(document.querySelector('[role="menu"]')), 'real options control click opens without starting reorder')
    check(!document.documentElement.hasAttribute('data-assistant-sidebar-dragging'), 'menu control never starts a drag')
    await movePointer(0, 0, false, undefined, 'Escape')
    await waitForCheck(() => !document.querySelector('[role="menu"]'), 'native Escape dismisses options')
    selected = cancelledSelection; render()

    // A pinned section is a hard boundary, including release after a valid preview.
    pinnedIds = new Set([target]); render(); await sleep(350)
    const beforeBoundary = rowIds()
    const boundaryStorage = localStorage.getItem(key)
    const fromBounds = row(dragged).getBoundingClientRect()
    const pinBounds = row(target).getBoundingClientRect()
    await movePointer(fromBounds.left + 20, fromBounds.top + 20)
    await movePointer(fromBounds.left + 20, fromBounds.top + 20, false, 'mouseDown')
    await movePointer(pinBounds.left + 20, pinBounds.top + 20)
    await movePointer(pinBounds.left + 20, pinBounds.top + 20, false, 'mouseUp')
    await sleep(50)
    check(rowIds() === beforeBoundary && localStorage.getItem(key) === boundaryStorage, 'cross-section pointer release never moves or persists a chat')
    pinnedIds = new Set(); render(); await sleep(350)
    await waitForCheck(() => rowIds(false) === original.join(','), 'removing boundary fixture restores original order')

    // Exercise edge scrolling with enough real rows to overflow the existing viewport.
    const savedSessions = sessions
    sessions = [...savedSessions, ...Array.from({ length: 12 }, (_, index) => session(`scroll-${index}`))]
    render(); await sleep(350)
    const scroller = document.querySelector<HTMLElement>('[data-sidebar-scroll="chats"]')!
    const scrollBounds = scroller.getBoundingClientRect()
    const visibleSource = Array.from(scroller.querySelectorAll<HTMLElement>('[data-sidebar-drag-id]')).find(element => {
        const bounds = element.getBoundingClientRect()
        return bounds.top > scrollBounds.top + 30 && bounds.bottom < scrollBounds.bottom - 30
    })!
    const scrollSource = visibleSource.getBoundingClientRect()
    await movePointer(scrollSource.left + 20, scrollSource.top + 20)
    await movePointer(scrollSource.left + 20, scrollSource.top + 20, false, 'mouseDown')
    await movePointer(scrollBounds.left + 20, scrollBounds.bottom - 5)
    await waitForCheck(() => scroller.scrollTop > 30, 'stationary edge pointer auto-scrolls the real chats viewport')
    await movePointer(0, 0, false, undefined, 'Escape')
    await movePointer(450, 400, false, 'mouseUp')
    check(localStorage.getItem(key) === cancelledStorage, 'cancelled auto-scroll preview never persists')
    scroller.scrollTop = 0; await sleep(30)
    sessions = savedSessions; render(); await sleep(350)
    await move(); await waitForCheck(() => rowIds(false) === expected, 'second pointer move accepted')
    check(JSON.parse(localStorage.getItem(key) || '{}').chats[0] === dragged, 'drag order is saved before remount')
    flushSync(() => root.render(<div />)); render()
    await waitForCheck(() => rowIds(false) === expected, 'saved explicit order survives a real sidebar remount')
    if (originalStorage === null) localStorage.removeItem(key); else localStorage.setItem(key, originalStorage)
    flushSync(() => root.render(<div />)); render()
    await waitForCheck(() => rowIds(false) === original.join(','), 'fixture restores original sidebar order')
    document.removeEventListener('dragstart', observeNativeDrag)
    results.push('quiet real-pointer reorder: no success toast/native ghost, stable grabbing, explicit agent Undo, cancellation/autoscroll and saved-order remount')
}

async function checkAgentColors() {
    let previousColor = ''
    for (const color of ['#ab87ff', '#53bdec', '#da68a4']) {
        document.documentElement.style.setProperty('--agent-presence-accent', color)
        render()
        const sidebarRobot = row('child').querySelector<HTMLElement>('[data-agent-presence]')!
        const sidebarColor = getComputedStyle(sidebarRobot).color
        const sidebarBackground = getComputedStyle(sidebarRobot).backgroundColor
        check(sidebarColor !== previousColor, 'Robot responds to each changed theme/accent')
        previousColor = sidebarColor
        for (const mode of ['minimal', 'detailed'] as const) {
            flushSync(() => root.render(header(mode)))
            const headerRobot = document.querySelector<HTMLElement>('[data-header-fixture] [data-agent-presence]')!
            check(getComputedStyle(headerRobot).color === sidebarColor, 'Header and sidebar share the theme agent color despite local accent overrides')
            check(getComputedStyle(headerRobot).backgroundColor === sidebarBackground, 'Header and sidebar share the same badge tint')
            check(sidebarColor !== 'rgb(0, 0, 0)', 'Theme accent resolves to a visible badge color')
        }
    }
    results.push('three theme/accent changes keep sidebar and minimal/detailed header robot colors and tints identical')
}
async function keyboardFocusStyle(id: string, enabled: boolean) {
    const request = { focusSelector: `[data-agent-inbox-layout-id="${id}"] [role="button"]`, enabled, done: false }
    ;(window as any).sidebarPointerRequest = request
    for (let frame = 0; !request.done && frame < 120; frame++) await sleep(16)
    check(request.done, 'Hidden Electron applied the focus-visible test state')
}

async function checkUnreadCompletion() {
    let focused = true
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    // Native focus and the service are tested separately. This fixture exercises the real renderer hook and sidebar.
    ;(window as any).devscope = { ...(window.devscope || {}), assistant: { ...(window.devscope?.assistant || {}), setThreadView: async ({ threadId, viewing }: any) => {
        const thread = sessions.flatMap(session => session.threads).find(thread => thread.id === threadId)
        if (viewing && thread?.latestTurn && ['completed', 'interrupted'].includes(thread.latestTurn.state) && thread.lastSeenCompletedTurnId !== thread.latestTurn.id) {
            project('thread.updated', { threadId, patch: { lastSeenCompletedTurnId: thread.latestTurn.id } })
            queueMicrotask(render)
        }
        return { success: true }
    } } }
    selected = 'drawing'
    sessions = [session('drawing'), session('child', true)]
    let sequence = 0
    const project = (type: string, payload: Record<string, unknown>) => {
        sessions = applyAssistantDomainEvents({ ...createDefaultAssistantSnapshot(), sessions, selectedSessionId: selected }, [{
            eventId: `completion-event-${++sequence}`, sequence, occurredAt: now,
            type, sessionId: sessions.find(session => session.threads.some(thread => thread.id === payload.threadId))?.id, threadId: payload.threadId, payload
        } as any]).sessions
    }
    render(); await sleep(250)
    const cardHeight = row('child').getBoundingClientRect().height
    const initialOrder = rowIds()
    check(initialOrder === 'drawing,child', 'Creation order keeps the older background working chat below the newer chat')
    check(cardHeight > 60 && section('child') === 'Chats', 'Unpinned working chat stays a full-size Chats card')
    const completedTurn = session('child').threads[0].latestTurn!
    project('thread.latest-turn.updated', { threadId: 'child-thread', latestTurn: completedTurn })
    project('thread.updated', { threadId: 'child-thread', patch: { state: 'ready', canonicalPresence: { state: 'ready', clients: [] } } })
    render(); await sleep(250)
    check(row('child').getBoundingClientRect().height === cardHeight && section('child') === 'Chats' && rowIds() === initialOrder, 'Unread completion keeps its full-size Chats card and exact creation-order position')
    check(row('child').textContent?.includes('Done'), 'Retained completion card says Done')
    selected = 'child'; render(); await sleep(250)
    check(sessions.find(session => session.id === 'child')?.threads[0].lastSeenCompletedTurnId === completedTurn.id, 'Mounted visible chat acknowledges through the real view hook')
    selected = 'drawing'; render(); await sleep(250)
    check(row('child').getBoundingClientRect().height === cardHeight && section('child') === 'Chats' && rowIds() === initialOrder, 'Reading and selecting a completed chat preserves its Chats card and position')
    check(!row('child').textContent?.includes('Done'), 'Leaving the viewed completed chat does not revive Done')
    selected = 'child'; render(); await sleep(150)
    const viewedTurn = { ...completedTurn, id: 'completed-while-viewing' }
    project('thread.latest-turn.updated', { threadId: 'child-thread', latestTurn: viewedTurn }); render(); await sleep(150)
    selected = 'drawing'; render(); await sleep(150)
    check(!row('child').textContent?.includes('Done'), 'Completion arriving inside the open chat stays read after leaving')
    project('thread.latest-turn.updated', { threadId: 'child-thread', latestTurn: { ...completedTurn, id: 'child-new-turn' } })
    render(); await sleep(250)
    await waitForCheck(() => row('child').getBoundingClientRect().height === cardHeight && Boolean(row('child').textContent?.includes('Done')), 'A new unread completion remains a readable Done card in Chats')
    focused = false
    selected = 'child'; render(); await sleep(100)
    project('thread.latest-turn.updated', { threadId: 'child-thread', latestTurn: { ...completedTurn, id: 'finished-in-background-window' } }); render(); await sleep(100)
    selected = 'drawing'; render(); await sleep(100)
    check(row('child').textContent?.includes('Done'), 'A selected but unfocused chat remains unread when it finishes')
    focused = true; window.dispatchEvent(new Event('focus'))
    selected = 'child'; render(); await sleep(150)
    selected = 'drawing'; render(); await sleep(150)
    check(!row('child').textContent?.includes('Done'), 'Actually viewing the background completion clears Done persistently')
    const stoppedTurn = { ...completedTurn, id: 'child-stopped-turn', state: 'interrupted' }
    project('thread.latest-turn.updated', { threadId: 'child-thread', latestTurn: stoppedTurn })
    project('thread.updated', { threadId: 'child-thread', patch: { state: 'interrupted' } })
    render(); await sleep(250)
    await waitForCheck(() => row('child').getBoundingClientRect().height === cardHeight && Boolean(row('child').textContent?.includes('Stopped')), 'Unread stopped work retains a large Stopped card, never Failed')
    selected = 'child'; render(); await sleep(250)
    check(sessions.find(session => session.id === 'child')?.threads[0].lastSeenCompletedTurnId === stoppedTurn.id, 'Visible interrupted work is acknowledged by the hook')
    selected = 'drawing'; render(); await sleep(250)
    check(row('child').getBoundingClientRect().height === cardHeight && rowIds() === initialOrder, 'Opening stopped work keeps its full-size Chats card and position')
    project('thread.latest-turn.updated', { threadId: 'child-thread', latestTurn: { ...stoppedTurn } })
    render(); await sleep(250)
    check(row('child').getBoundingClientRect().height === cardHeight && rowIds() === initialOrder, 'Repeated stop preserves the same full-size Chats card and position')
    sessions = structuredClone(sessions); render(); await sleep(250)
    check(row('child').getBoundingClientRect().height === cardHeight && rowIds() === initialOrder, 'Rehydrated read state preserves the Chats card and position')
    project('thread.latest-turn.updated', { threadId: 'child-thread', latestTurn: { ...stoppedTurn, id: 'child-new-stopped-turn' } })
    render(); await sleep(250)
    await waitForCheck(() => row('child').getBoundingClientRect().height === cardHeight, 'Only a newly stopped unread turn restores its current card')
    check(rowIds() === initialOrder && section('child') === 'Chats', 'Working, completion, reading, selection and interruption never reorder unpinned chats')
    return ['working/unread/read Done and Stopped stay full-size in Chats in creation order; duplicate events preserve read state, card geometry and exact positions']
}

async function checkRowHoverMotion(id: string) {
    const target = row(id).querySelector<HTMLElement>('[role="button"]')!
    const settle = target.querySelector<HTMLButtonElement>('[aria-label="Settle chat"], [aria-label="Working chat cannot be settled"]')!
    const actions = settle.parentElement!.parentElement!
    await movePointer(900, 750, true); await sleep(200)
    const hidden = actions.getBoundingClientRect()
    const style = getComputedStyle(actions)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('zyra-reduce-motion')
    // Assert the real stylesheet contract before interacting: opacity-only
    // reveals used to pass this path despite losing all horizontal motion.
    if (!reduced) {
        check(style.transitionProperty.includes('transform') && style.transitionProperty.includes('opacity'), 'Row actions transition both slide and fade, not opacity alone')
        check(Number.parseFloat(style.transitionDuration) > 0, 'Normal motion has a nonzero reveal duration')
    } else {
        check(style.transitionProperty === 'none' || Number.parseFloat(style.transitionDuration) <= .00001, 'Reduced motion disables row-action transitions')
    }
    const reducedRules = (rules: CSSRuleList): boolean => Array.from(rules).some(rule => {
        if (rule instanceof CSSMediaRule && rule.conditionText.includes('prefers-reduced-motion: reduce')) {
            return rule.cssText.includes('motion-reduce') && /transition-property:\s*none/.test(rule.cssText)
        }
        return 'cssRules' in rule && reducedRules((rule as CSSGroupingRule).cssRules)
    })
    check(Array.from(document.styleSheets).some(sheet => reducedRules(sheet.cssRules)), 'Compiled application CSS retains its reduced-motion transition override')
    const status = target.querySelector<HTMLElement>('[data-agent-inbox-status]')!
    const liveStatus = Boolean(status.querySelector('.assistant-agent-inbox-working-text'))
    const artwork = target.firstElementChild!.firstElementChild!.firstElementChild as HTMLElement
    const titleRow = target.querySelector<HTMLElement>('[data-agent-inbox-title]')!
    const metadataRow = target.querySelector<HTMLElement>('[data-agent-inbox-metadata]')!
    const reading = [status, artwork, titleRow, metadataRow, ...target.querySelectorAll<HTMLElement>('span[aria-label], [data-assistant-presence-group]')]
    const movingPresence = target.querySelector<HTMLElement>('[data-presence-action-slot]')
    const before = reading.map(element => element.getBoundingClientRect())
    check(Math.abs(target.getBoundingClientRect().right - status.getBoundingClientRect().right - 10) < 1, 'Working status and normal recency share the same right padding')
    check(getComputedStyle(status).visibility === 'visible', 'Status or recency remains visible before interaction')
    const verifyGeometry = () => {
        const slot = actions.getBoundingClientRect()
        check(Math.abs(slot.width - hidden.width) < .5 && actions.offsetWidth >= 52, `Slide keeps the full reserved action-slot width: ${JSON.stringify({ width: slot.width, hiddenWidth: hidden.width, layoutWidth: actions.offsetWidth, transform: getComputedStyle(actions).transform })}`)
        if (liveStatus) {
            check(getComputedStyle(status).visibility === 'visible', 'Working status stays visible during the action reveal')
            check(status.getBoundingClientRect().bottom <= slot.top || status.getBoundingClientRect().right <= slot.left + .5, 'Metadata-line actions never cover the right-aligned working status')
        }
        else check(getComputedStyle(status).visibility === (target.matches(':hover') ? 'hidden' : 'visible'), 'Actions swap with recency instead of reserving blank space after it')
        reading.forEach((element, index) => {
            const bounds = element.getBoundingClientRect()
            const yieldsActionSpace = Boolean(movingPresence?.contains(element))
            check(Math.abs(bounds.width - before[index].width) < .5 && (yieldsActionSpace || Math.abs(bounds.x - before[index].x) < .5), `Hover preserves title, status-slot and artwork geometry: ${id} ${index} ${element.outerHTML.slice(0,90)}, before ${before[index].x}/${before[index].width}, after ${bounds.x}/${bounds.width}`)
            if (yieldsActionSpace) check(bounds.x >= before[index].x - hidden.width - .5 && bounds.x <= before[index].x + .5, 'Presence moves only within the existing action slot')
        })
        const button = target.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
        check(button.getBoundingClientRect().right <= target.getBoundingClientRect().right - 2, 'Sliding menu target stays within the reserved right edge')
    }
    const rect = target.getBoundingClientRect()
    const transitions = new Set<CSSTransition>()
    const captureTransition = (event: TransitionEvent) => {
        if (event.target !== actions || reduced) return
        // Capture at transitionrun, before a busy host can consume the entire
        // 150ms reveal while the input bridge acknowledges the pointer event.
        for (const animation of actions.getAnimations()) {
            if (animation instanceof CSSTransition) { animation.pause(); transitions.add(animation) }
        }
    }
    actions.addEventListener('transitionrun', captureTransition)
    await movePointer(rect.left + 45, rect.top + rect.height / 2)
    if (!reduced) {
        await waitForCheck(() => [...transitions].some(animation => animation.transitionProperty === 'transform'), `Hover creates a genuine transform transition: ${JSON.stringify({ hiddenX: hidden.x, currentX: actions.getBoundingClientRect().x, opacity: getComputedStyle(actions).opacity, transform: getComputedStyle(actions).transform, hovered: target.matches(':hover'), transitions: [...transitions].map(animation => animation.transitionProperty) })}`)
        actions.removeEventListener('transitionrun', captureTransition)
        for (const animation of transitions) { animation.pause(); animation.currentTime = Number(animation.effect!.getTiming().duration) / 2 }
        await new Promise(requestAnimationFrame)
        const intermediate = actions.getBoundingClientRect()
        check(intermediate.x < hidden.x && intermediate.x > hidden.x - 4, 'Intermediate frame slides within the subtle four-pixel reveal')
        check(Number(getComputedStyle(actions).opacity) > 0 && Number(getComputedStyle(actions).opacity) < 1, 'Intermediate frame genuinely fades')
        verifyGeometry()
        transitions.forEach(animation => animation.play())
    }
    actions.removeEventListener('transitionrun', captureTransition)
    await sleep(200)
    check(getComputedStyle(actions).opacity === '1', 'Motion ends with fully visible actions')
    check(Math.abs(hidden.x - actions.getBoundingClientRect().x - 4) < .5, 'Actions slide four pixels into their stable reserved slot')
    verifyGeometry()
    await movePointer(900, 750); await sleep(200)
    check(Math.abs(actions.getBoundingClientRect().x - hidden.x) < .5 && getComputedStyle(actions).opacity === '0', 'Exit restores hidden slide-and-fade state')
    verifyGeometry()
}

async function checkTwoLineActions() {
    sidebarLayout = validateRowLayout({
        top: ['title', 'pin', 'spacer', 'time'],
        middle: ['projectIcon', 'projectName', 'spacer', 'model:wide', 'agents', 'terminals', 'phone'],
        bottom: [], hidden: ['workspace']
    })
    sessions = [session('design'), session('review'), session('child')]
    const samples = [['Review the sidebar layout', 'Sidebar layout'], ['Check the login flow', 'Account recovery flow'], ['Update audio controls', 'Audio controls']]
    sessions.forEach((chat, i) => {
        chat.title = samples[i][0]
        chat.workContext = { kind: 'coding', shortName: samples[i][1], folderPath: null, updatedAt: now }
        chat.threads[0].model = 'openai-codex/gpt-6.3-astra'
    })
    sessions[1].threads[0].codexServiceTier = 'priority'
    sessions[2].threads[0].model = 'openai-codex/gpt-long-model-label-for-truncation'
    selected = 'design'
    render(); await movePointer(900, 750); await sleep(300)
    const rail = document.getElementById('rail')!
    for (const width of [240, 420, 300]) {
        rail.style.width = `${width}px`
        await sleep(60)
        const card = row('review')
        const context = card.querySelector<HTMLElement>('[data-row-item="projectName"]')!
        const time = card.querySelector<HTMLElement>('[data-agent-inbox-status]')!
        const name = card.querySelector<HTMLElement>('[data-model-name]')!
        const actions = card.querySelector<HTMLElement>('[data-zyra-part="sidebar.chatRow.actions"]')!
        const menu = actions.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
        const before = context.getBoundingClientRect()
        const gap = time.getBoundingClientRect().right - name.getBoundingClientRect().right
        check(Math.abs(gap) < 1, `${width}: idle model ends under time instead of leaving ${gap}px for hidden controls`)
        check(name.checkVisibility({ checkOpacity: true }) && name.textContent === 'gpt-6.3-astra', 'Model name is visible at rest')
        const activity = card.querySelector<HTMLElement>('[data-zyra-part="sidebar.chatRow.context"]')!
        if (width >= 300) check(activity.scrollWidth <= activity.clientWidth + 1 && name.scrollWidth <= name.clientWidth + 1, 'Activity and model fit together')
        const crowded = row('child')
        const badgeLine = crowded.querySelector<HTMLElement>('[data-row-line="middle"]')!
        const crowdedLabel = crowded.querySelector<HTMLElement>('[data-model-name]')!
        check(badgeLine.offsetHeight === card.querySelector<HTMLElement>('[data-row-line="middle"]')!.offsetHeight, 'Device badges do not create another line')
        const crowdedActivity = crowded.querySelector<HTMLElement>('[data-row-item="projectName"]')!
        check(crowdedActivity.offsetWidth >= 30, `${width}: leave room for the activity beside a long model and three badges`)
        if (width === 240) check(crowdedLabel.scrollWidth > crowdedLabel.clientWidth && getComputedStyle(crowdedLabel).textOverflow === 'ellipsis', 'Long model names yield space with an ellipsis')
        const badges = Array.from(badgeLine.querySelectorAll<HTMLElement>('[role="status"]'))
        await movePointer(40, badgeLine.getBoundingClientRect().top + 5); await sleep(200)
        const slot = badgeLine.querySelector<HTMLElement>('[data-zyra-part="sidebar.chatRow.actions"]')!.getBoundingClientRect()
        check(badges.length === 3 && badges.every(badge => badge.getBoundingClientRect().left >= slot.right && badge.getBoundingClientRect().right <= badgeLine.getBoundingClientRect().right + 1), 'Agent, terminal and phone stay clear of the actions')
        await movePointer(before.left + 5, before.top + 5); await sleep(200)
        const prefixVisible = () => name.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
            && name.clientWidth >= 28 && name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis'
            && name.getBoundingClientRect().right <= actions.getBoundingClientRect().left + .5
        check(prefixVisible(), `${width}: keep a readable model prefix beside the action pair, width=${name.clientWidth}, opacity=${getComputedStyle(name).opacity}`)
        check(card.querySelector<HTMLElement>('[data-model-speed]')!.getBoundingClientRect().right < actions.getBoundingClientRect().left, 'Provider speed mark clears the Settle button')
        check(actions.checkVisibility({ checkOpacity: true }) && actions.querySelector('[aria-label="Settle chat"]'), 'Hover exposes both actions')
        const after = context.getBoundingClientRect()
        check(before.x === after.x && before.width === after.width && before.y === after.y && after.right <= actions.getBoundingClientRect().left, 'Activity remains stationary clear of actions')
        check(Math.abs(actions.getBoundingClientRect().right - time.getBoundingClientRect().right) < 1, 'Action pair replaces the model at the right edge')
        if (width !== 300) { await movePointer(900, 750); await sleep(200); continue }
        const button = menu.getBoundingClientRect()
        await movePointer(button.x + button.width / 2, button.y + button.height / 2, true)
        await movePointer(900, 750); await sleep(200)
        check(menu.getAttribute('aria-expanded') === 'true' && prefixVisible(), 'Open menu keeps both its anchor and the abbreviated name')
        await movePointer(900, 750, true); await sleep(250)
        check(name.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && name.scrollWidth <= name.clientWidth + 1, 'Dismissal restores the full model name')
        await keyboardFocusStyle('review', true); await sleep(200)
        check(actions.checkVisibility({ checkOpacity: true }) && prefixVisible(), 'Keyboard focus keeps the abbreviated name')
        await keyboardFocusStyle('review', false)
        await movePointer(before.left + 5, before.top + 5); await sleep(200)
    }
    const modelName = () => row('review').querySelector<HTMLElement>('[data-model-name]')!
    const controls = () => row('review').querySelector<HTMLElement>('[data-hover-actions]')!
    const clearOfActions = () => modelName().getBoundingClientRect().right <= controls().getBoundingClientRect().left + .5
    const change = async (values: Record<string, string>) => {
        overrides = { 'sidebar.chatRow': values }
        render()
        await waitForCheck(() => !controls().getAnimations().length, 'Updated visibility finishes its transition')
    }
    await change({ modelHover: 'fade' })
    check(getComputedStyle(modelName()).maskImage.includes('linear-gradient') && modelName().clientWidth >= 28 && clearOfActions(), 'Fade keeps a readable prefix')
    await change({ modelHover: 'hide' })
    check(getComputedStyle(modelName()).opacity === '0' && getComputedStyle(controls()).opacity === '1', 'Hiding the model name is opt-in')
    await movePointer(900, 750); await sleep(30)
    check(getComputedStyle(modelName()).opacity === '1' && getComputedStyle(controls()).opacity === '0', 'Leaving immediately restores the model without overlapping outgoing controls')
    await change({ modelHover: 'reserve' })
    check(!row('review').querySelector('[data-model-actions]') && clearOfActions(), 'Separate space keeps the previous fixed gutter')
    await change({ actionVisibility: 'dim' })
    check(getComputedStyle(controls()).opacity === '0.55' && clearOfActions(), 'Dimmed actions have their own resting space')
    await keyboardFocusStyle('review', true); await sleep(200)
    check(getComputedStyle(controls()).opacity === '1' && clearOfActions(), 'Keyboard focus fully reveals dimmed actions')
    await keyboardFocusStyle('review', false)
    await change({ actionVisibility: 'always' })
    check(getComputedStyle(controls()).opacity === '1' && getComputedStyle(controls()).pointerEvents === 'auto' && clearOfActions(), 'Always-visible actions are reachable at rest without covering the model')
    await change({})
    check(getComputedStyle(controls()).opacity === '0' && modelName().scrollWidth <= modelName().clientWidth + 1, 'Reset releases the model space')
}

async function checkRowHoverActions() {
    sessions.find(item => item.id === 'other')!.threads[0].canonicalPresence!.clients = [{ clientId: 'working-phone', surface: 'mobile', displayName: 'Working phone' }]
    render(); await sleep(250)
    for (const width of [240, 300, 420]) {
        document.getElementById('rail')!.style.width = `${width}px`
        await movePointer(900, 750); await sleep(180)
        for (const id of ['child', 'other']) {
            const target = row(id).querySelector<HTMLElement>('[role="button"]')!
            const phone = target.querySelector<HTMLElement>('[data-mobile-presence]')!
            const edge = target.querySelector<HTMLElement>('[data-agent-inbox-status]')!.getBoundingClientRect().right
            check(Math.abs(phone.getBoundingClientRect().right - edge) < 1, `${id}: idle phone reaches the normal right inset, with no blank action reservation`)
            const titleBefore = target.querySelector<HTMLElement>('[data-agent-inbox-title]')!.getBoundingClientRect()
            const rect = target.getBoundingClientRect()
            await movePointer(rect.left + 45, rect.top + rect.height / 2); await sleep(200)
            if (id === 'other') {
                const button = target.querySelector<HTMLElement>('[aria-haspopup="menu"]')!
                const actions = button.closest('li')!.querySelector<HTMLButtonElement>('[aria-label="Working chat cannot be settled"]')!.parentElement!.parentElement!
                check(phone.getBoundingClientRect().right <= actions.getBoundingClientRect().left + .5, 'Phone makes room for visible actions without overlapping them')
            }
            const titleAfter = target.querySelector<HTMLElement>('[data-agent-inbox-title]')!.getBoundingClientRect()
            check(Math.abs(titleBefore.x - titleAfter.x) < .5 && Math.abs(titleBefore.width - titleAfter.width) < .5, 'Phone alignment change never shifts or squeezes the title')
            await movePointer(900, 750); await sleep(200)
            check(Math.abs(phone.getBoundingClientRect().right - edge) < 1, 'Phone returns to the right inset when hover ends')
            await checkRowHoverMotion(id)
        }
    }
    document.getElementById('rail')!.style.width = '300px'
    const originallyReduced = document.body.classList.contains('zyra-reduce-motion')
    document.body.classList.add('zyra-reduce-motion')
    try { await checkRowHoverMotion('child') } finally { if (!originallyReduced) document.body.classList.remove('zyra-reduce-motion') }
    for (const id of ['child', 'other']) {
        const target = row(id).querySelector<HTMLElement>('[role="button"]')!
        const settle = row(id).querySelector<HTMLButtonElement>('[aria-label="Settle chat"], [aria-label="Working chat cannot be settled"]')!
        const actions = settle.parentElement!.parentElement!
        const rect = target.getBoundingClientRect()
        await movePointer(rect.left + 45, rect.top + rect.height / 2, true)
        await waitForCheck(() => getComputedStyle(actions).opacity === '1', 'Hover reveals row actions')
        check(selected === id && target.getAttribute('aria-current') === 'page', 'Clicked chat is selected')
        check(document.activeElement === target && !target.matches(':focus-visible'), 'A real pointer click retains ordinary focus')
        const selectedBackground = getComputedStyle(target).backgroundColor
        await movePointer(900, 750)
        await waitForCheck(() => getComputedStyle(actions).opacity === '0', `${id}: clicking then leaving hides hover actions`)
        check(actions.getBoundingClientRect().width >= 48, `${id}: hidden action targets retain a stable width`)
        check(getComputedStyle(target).backgroundColor === selectedBackground, 'Selected highlight remains after pointer leaves')
        if (id === 'child') check(row(id).querySelector<HTMLElement>('span.whitespace-nowrap.tabular-nums')!.getBoundingClientRect().width > 0, 'Recency remains readable after leaving the selected card')
        // Offscreen windows cannot acquire OS keyboard focus. Test the actual
        // stylesheet's keyboard state through Chromium's pseudo-state API.
        target.focus()
        await keyboardFocusStyle(id, true)
        await waitForCheck(() => getComputedStyle(actions).opacity === '1', 'Focus-visible styling exposes accessible row actions')
        await keyboardFocusStyle(id, false)
        await movePointer(rect.left + 45, rect.top + rect.height / 2, true)
        await movePointer(900, 750)
        await waitForCheck(() => getComputedStyle(actions).opacity === '0', 'Switching back to pointer selection does not retain keyboard reveal')
        await movePointer(rect.left + 45, rect.top + rect.height / 2)
        await sleep(200)
        const menu = row(id).querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
        const menuRect = menu.getBoundingClientRect()
        await movePointer(menuRect.left + menuRect.width / 2, menuRect.top + menuRect.height / 2, true)
        await movePointer(900, 750)
        await sleep(200)
        check(menu.getAttribute('aria-expanded') === 'true' && getComputedStyle(actions).opacity === '1', 'An open menu keeps its anchor available')
        await movePointer(900, 750, true)
        await sleep(200)
        await waitForCheck(() => menu.getAttribute('aria-expanded') === 'false' && getComputedStyle(actions).opacity === '0', 'Closing the menu releases pointer hover actions')
    }
    overrides = { 'sidebar.chatRow': { actionVisibility: 'always' } }
    render()
    for (const id of ['child', 'other']) {
        const actions = row(id).querySelector<HTMLElement>('[data-hover-actions]')!
        const adjacent = row(id).querySelector<HTMLElement>('[data-row-recency], [data-presence-action-slot]')!
        await waitForCheck(() => getComputedStyle(actions).opacity === '1' && !actions.getAnimations().length && !adjacent.getAnimations().length, `${id}: permanent actions settle at full opacity`)
        const adjacentRight = adjacent.getBoundingClientRect().right
        const actionsLeft = actions.getBoundingClientRect().left
        check(adjacentRight <= actionsLeft + .5, `${id}: recency or presence ends at ${adjacentRight}, before permanent actions at ${actionsLeft}`)
    }
    overrides = {}
    await checkTwoLineActions()
    return ['fade, hide, separate space, dim, always and reset; stock recency and presence clear persistent controls', 'two-line activity and model share the right edge with hover, keyboard and menu actions', 'right-aligned recency and shared hover-action slot preserve three-row reading geometry at 240/300/420px; slide/fade, reduced motion, live status, keyboard and open-menu access pass']
}

async function run() {
    render(); await sleep(300)
    const presence = row('child').querySelector<HTMLElement>('[data-assistant-presence-group]')!
    const agent = presence.querySelector<HTMLElement>('[data-agent-presence]')!
    check(Boolean(agent), 'Agent belongs to the surface-indicator group')
    check(presence.querySelector('[data-tui-presence]') && presence.querySelector('[data-mobile-presence]'), 'Agent, terminal, and mobile indicators coexist')
    check(agent.querySelector('svg')!.innerHTML === document.querySelector('[data-agent-reference] svg')!.innerHTML, 'The thread uses the existing robot icon')
    check(!agent.querySelector('img'), 'Agent origin does not use an inspector avatar')
    check(getComputedStyle(agent).color !== getComputedStyle(presence.querySelector('[data-tui-presence]')!).color, 'Agent has its own category color')
    const title = row('child').querySelector<HTMLElement>('span[aria-label]')!
    check(title.getBoundingClientRect().right <= presence.getBoundingClientRect().left || title.getBoundingClientRect().bottom <= presence.getBoundingClientRect().top, 'Agent indicator does not overlap the title on the full-size card')
    check(getComputedStyle(row('drawing').querySelector('[role="button"]')!).boxShadow === 'none', 'Selected row has no added stripe')
    results.push('selection stripe removed; existing robot icon grouped with terminal/mobile indicators in its own color')
    for (const fontSize of [12, 14, 16, 20]) {
        document.documentElement.style.fontSize = `${fontSize}px`
        await sleep(200)
        const child = row('child')
        child.querySelector<HTMLElement>('[role="button"]')!.focus()
        await keyboardFocusStyle('child', true)
        await sleep(180)
        const settle = child.querySelector<HTMLButtonElement>('[aria-label="Settle chat"]')!
        const actions = settle.parentElement!.parentElement!
        const menu = child.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
        check(menu.getBoundingClientRect().right <= actions.getBoundingClientRect().right + .5, `Menu button fits its reveal slot at ${fontSize}px: ${JSON.stringify({slot: actions.getBoundingClientRect().width, content: actions.firstElementChild!.getBoundingClientRect().width, menuWidth: menu.getBoundingClientRect().width, firstActionWidth: actions.querySelector('button')!.getBoundingClientRect().width, gap: getComputedStyle(actions.firstElementChild!).gap, menuRight: menu.getBoundingClientRect().right, slotRight: actions.getBoundingClientRect().right, menuClass: menu.className, focused: document.activeElement?.outerHTML.slice(0, 250), focusWithin: child.matches(':focus-within'), opacity: getComputedStyle(actions).opacity, columns: getComputedStyle(actions).gridTemplateColumns})}`)
        check(menu.getBoundingClientRect().right <= child.querySelector('[role="button"]')!.getBoundingClientRect().right - 2, 'Menu button retains right-edge clearance')
        ;(document.activeElement as HTMLElement).blur()
        await keyboardFocusStyle('child', false)
        await movePointer(900, 750, true)
        await sleep(180)
        check(actions.getBoundingClientRect().width >= 52, 'Hidden action targets keep their stationary slot instead of shifting under the pointer')
    }
    document.documentElement.style.fontSize = ''
    results.push('action slots fit their full controls at compact and enlarged interface text sizes')
    for (const width of [240, 300, 420]) {
        document.getElementById('rail')!.style.width = `${width}px`
        const child = row('child')
        const group = child.querySelector<HTMLElement>('[data-assistant-presence-group]')!
        const settle = child.querySelector<HTMLButtonElement>('[aria-label="Settle chat"]')!
        const actions = settle.parentElement!.parentElement!
        const target = child.getBoundingClientRect()
        const inspectAnimation = async () => {
            for (let frame = 0; frame < 12; frame++) {
                await new Promise<void>((resolve, reject) => {
                    const timeout = setTimeout(() => reject(new Error(`Sidebar repaint stalled at ${width}px, frame ${frame + 1}/12`)), 2000)
                    requestAnimationFrame(() => { clearTimeout(timeout); resolve() })
                })
                const a = actions.getBoundingClientRect()
                const b = settle.getBoundingClientRect()
                check(b.left >= a.left - .5, `Settle control cannot extend left of its allocated slot: ${JSON.stringify({width, frame, action: a.toJSON(), button: b.toJSON()})}`)
                const surfaces = group.getBoundingClientRect()
                check(a.left >= surfaces.right - .5 || a.bottom <= surfaces.top || a.top >= surfaces.bottom, 'Animated actions cannot cover surface indicators on either card row')
                const robot = group.querySelector<HTMLElement>('[data-agent-presence]')!.getBoundingClientRect()
                check(!document.elementFromPoint(robot.left + robot.width / 2, robot.top + robot.height / 2)?.closest('[aria-label="Settle chat"]'), 'Robot is never a settle-button hit target')
            }
        }
        await movePointer(target.left + 45, target.top + target.height / 2)
        await inspectAnimation()
        check(getComputedStyle(actions).opacity === '1', 'Pointer hover reveals actions')
        await movePointer(900, 750)
        await inspectAnimation()
        check(getComputedStyle(actions).opacity === '0', 'Unhovered settle control stays hidden')
        child.querySelector<HTMLElement>('[role="button"]')!.focus()
        await keyboardFocusStyle('child', true)
        await inspectAnimation()
        check(getComputedStyle(actions).opacity === '1', 'Keyboard focus reveals actions')
        ;(document.activeElement as HTMLElement).blur()
        await keyboardFocusStyle('child', false)
        await movePointer(900, 750, true)
        await sleep(180)
        const menu = child.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
        menu.click()
        await waitForCheck(() => menu.getAttribute('aria-expanded') === 'true' && getComputedStyle(actions).opacity === '1', 'Open menu keeps its action slot revealed')
        await inspectAnimation()
        menu.click(); await sleep(180)
    }
    document.getElementById('rail')!.style.width = '300px'
    results.push('completed agent rows keep robot and settle/menu controls separate during pointer, focus, and menu animations')
    const drawingTop = row('drawing').getBoundingClientRect().top
    for (const id of ['child', 'drawing', 'child', 'drawing']) {
        selected = id; render(); titleReadable('drawing'); titleReadable('child')
        check(row('child').getBoundingClientRect().height === row('drawing').getBoundingClientRect().height && row('child').getBoundingClientRect().height > 60, 'Completed chats keep matching full-size card geometry across selection')
        check(row('drawing').getBoundingClientRect().top === drawingTop, 'Selecting a completed chat does not reshuffle Chats')
    }
    results.push('rapid completed-chat switching keeps titles painted and row geometry stable')
    const scroll = document.querySelector<HTMLElement>('.assistant-sidebar-scrollbar')!
    scroll.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); await sleep()
    const targetTop = row('child').getBoundingClientRect().top
    sessions = sessions.map(item => item.id === 'child' ? session('child', true) : item)
    render(); await sleep(300)
    check(row('child').getBoundingClientRect().top === targetTop, 'Background status changes cannot move a hovered navigation target')
    check(row('child').textContent?.includes('Working'), 'A held card still updates its live status')
    scroll.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })); await sleep(300)
    check(row('child').textContent?.includes('Working') && section('child') === 'Chats', 'Releasing navigation retains unpinned work in Chats')
    check(row('child').getBoundingClientRect().top === targetTop, 'Releasing a status update does not change the creation-order position')
    pinnedIds = new Set(['child']); render(); await sleep(300)
    check(section('child') === 'Pinned', 'Only explicitly pinned work enters Pinned')
    pinnedIds = new Set(); render(); await sleep(300)
    check(section('child') === 'Chats' && row('child').getBoundingClientRect().top === targetTop, 'Unpin returns work to its unchanged Chats position')
    results.push('pointer-held and released targets retain creation order while live status updates; explicit pin/unpin alone changes Pinned membership')
    await checkExplicitOrderControls()
    const button = document.querySelector<HTMLButtonElement>('#rail button')!
    const color = getComputedStyle(button).color
    disabled = true; render()
    check(getComputedStyle(document.querySelector('#rail button')!).color === color, 'Header button color remains stable during pending changes')
    results.push('pending state preserves sidebar action colors')
    for (const width of [240, 300, 420]) {
        document.getElementById('rail')!.style.width = `${width}px`
        row('child').querySelector<HTMLElement>('[role="button"]')!.focus()
        await keyboardFocusStyle('child', true)
        await sleep(180)
        titleReadable('child')
        const status = Array.from(row('child').querySelectorAll('span')).find(element => element.classList.contains('assistant-agent-inbox-working-text'))!
        const settle = row('child').querySelector<HTMLButtonElement>('[aria-label="Working chat cannot be settled"]')!
        const actions = settle.parentElement!.parentElement!
        const menu = row('child').querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
        check(menu.getBoundingClientRect().right <= actions.getBoundingClientRect().right + .5, 'Active card menu fits its reveal slot')
        check(menu.getBoundingClientRect().right <= row('child').querySelector('[role="button"]')!.getBoundingClientRect().right - 2, 'Active card menu stays inside the right edge')
        check(status.getBoundingClientRect().bottom <= settle.getBoundingClientRect().top || status.getBoundingClientRect().right <= settle.getBoundingClientRect().left, 'Right-aligned working state and metadata-line hover actions never overlap')
        check(getComputedStyle(settle.parentElement!.parentElement!).opacity === '1', 'Focus reveals the animated actions')
    }
    results.push('titles, status, and animated actions fit 240/300/420px sidebars without overlap')
    await checkAgentColors()
    for (const mode of ['minimal', 'detailed'] as const) {
        flushSync(() => root.render(header(mode)))
        const headerGroup = document.querySelector<HTMLElement>('[data-assistant-conversation-header] [data-assistant-presence-group]')!
        const robot = headerGroup.querySelector<HTMLElement>('[data-agent-presence]')!
        const terminal = headerGroup.querySelector<HTMLElement>('[data-tui-presence]')!
        const mobile = headerGroup.querySelector<HTMLElement>('[data-mobile-presence]')!
        check(robot && terminal && mobile, `${mode} header has one grouped robot, terminal, and mobile indicator`)
        check(robot.getBoundingClientRect().width === terminal.getBoundingClientRect().width, 'Header robot has the same size as surface indicators')
        check(robot.getBoundingClientRect().right <= terminal.getBoundingClientRect().left, 'Header robot and terminal do not overlap')
        check(terminal.getBoundingClientRect().right <= mobile.getBoundingClientRect().left, 'Header terminal and mobile do not overlap')
        check(getComputedStyle(robot).color !== getComputedStyle(terminal).color, 'Header retains distinct robot color')
        check(robot.getAttribute('title')?.includes('Xara'), 'Agent identity is retained in the header tooltip')
        check(!document.querySelector('[data-header-fixture]')!.textContent?.includes('Agent thread'), 'Header avoids a second labeled agent pill')
        flushSync(() => root.render(header(mode, false)))
        check(!document.querySelector('[data-agent-presence]'), 'Ordinary chat header has no robot indicator')
        check(document.querySelector('[data-tui-presence]'), 'Ordinary chat still shows terminal presence')
    }
    results.push('minimal and detailed headers reuse the robot treatment alongside surface indicators')
    return checkThreadMessages()
}

async function checkThreadMessages() {
    const details = { messageId: 'a', senderThreadId: 'parent', recipientThreadId: 'child', senderLabel: 'Xara', text: 'Read every line.\n'.repeat(30), origin: 'delegation', createdAt: now }
    const receipt = projectThreadMessage(details, now)!
    ;(assistantStore as any).getState = () => ({ snapshot: { sessions: [session('parent'), session('child')], fleetByThreadId: { parent: { agents: { child: { providerSessionId: 'child' } } } } } })
    ;(assistantStore as any).refresh = async () => { throw new Error('Loaded thread links should not need a refresh') }
    const cachedSupporting = { ...receipt, id: 'legacy-supporting', detail: 'Private supporting progress must stay internal.', payload: { ...details, origin: undefined, senderThreadId: 'agent-run:worker-uuid' } }
    flushSync(() => root.render(<div style={{ width: 700 }}><AssistantTimelineThreadMessage activity={receipt} /><AssistantTimelineThreadMessage activity={{ ...receipt, id: 'b' }} /><AssistantTimelineThreadMessage activity={cachedSupporting} /></div>))
    check(!document.body.textContent?.includes(cachedSupporting.detail), 'An old cached supporting-agent update does not render as a peer bubble')
    check(document.body.textContent?.includes('Message from Xara in another thread'), 'Delegation has durable sender attribution above its user-style bubble')
    check(document.querySelectorAll('[data-assistant-thread-message-bubble]').length === 2, 'Each incoming message is its own bubble')
    Array.from(document.querySelectorAll('button')).find(button => button.textContent?.includes('Message from Xara'))!.click(); await sleep()
    check(location.hash === '#/assistant/chat/parent/thread/parent-thread', 'Sender link opens the exact parent with one click')
    const body = document.querySelector<HTMLElement>('[data-assistant-thread-message-body]')!
    const bubble = document.querySelector<HTMLElement>('[data-assistant-thread-message-bubble]')!
    const label = document.querySelector<HTMLElement>('[data-assistant-thread-message-label]')!
    const showMore = Array.from(body.querySelectorAll('button')).find(button => button.textContent === 'Show more')!
    check(showMore, 'Long agent messages use the same Show more treatment as user messages')
    showMore.click(); await sleep(300)
    check(body.textContent?.includes('Show less') && body.textContent.includes('Read every line.'), 'Expanded message exposes full text and Show less')
    check(label.getBoundingClientRect().bottom <= body.getBoundingClientRect().top, 'Sender label stays above the bubble')
    check(Math.abs(bubble.getBoundingClientRect().right - bubble.parentElement!.getBoundingClientRect().right) < 1 && Number.parseFloat(getComputedStyle(body).borderRadius) >= 8, `Received message uses the right aligned user-bubble treatment: ${getComputedStyle(body).borderRadius}`)
    Array.from(body.querySelectorAll('button')).find(button => button.textContent === 'Show less')!.click(); await sleep(300)
    check(body.textContent?.includes('Show more'), 'Expanded peer text can collapse again')
    check(!document.querySelector('[data-assistant-thread-message-notice]'), 'Composer notice is absent')
    flushSync(() => root.render(<AssistantTimelineThreadMessage activity={{ ...receipt, kind: 'thread-collaboration', summary: 'Started an agent thread', payload: { targetThreadId: 'agent-run:child' } }} />))
    Array.from(document.querySelectorAll('button')).find(button => button.textContent?.includes('Open thread'))!.click(); await sleep()
    check(location.hash === '#/assistant/chat/child/thread/child-thread', 'Creation result opens the exact child with one click')
    check(document.querySelector('[data-assistant-action-row]')!.getBoundingClientRect().height < 40, 'Outgoing thread actions use compact rows')
    results.push('right aligned peer bubbles retain complete text and one-click sender navigation; outgoing actions are compact')
    const at = (seconds: number) => new Date(Date.parse(now) + seconds * 1000).toISOString()
    const msg = (id: string, role: 'user' | 'assistant', seconds: number, text: string) => ({ id, role, text, turnId: null, streaming: false, createdAt: at(seconds), updatedAt: at(seconds) })
    const sameText = 'Please run that again.'
    const incoming = projectThreadMessage({ ...details, messageId: 'peer', origin: 'peer', text: sameText, createdAt: at(2) }, at(2))!
    const directRows = [msg('first', 'user', 1, sameText), msg('again', 'user', 3, sameText)]
    for (const [stage, length] of [['direct', 1], ['with-peer', 2], ['reopened', 2]] as const) {
        if (stage === 'reopened') flushSync(() => root.render(<div>Another chat</div>))
        const messages = structuredClone(directRows.slice(0, length))
        const activities = length === 1 ? [] : [structuredClone(incoming)]
        const display = groupTimelineRowsIntoWorkSummaries({
            rows: buildTimelineRows(getTimelineEntries(messages, activities), false, null), messages,
            latestAssistantMessageId: null, latestTurnStartedAt: null, isWorking: false
        })
        flushSync(() => root.render(<div style={{ maxWidth: 900, margin: '0 auto', padding: 20 }}>{display.map(row => row.kind !== 'message' ? null
            : row.threadMessage ? <AssistantTimelineThreadMessage key={row.id} activity={row.threadMessage} displayMode="minimal" />
                : <TimelineMessage key={row.id} message={row.message} isLastAssistantInTurn={false} displayMode="minimal" />)}</div>))
        await sleep(90)
        check(document.querySelectorAll('[data-assistant-thread-message-bubble]').length === activities.length, stage + ' only genuine peers have agent labels')
        check((document.body.textContent || '').split(sameText).length - 1 === length + activities.length, stage + ' identical but distinct messages display once each')
        if (activities.length) check(document.querySelector('[data-assistant-thread-message-label]')?.textContent?.includes('Xara'), stage + ' preserves the sender')
    }
    results.push('Direct input appears once, two deliberate identical user sends and a matching peer message survive switching and reopening')
    const prompt = msg('task-prompt', 'user', 0, 'Check the adapter')
    const progress = msg('task-progress', 'assistant', 1, 'I am checking the adapter now.')
    const send = { id: 'sent-result', kind: 'thread-collaboration', tone: 'tool', summary: 'Sent a message to another thread', detail: 'Verified the adapter and its tests.', turnId: null, createdAt: at(4), payload: { action: 'send', status: 'completed', targetThreadId: 'parent', sentMessageId: 'result-receipt', args: { action: 'send', prompt: 'Verified the adapter and its tests.' } } } as any
    const final = msg('task-final', 'assistant', 5, 'The adapter is ready. Both checks passed.')
    for (const readableFinal of [false, true]) {
        const messages = readableFinal ? [prompt, progress, final] : [prompt, progress]
        const display = groupTimelineRowsIntoWorkSummaries({ rows: buildTimelineRows(getTimelineEntries(messages, [send]), false, null), messages,
            latestAssistantMessageId: readableFinal ? final.id : progress.id, latestTurnStartedAt: at(0), isWorking: false })
        const renderRow = (row: any): any => row.kind === 'message' ? <TimelineMessage message={row.message} peerReply={row.peerReply} isLastAssistantInTurn={row.message.role === 'assistant'} displayMode="minimal" />
            : row.kind === 'turn-work-summary' ? <TimelineTurnWorkSummary key={`${readableFinal}:${row.id}`} displayMode="minimal" startedAt={row.startedAt} completedAt={row.completedAt} outcome={row.outcome} hasWork renderChildren={() => <div data-expanded-task-work>{row.rows.map((nested: any) => <div key={nested.id}>{nested.kind === 'message' ? renderRow(nested) : <AssistantTimelineThreadMessage activity={nested.kind === 'activity' ? nested.activity : nested.activities[0]} />}</div>)}</div>} /> : null
        flushSync(() => root.render(<div style={{ width: 700 }} data-agent-ending-fixture>{display.map(row => <div key={row.id}>{renderRow(row)}</div>)}</div>))
        await sleep(500)
        check(document.body.textContent?.includes('Worked for') && !document.body.textContent?.includes(progress.text), 'Saved task opens with its progress and tool work collapsed')
        const ending = document.querySelector<HTMLButtonElement>(`[data-assistant-peer-reply="${readableFinal ? 'card' : 'timestamp'}"]`)!
        check(ending, 'A sent result is visibly attributed at the task ending')
        const timestamp = document.querySelector('[data-agent-ending-fixture] [data-assistant-message-timestamp]')!
        if (readableFinal) {
            check(document.body.textContent?.includes(final.text) && !document.body.textContent?.includes(send.detail), 'Readable final stays visible and the sent body stays in work')
            check(ending.getBoundingClientRect().width >= 695 && ending.getBoundingClientRect().height <= 44, 'Reply card spans the chat width and stays compact')
            check(Boolean(ending.compareDocumentPosition(timestamp) & Node.DOCUMENT_POSITION_FOLLOWING), 'Reply card is below the answer and before its timestamp')
        } else {
            check(document.body.textContent?.includes(send.detail), 'A peer-only result serves as the readable final for saved history')
            check(timestamp.getAttribute('dateTime') === send.createdAt && timestamp.parentElement === ending.parentElement, 'Peer-only ending has the original sent timestamp with attribution beside it')
        }
        ending.click(); await sleep()
        check(location.hash === '#/assistant/chat/parent/thread/parent-thread?message=zyra-thread-message%3Aresult-receipt', 'Reply ending opens the exact receiving message with one click')
        document.querySelector<HTMLButtonElement>('button[title="Show work"]')!.click(); await sleep(350)
        check(document.body.textContent?.includes(progress.text), 'Collapsed task exposes its original progress on request')
    }
    results.push('legacy peer-only result becomes a readable ending; separate final uses a full-width compact reply card before its timestamp; exact receiving message links and work expansion pass')
    return results
}
;(window as any).sidebarContinuityCheck = location.search.includes('chatOrder=1') ? (async () => { render(); await sleep(300); await checkExplicitOrderControls(); return results })() : location.search.includes('threadMessages=1') ? checkThreadMessages() : location.search.includes('unreadCompletion=1') ? checkUnreadCompletion()
    : location.search.includes('agentColors=1') ? checkAgentColors().then(() => results) : location.search.includes('rowHoverActions=1') ? checkRowHoverActions().catch(error => { console.error(error.stack); throw error }) : location.search.includes('voiceRecorderInput=1') ? checkVoiceRecorderInput(root) : location.search.includes('conversationMarkers=1') ? checkConversationMarkers(root) : run()
