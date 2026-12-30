import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { MemoryRouter } from 'react-router-dom'
import { SettingsProvider } from '../../src/renderer/src/lib/settings'
import { AssistantChatSessionsRail } from '../../src/renderer/src/pages/assistant/AssistantChatSessionsRail'
import { AssistantConversationHeader } from '../../src/renderer/src/pages/assistant/AssistantConversationHeader'
import { createChatActionMenuItems } from '../../src/renderer/src/pages/assistant/assistant-chat-actions-menu'
import { createSessionActionMenuItems } from '../../src/renderer/src/pages/assistant/assistant-sessions-rail-menus'
import { resolveChatMenuSettlement, setChatSettlement, toggleChatPinned } from '../../src/renderer/src/pages/assistant/assistant-chat-menu-state'
import { usePinnedSessionIds, writePinnedSessionIds } from '../../src/renderer/src/pages/assistant/assistant-pinned-sessions'
import { useAssistantSettlementOverrides, setAssistantSettlementOverrides } from '../../src/renderer/src/pages/assistant/assistant-settlement-store'
import type { AssistantSession, AssistantThread } from '../../src/shared/assistant/contracts'

const root = createRoot(document.getElementById('root')!)
const now = new Date().toISOString()
const sleep = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms))
function check(value: unknown, message: string) { if (!value) throw Error(message) }
function session(id: string): AssistantSession {
    const thread = { id: `${id}-thread`, providerThreadId: `${id}-canonical`, source: 'root', state: 'ready',
        model: 'openai-codex/gpt-6.1-sol', messages: [{ id: `${id}-answer`, role: 'assistant', text: 'Saved answer', createdAt: now, updatedAt: now }], messageCount: 1, activities: [], pendingApprovals: [], pendingUserInputs: [],
        createdAt: now, updatedAt: now, canonicalPresence: { state: 'ready', clients: [] } } as unknown as AssistantThread
    return { id, title: `${id} chat`, createdAt: now, updatedAt: now, projectPath: null,
        threads: [thread], activeThreadId: thread.id, threadIds: [thread.id], archived: false } as AssistantSession
}
let sessions = [session('selected'), session('other')]
const calls: string[] = []
const stopToasts: string[] = []
let recoveryCommandsPending = false
let stopFails = false
// Synthetic profile APIs for the real SettingsProvider and registry keycaps.
// No installed preferences or credentials participate in this menu fixture.
;(window as any).devscope = {
    copyToClipboard: async (value: string) => { calls.push(`copy:${value}`); return { success: true } },
    assistant: { settleSession: async (id: string, settled: boolean) => {
        const target = sessions.find(session => session.id === id)
        if (!target) return { success: false, error: 'Fixture chat missing' }
        Object.assign(target, { settled, settlementManual: true })
        renderMenus()
        return { success: true }
    } },
    preferences: { onChanged: () => () => {}, get: async () => ({ success: true, snapshot: { revision: 0, settings: { assistantMemoryEnabled: false }, desktopLegacyMigrationComplete: true } }) },
    secrets: { migrateLegacyHostedAiKeys: async () => ({ success: true, status: { groqConfigured: false, geminiConfigured: false, legacyMigrationComplete: true } }) }
}
let headerMode: 'minimal' | 'detailed' = 'detailed'
let headerTitle = ''
function Header() {
    const target = sessions[0]
    const pins = usePinnedSessionIds()
    const [overrides] = useAssistantSettlementOverrides()
    const state = resolveChatMenuSettlement(target, overrides, pins.has(target.id), target.activeThreadId!)
    return <div className="h-9" data-menu-header><AssistantConversationHeader
        displayMode={headerMode} rightPanelOpen={false} rightPanelMode="none" selectedSessionTitle={headerTitle || target.title} canonicalThreadId="selected-canonical"
        activeThreadIsSubagent={false} activeThreadLabel={null} latestProjectLabel="Chat" selectedProjectTooltip="" selectedProjectPath={null}
        projectDirectoryLocked={false} pinned={pins.has(target.id)} settled={state.settled} settlementDisabled={state.priority}
        actionsDisabled={recoveryCommandsPending} onShowToast={message => stopToasts.push(message)}
        onTogglePinned={() => { toggleChatPinned(target.id) }} onToggleSettlement={() => setChatSettlement(target, !state.settled)}
        onRegenerateTitle={() => { calls.push(`regenerate:${target.id}`) }}
        onCreateThread={() => { calls.push(`thread:${target.id}`) }} onRenameChat={() => { calls.push(`rename:${target.id}`) }}
        onCreateProjectChat={() => {}} onChooseProject={() => { calls.push(`project:${target.id}`) }}
        onStopActiveTurn={async () => { if (stopFails) throw new Error('Synthetic failed Stop'); calls.push(`stop:${target.id}`) }}
        onArchiveChat={() => { calls.push(`archive:${target.id}`) }} onDeleteChat={() => { calls.push(`delete:${target.id}`) }} onToggleRightSidebar={() => {}} />
    </div>
}
function renderMenus() { flushSync(() => root.render(<SettingsProvider><MemoryRouter><Header /><div className="flex h-[620px]">
    <AssistantChatSessionsRail collapsed={false} width={322} previewPinned={false} agentInboxEnabled
        projectIconOverrides={{}} projects={[]} sessions={sessions} activeSessionId="selected" activeThreadId="selected-thread"
        commandPending={false} pendingControlThreadIds={new Set()} onCreateChat={() => {}} onCreateProjectChat={() => {}}
        onSelectSession={() => {}} onSelectThread={() => {}} onRenameSession={() => {}}
        onCreateThread={id => { calls.push(`thread:${id}`) }} onChooseSessionProject={target => { calls.push(`project:${target.id}`) }}
        onArchiveSession={id => { calls.push(`archive:${id}`) }} onDeleteSession={async () => ({ success: true })}
        onPreviewPinnedChange={() => {}} onShowToast={() => {}} />
</div></MemoryRouter></SettingsProvider>)) }
renderMenus()
function PreferenceProbe() {
    const pins = usePinnedSessionIds()
    const [settlement] = useAssistantSettlementOverrides()
    return <output data-preferences data-pinned={[...pins].join(',')} data-settled={Object.keys(settlement).join(',')} />
}
async function checkPreferenceRemount() {
    flushSync(() => root.render(null))
    localStorage.setItem('assistant:pinned-session-ids:v1', JSON.stringify(['saved-pin']))
    localStorage.setItem('assistant:agent-inbox-settled-overrides:v1', JSON.stringify({ 'saved-settlement': {state:'settled', activityAt:now} }))
    flushSync(() => root.render(<PreferenceProbe/>)); await sleep()
    const probe = () => document.querySelector<HTMLElement>('[data-preferences]')!.dataset
    check(probe().pinned === 'saved-pin' && probe().settled === 'saved-settlement', 'Remount reads choices saved while no chat surface was mounted')
    flushSync(() => root.render(null))
    const originalSetItem = Storage.prototype.setItem
    try {
        Storage.prototype.setItem = () => { throw new DOMException('Quota exceeded', 'QuotaExceededError') }
        writePinnedSessionIds(new Set(['memory-pin']))
        setAssistantSettlementOverrides({'memory-settlement': {state:'settled', activityAt:now}})
        flushSync(() => root.render(<PreferenceProbe/>)); await sleep()
        check(probe().pinned === 'memory-pin' && probe().settled === 'memory-settlement', 'Failed storage writes retain both choices across remount')
    } finally {
        flushSync(() => root.render(null))
        Storage.prototype.setItem = originalSetItem
        writePinnedSessionIds(new Set())
        setAssistantSettlementOverrides({})
        renderMenus()
    }
}
function button(label: string) {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')).find(item => (item.getAttribute('aria-label') || item.textContent?.trim()) === label)!
}
async function move(x: number, y: number) {
    const request = { x, y, type: 'mouseMove', done: false }
    ;(window as any).sidebarPointerRequest = request
    for (let count = 0; !request.done && count < 100; count++) await sleep(10)
    check(request.done, 'Electron delivered pointer movement'); await sleep()
}
async function clickMenu(label: string) {
    await clickTarget(button(label))
}
async function clickTarget(target: Element) {
    const rect = target.getBoundingClientRect()
    for (const type of ['mouseDown', 'mouseUp']) {
        const request = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, type, done: false }
        ;(window as any).sidebarPointerRequest = request
        for (let count = 0; !request.done && count < 100; count++) await sleep(10)
        check(request.done, 'Electron delivered the first native menu click')
    }
    await sleep()
}
async function hover(label: string) {
    check(button(label), `Hover target ${label} exists; menu: ${Array.from(document.querySelectorAll('[role="menu"]')).map(menu => menu.textContent).join(' | ')}`)
    const rect = button(label).getBoundingClientRect()
    // Re-enter reopened menus so the real submenu pointer-enter runs.
    await move(Math.max(4, innerWidth - 20), Math.max(4, innerHeight - 20))
    await move(rect.left + 40, rect.top + rect.height / 2)
    if (label === 'Thread' && !button('New thread')) {
        const x = rect.left + 40, y = rect.top + rect.height / 2
        console.error(JSON.stringify({ label, rect: rect.toJSON(), hover: button(label).matches(':hover'), hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 500), menu: [...document.querySelectorAll('[role="menu"]')].map(menu => menu.outerHTML.slice(0, 1200)) }))
    }
}
async function sidebar(id = 'other') {
    const row = document.querySelector<HTMLElement>(`[data-agent-inbox-layout-id="${id}"] [role="button"]`)!
    check(row, `Sidebar target ${id} exists; rows: ${Array.from(document.querySelectorAll('[data-agent-inbox-layout-id]')).map(item => item.getAttribute('data-agent-inbox-layout-id')).join(',')}`)
    const rect = row.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 45, clientY: rect.top + rect.height / 2 }))
    await sleep(100)
}
const titleButton = () => document.querySelector<HTMLButtonElement>('[data-menu-header] button[aria-haspopup="menu"]')!
async function header() {
    const trigger = titleButton()
    check(trigger.textContent === (headerTitle || sessions[0].title), 'The chat title itself opens chat actions')
    trigger.click(); await sleep(100)
}
async function checkTitleTrigger() {
    await move(innerWidth - 30, innerHeight - 30)
    const host = document.querySelector<HTMLElement>('[data-menu-header]')!
    for (const mode of ['minimal', 'detailed'] as const) {
        headerMode = mode
        headerTitle = 'Review browser permissions and profile settings on a narrow screen'
        host.style.width = '255px'
        renderMenus(); await sleep(100)
        const trigger = titleButton()
        check(trigger.textContent === headerTitle, 'The chat title itself opens chat actions')
        const chevron = trigger.querySelector('svg.lucide-chevron-down')!
        check(chevron?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), 'Down chevron is visible before hover')
        check(chevron.getBoundingClientRect().right <= host.getBoundingClientRect().right, 'The title truncates before the chevron')
        await clickTarget(trigger.querySelector('span')!)
        check(trigger.getAttribute('aria-expanded') === 'true' && button('Rename chat'), 'Clicking the title text opens the menu')
        const menu = button('Rename chat').closest('[role="menu"]')!.getBoundingClientRect()
        check(Math.abs(menu.left - trigger.getBoundingClientRect().left) < 1, 'Menu aligns to the start of the title')
        await clickTarget(chevron)
        check(trigger.getAttribute('aria-expanded') === 'false', 'Chevron toggles the same menu')
    }
    host.style.width = ''
    headerTitle = ''
    renderMenus(); await sleep(100)
}
;(window as any).chatMenuReview = async (surface: string) => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await sleep(100)
    if (surface === 'header') {
        headerTitle = 'Review browser permissions'
        renderMenus(); await sleep(100)
        await header()
    } else { await sidebar(); await hover('Thread') }
    await sleep(250)
}
async function run() {
    if ((window as any).stopRecoveryOnly) {
        await sleep(150)
        await header()
        check(Array.from(document.querySelectorAll('[role="menu"] button')).filter(item => item.textContent?.trim() === 'Stop active turn').length === 1, 'Recovery menu contains exactly one Stop action')
        check(button('Stop active turn') && !button('Stop active turn').disabled, 'Recovery Stop is present without running UI state or presence')
        button('Stop active turn').click(); await sleep(100)
        check(calls.filter(call => call === 'stop:selected').length === 1, 'Recovery Stop invokes the owning chat once')
        recoveryCommandsPending = true; renderMenus(); await sleep(100); await header()
        check(button('Rename chat').disabled && !button('Stop active turn').disabled, 'A pending chat command cannot hide or disable recovery Stop')
        stopFails = true; button('Stop active turn').click(); await sleep(100)
        check(stopToasts.at(-1) === 'Synthetic failed Stop', 'Failed Stop is reported rather than claiming work stopped')
        check(calls.filter(call => call === 'stop:selected').length === 1, 'Failed Stop is not reported as successful')
        stopFails = false
        return ['recovery Stop in terminal/unknown UI; owning chat targeted once; independent of pending commands; failures remain visible']
    }
    const noop = () => {}
    const options = { canonicalThreadId: 'test', projectPath: null, projectLocked: false, onCopyThreadId: noop, onRename: noop, onArchive: noop, onDelete: noop }
    const flatten = (items: ReturnType<typeof createChatActionMenuItems>) => items.flatMap(item => [
        ...(item.submenuOnly ? item.choices!.map(choice => choice.id) : [item.id]), ...(item.secondaryAction ? [item.secondaryAction.id] : [])
    ]).sort().join(',')
    check(flatten(createChatActionMenuItems(options)) === flatten(createChatActionMenuItems(options, true)), 'Header/sidebar share the complete action union')
    const unattached = session('unattached')
    unattached.threads[0].providerThreadId = null
    const threadActions = createSessionActionMenuItems({ session: unattached, onOpenRename: noop, onArchiveSession: noop, onDeleteRequest: noop, onCopyThreadId: noop }).find(item => item.id === 'thread-actions')
    check(threadActions?.choices?.find(item => item.id === 'copy-thread-id')?.disabled, 'An unattached sidebar chat cannot copy its local thread ID')
    await sleep(150)
    await checkTitleTrigger()
    await header()
    for (const label of ['Settle chat', 'Pin chat', 'Rename chat', 'Regenerate chat title', 'Thread', 'Project', 'Archive chat', 'Delete chat']) check(button(label), `Header contains ${label}`)
    check(button('Thread').getBoundingClientRect().height <= 29, 'header menu rows are compact')
    check(!/Move up|Move down/.test(document.querySelector('[role="menu"]')!.textContent || ''), 'manual direction options stay out of chat menus')
    await hover('Thread'); check(button('New thread') && button('Copy thread ID'), 'header retains thread actions in a compact submenu')
    check(button('New thread').getBoundingClientRect().height <= 29, 'header portaled submenu uses the same compact density')
    await hover('Project'); check(button('Attach project'), 'header retains the project action when available')
    check(Array.from(document.querySelectorAll('[role="menu"] button')).filter(item => item.textContent?.trim() === 'Stop active turn').length === 1, 'Header contains exactly one Stop action')
    check(button('Stop active turn') && !button('Stop active turn').disabled, 'Stop remains reachable even when saved chat state is ready and presence is absent')
    button('Stop active turn').click(); await sleep(100)
    check(calls.includes('stop:selected'), 'Recovery Stop targets its owning chat')
    await header()
    button('Pin chat').click(); await sleep(100)
    await sidebar('selected'); check(button('Unpin chat') && !button('Unpin chat to settle'), 'Header pin reaches sidebar and hides unavailable settlement')
    button('Unpin chat').click(); await sleep(100)
    await header(); check(button('Pin chat'), 'Sidebar unpin reaches header'); button('Settle chat').click(); await sleep(100)
    await sidebar('selected'); check(button('Un-settle chat'), 'Header settlement reaches sidebar'); button('Un-settle chat').click(); await sleep(100)
    await header(); check(button('Settle chat'), 'Sidebar unsettle reaches header'); button('Regenerate chat title').click(); await sleep()
    check(calls.includes('regenerate:selected'), 'Header regeneration callback is wired')
    await sidebar(); check(!button('New thread') && !button('Attach project'), 'Sidebar keeps secondary actions in submenus')
    const rowHeight = button('Thread').getBoundingClientRect().height
    check(rowHeight >= 27 && rowHeight <= 29, `Sidebar rows stay compact (${rowHeight}px during menu animation)`)
    await hover('Thread'); check(button('New thread') && button('Copy thread ID'), 'Thread submenu opens on hover')
    check(button('New thread').getBoundingClientRect().height <= 29, 'sidebar portaled submenu uses the same compact density')
    const rect = button('Copy thread ID').getBoundingClientRect(); await move(rect.left + 40, rect.top + rect.height / 2); await sleep(200)
    check(button('Copy thread ID'), 'Pointer can cross the submenu gap'); await clickMenu('Copy thread ID')
    check(calls.includes('copy:other-canonical'), 'Copy targets the clicked, unselected chat canonical thread')
    const more = document.querySelector<HTMLButtonElement>('[data-agent-inbox-layout-id="other"] button[aria-haspopup="menu"]')!
    more.click(); await sleep(100); await hover('Thread')
    check(button('Copy thread ID'), 'toolbar opens its Thread submenu on the first attempt')
    let frameDelivered = false
    requestAnimationFrame(() => { frameDelivered = true })
    await sleep(100)
    check(frameDelivered, 'the hidden menu fixture delivers native animation frames')
    sessions = sessions.map(session => ({ ...session, threads: session.threads.map(thread => ({ ...thread, updatedAt: new Date().toISOString() })) }))
    renderMenus(); await sleep(100)
    check(button('Copy thread ID'), 'live sidebar rerender preserves the open Thread submenu until its action is selected')
    const copiedBeforeRefresh = calls.filter(call => call === 'copy:other-canonical').length
    await clickMenu('Copy thread ID')
    check(calls.filter(call => call === 'copy:other-canonical').length === copiedBeforeRefresh + 1, 'the first Copy click after a sidebar update reaches the clipboard')
    await sidebar(); await hover('Thread'); button('New thread').click(); await sleep(); check(calls.includes('thread:other'), 'New thread targets clicked chat')
    await sidebar(); await hover('Project'); button('Attach project').click(); await sleep(); check(calls.includes('project:other'), 'Project picker targets clicked chat')
    await sidebar()
    const navigationEvents: string[] = []
    const traceNavigation = (event: Event) => navigationEvents.push(`${event.type}:${(event.target as HTMLElement)?.textContent?.slice(0, 80)}`)
    for (const type of ['focusin', 'mouseover', 'scroll']) document.addEventListener(type, traceNavigation, true)
    button('Thread').focus(); button('Thread').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    // React may commit the keyboard-opened portal after a busy runner's next
    // frame. Wait for the actual focus receipt, then verify it stays put.
    const focusDeadline = performance.now() + 1000
    while (document.activeElement !== button('New thread') && performance.now() < focusDeadline) await sleep(10)
    const focusArrived = document.activeElement === button('New thread')
    // Chromium can deliver this after menu animation/layout even though the
    // pointer has not moved. Reproduce the hosted focus-loss event ordering.
    button('Thread').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: button('Project') }))
    button('Project').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await sleep(250)
    for (const type of ['focusin', 'mouseover', 'scroll']) document.removeEventListener(type, traceNavigation, true)
    check(focusArrived && document.activeElement === button('New thread'), `Keyboard enters an existing or newly mounted submenu and retains focus; arrived=${focusArrived}; active=${document.activeElement?.textContent?.slice(0, 80)}; menus=${Array.from(document.querySelectorAll('[role="menu"]')).map(menu => menu.textContent).join(' | ')}; events=${navigationEvents.join(',')}`)
    await hover('Project')
    check(button('Attach project') && !button('New thread'), 'actual native pointer movement resumes submenu hover after keyboard navigation')
    await hover('Thread')
    button('New thread').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await sleep()
    check(document.activeElement === button('Thread') && !button('New thread'), 'Keyboard returns to submenu parent')
    button('Thread').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(); check(!document.querySelector('[role="menu"]'), 'Escape dismisses context menu')
    await sidebar(); button('Delete chat').click(); await sleep(); check(document.body.textContent?.includes('Delete chat?'), 'Sidebar preserves delete confirmation')
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.trim() === 'Cancel')!.click(); await sleep()
    await checkPreferenceRemount()
    return ['shared complete chat actions; first native Copy click and live-update submenu continuity with real animation frames; compact hover/gap crossing; keyboard enter/switch/return/Escape; unselected chat targeting; pin/settlement synchronization; delete confirmation retained']
}
;(window as any).sidebarEdgeCheck = run()
