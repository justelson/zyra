import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { AssistantTerminalViewport } from '../../src/renderer/src/pages/assistant/AssistantTerminalViewport'
import { AssistantTerminalWorkspace } from '../../src/renderer/src/pages/assistant/AssistantTerminalWorkspace'
import type { Terminal } from 'xterm'
import type { DevScopePreviewTerminalSessionSummary } from '../../src/shared/contracts/devscope-api'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const writes: Array<{ sessionId: string; data: string }> = []
const sizes: Array<{ sessionId: string; cols: number; rows: number }> = []
let transfer = false
let resolveTransfer: (() => void) | undefined
const listeners = new Set<(event: any) => void>()
const errors: string[] = []
window.addEventListener('error', event => errors.push(event.error?.stack || event.message))
window.addEventListener('unhandledrejection', event => errors.push(event.reason?.stack || String(event.reason)))
const onError = (message: string) => errors.push(message)
Object.assign(window, { devscope: {
    writePreviewTerminal: async (input: { sessionId: string; data: string }) => { writes.push(input); return { success: true } },
    resizePreviewTerminal: async (input: typeof sizes[number]) => { sizes.push(input); return { success: true } },
    listPreviewTerminalSessions: async (input: { restoreSessionId?: string }) => {
        if (input.restoreSessionId) {
            await new Promise<void>(resolve => { resolveTransfer = resolve })
            return { success: true, sessions: [{ sessionId: 'a', startedAt: 1, screen: { cols: 118, rows: 20, data: 'recent\r\n> ', sequence: 7 } }] }
        }
        return { success: true, sessions: ['a', 'b'].map(sessionId => ({
            sessionId, cwd: sessionId + '-dir', title: sessionId, shell: 'cmd', groupKey: 'fixture', status: 'running',
            startedAt: 1, hasViewport: transfer, recentOutput: transfer ? 'stale text\x1b[6n' : ''
        })) }
    },
    setPreviewTerminalTitle: async () => ({ success: true }),
    onPreviewTerminalEvent: (listener: (event: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) }
} })
const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message) }
const rootHost = document.createElement('div')
document.body.append(rootHost)
const root = createRoot(rootHost)
const noop = () => {}
function Fixture({ activeId, focusRequestId, visible = true }: { activeId: string; focusRequestId: number; visible?: boolean }) {
    return <><input id="composer" /><div style={{ display: 'flex' }}>{['a', 'b'].map(id => <div id={id} key={id} style={{ width: 380, height: 200 }}>
        <AssistantTerminalViewport session={{ sessionId: id } as DevScopePreviewTerminalSessionSummary} initialOutput="" theme={{}} fontFamily="monospace" fontSize={12} cursorBlink={false} scrollback={100} active={activeId === id} visible={visible} focusRequestId={focusRequestId} onActivate={noop} onNewTerminal={noop} onSplitHorizontal={noop} onSplitVertical={noop} onCloseTerminal={noop} onClearTerminal={noop} onRestartTerminal={noop} onError={onError} />
    </div>)}</div></>
}
const delay = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms))
async function settle(predicate: () => boolean, message: string) {
    for (let attempt = 0; attempt < 100; attempt++) { await act(async () => { await delay() }); if (predicate()) return }
    throw new Error(message)
}
function paste(id: string, data: string) {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', data)
    document.querySelector(`#${id} textarea`)!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
}
function typeKey(id: string, key: string) {
    const textarea = document.querySelector(`#${id} textarea`)!
    for (const type of ['keydown', 'keypress', 'keyup']) textarea.dispatchEvent(new KeyboardEvent(type, { key, code: 'KeyX', charCode: type === 'keypress' ? key.charCodeAt(0) : 0, keyCode: key.toUpperCase().charCodeAt(0), bubbles: true, cancelable: true }))
}
function selectedTerminal() {
    const node = Array.from(document.querySelectorAll('.xterm')).find(element => element.getBoundingClientRect().width > 0)
    return (node?.parentElement as (HTMLElement & { fixtureTerminal: Terminal }) | undefined)?.fixtureTerminal
}
function terminalText() {
    const buffer = selectedTerminal()!.buffer.active
    return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString(true)).join('\n').trim()
}
async function output(sessionId: string, data: string, sequence?: number) {
    await act(async () => {
        for (const listener of listeners) listener({ type: 'output', sessionId, data, sequence })
        await delay()
    })
}
async function switchSession(id: string) {
    await act(async () => document.querySelector<HTMLButtonElement>('button[title="' + id + '-dir"]')!.click())
    await settle(() => !!selectedTerminal() && !!document.querySelector('button[aria-current="page"][title="' + id + '-dir"]'), 'session ' + id + ' is selected')
}
async function checkWorkspace() {
    const workspace = (active: boolean) => <AssistantTerminalWorkspace workspaceKey="fixture" projectPath={null} active={active} />
    writes.length = sizes.length = 0
    rootHost.style.width = '1120px'
    await act(async () => root.render(workspace(true)))
    await switchSession('a')
    await settle(() => (selectedTerminal()?.cols || 0) > 105, 'initial terminal has room for long command')
    const previous = 'previous-command-'.repeat(6)
    await output('a', '> ' + previous)
    check(terminalText().endsWith(previous), 'test command starts on a single line')
    await output('a', '\r\x1b[2K> \x1b[6n')
    await settle(() => writes.length === 1 && terminalText() === '>', 'line was erased and cursor position was acknowledged')
    await switchSession('b')
    await output('b', '> unfinished')
    rootHost.style.width = '570px'
    await settle(() => (selectedTerminal()?.cols || 100) < 70, 'other session resizes')
    await switchSession('a')
    await settle(() => (selectedTerminal()?.cols || 100) < 70, 'restored terminal fits its new width')
    check(terminalText() === '>', 'cleared command reappeared after tab switch: ' + JSON.stringify(terminalText()))
    check(writes.length === 1, 'tab switch replayed a cursor query to the shell')
    await output('a', 'submitted\r\n> ')
    await switchSession('b')
    check(terminalText() === '> unfinished', 'unsent input survives switching')
    await output('a', 'background\r\n> \x1b[6n')
    await settle(() => writes.length === 2, 'hidden session handles live queries exactly once')
    await switchSession('a')
    check(terminalText() === '> submitted\n> background\n>', 'history and new prompt survive hidden output')
    const sizeCount = sizes.length
    await act(async () => root.render(workspace(false)))
    await act(async () => root.render(workspace(true)))
    await switchSession('b')
    await switchSession('a')
    await act(async () => { await delay(); await delay() })
    check(writes.length === 2 && terminalText().endsWith('\n>'), 'no replay or input on return')
    check(sizes.length === sizeCount, 'revealing an unchanged workspace must not resize the shell')
    await act(async () => root.render(null))
    check(listeners.size === 0, 'closing a workspace releases all hidden panes')
    transfer = true
    await act(async () => root.render(workspace(true)))
    await settle(() => !!resolveTransfer, 'remounted session asks for its actual screen')
    await output('a', 'recent\r\n> ', 7)
    await output('a', 'later\r\n> ', 8)
    resolveTransfer!()
    await settle(() => !!selectedTerminal() && terminalText().endsWith('later\n>'), 'new output arrives during restore')
    check(terminalText() === 'recent\n> later\n>' && writes.length === 2, 'restore excludes stale keystrokes and duplicates')
}
Object.assign(window, { terminalInputCheck: (async () => {
    await act(async () => root.render(<Fixture activeId="a" focusRequestId={1} />))
    const composer = document.querySelector<HTMLInputElement>('#composer')!
    composer.focus()
    ;(window as any).releaseTerminalRuntime()
    await settle(() => document.querySelectorAll('.xterm textarea').length === 2, 'both real xterm surfaces load')
    check(document.activeElement === composer, 'late runtime startup must retain composer focus')

    await act(async () => root.render(<Fixture activeId="a" focusRequestId={2} />))
    check(document.querySelector('#a')!.contains(document.activeElement), 'explicit request focuses session A')
    typeKey('a', 'x')
    await settle(() => writes.some(write => write.sessionId === 'a' && write.data === 'x'), 'keyboard input reaches session A')
    paste('a', 'alpha')
    await settle(() => writes.some(write => write.sessionId === 'a' && write.data === 'alpha'), 'paste reaches session A')
    await act(async () => root.render(<Fixture activeId="b" focusRequestId={3} />))
    check(document.querySelector('#b')!.contains(document.activeElement), 'switch focuses session B')
    paste('b', 'beta')
    await settle(() => writes.some(write => write.sessionId === 'b' && write.data === 'beta'), 'paste reaches session B')
    const count = writes.length
    typeKey('a', 'z')
    paste('a', 'stale-input')
    await act(async () => { await delay() })
    check(writes.length === count, 'stale paste into an inactive pane is blocked')
    for (const listener of listeners) listener({ type: 'output', sessionId: 'a', data: '\x1b[6n' })
    await settle(() => writes.some(write => write.sessionId === 'a' && /^\x1b\[\d+;\d+R$/.test(write.data)), 'unfocused pane still replies to cursor-position query')
    check(document.querySelector('#b')!.contains(document.activeElement), 'background output retains session B focus')
    await act(async () => root.render(<Fixture activeId="b" focusRequestId={3} visible={false} />))
    const hiddenCount = writes.length
    paste('b', 'hidden-input')
    await act(async () => { await delay() })
    check(writes.length === hiddenCount, 'hidden terminal rejects stale paste')
    await checkWorkspace()
    // Also close during a submitted write and a pending fit. xterm can schedule
    // its final viewport refresh after React removes the containing tab.
    for (const listener of listeners) listener({ type: 'output', sessionId: 'a', data: '\r\n> ' })
    await act(async () => root.unmount())
    await delay(150)
    check(errors.length === 0, `terminal errors: ${errors.join(', ')}`)
    check(listeners.size === 0, 'unmount releases session event subscriptions')
    return ['late startup preserves focus', 'typing and paste stay in their selected session', 'inactive and hidden input blocked', 'unfocused terminal protocol replies preserved', 'background output preserves focus', 'tab changes preserve the real prompt, pending edits and hidden output without replay or redundant resizes', 'subscriptions cleaned up']
})() })
