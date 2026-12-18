import { BrowserWindow, type WebContents } from 'electron'
import type { AssistantThreadViewInput } from '../../shared/assistant/contracts'

const tracked = new WeakMap<WebContents, { input: AssistantThreadViewInput }>()

/** Route visibility comes from the renderer; native focus is verified here. */
export function reportDesktopThreadView(
    sender: WebContents,
    input: AssistantThreadViewInput,
    report: (viewId: string, input: AssistantThreadViewInput) => Promise<unknown>
): Promise<unknown> {
    const window = BrowserWindow.fromWebContents(sender)
    if (!window || sender.isDestroyed()) return Promise.resolve({ success: false, error: 'Chat window is unavailable.' })
    let state = tracked.get(sender)
    if (state && !input.viewing && !input.observing && state.input.threadId !== input.threadId) return Promise.resolve({ success: true })
    if (!state) {
        state = { input }
        tracked.set(sender, state)
        const clear = () => { void report(`desktop:${sender.id}`, { ...state!.input, observing: false, viewing: false }).catch(() => undefined) }
        const blur = () => { void report(`desktop:${sender.id}`, { ...state!.input, viewing: false }).catch(() => undefined) }
        window.on('blur', blur)
        window.on('hide', clear)
        window.on('minimize', clear)
        sender.once('destroyed', () => {
            clear()
            window.removeListener('blur', blur)
            window.removeListener('hide', clear)
            window.removeListener('minimize', clear)
            tracked.delete(sender)
        })
    }
    const visible = window.isVisible() && !window.isMinimized()
    state.input = { ...input, observing: input.observing === true && visible, viewing: input.viewing === true && visible && window.isFocused() }
    return report(`desktop:${sender.id}`, state.input)
}
