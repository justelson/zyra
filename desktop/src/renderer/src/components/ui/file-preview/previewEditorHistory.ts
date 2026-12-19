type HistoryAction = 'undo' | 'redo'
type NativeHistory = (action: HistoryAction) => boolean | null
const editors = new WeakMap<EventTarget, NativeHistory>()

// A widget inside the Monaco host (e.g. Find) must keep its own text history.
export function registerEditorHistory(element: HTMLElement, available: NativeHistory) {
    editors.set(element, available)
    return () => { editors.delete(element) }
}

export function previewShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey === event.metaKey) return null
    switch (event.key.toLowerCase()) {
        case 'e': return !event.shiftKey && !event.repeat ? 'mode' : null
        case 'z': return event.shiftKey ? 'redo' : 'undo'
        case 'y': return !event.shiftKey ? 'redo' : null
        default: return null
    }
}

// Keep one checkpoint per editing surface, not one copy of the file per keystroke.
// Both native editors are disposed when the Markdown presentation changes.
function push(stack: string[], value: string) {
    stack.push(value)
    let size = 0
    for (let index = stack.length - 1; index >= 0; index--) {
        size += stack[index].length
        if (size > 2_000_000 || stack.length - index > 20) {
            stack.splice(0, index + 1)
            break
        }
    }
}

export class PreviewEditorHistory {
    private past: string[] = []
    private future: string[] = []
    private base = ''
    private current = ''
    private nativeAction: HistoryAction | null = null

    reset(value: string) {
        this.base = this.current = value
        this.past = []
        this.future = []
        this.nativeAction = null
    }

    edit(value: string) {
        if (value === this.current) return
        // Keep the redo tail if the next undo crosses a mode boundary and
        // disposes the native redo stack. Fresh typing invalidates that tail.
        if (this.nativeAction === 'undo') push(this.future, this.current)
        else if (this.nativeAction === 'redo' && this.future.at(-1) === value) this.future.pop()
        else this.future = []
        this.nativeAction = null
        this.current = value
    }

    sync(draft: string, modeChanged: boolean) {
        if (draft !== this.current) return this.reset(draft) // reload, revert, first read
        if (modeChanged && this.current !== this.base) {
            push(this.past, this.base)
            this.base = this.current
        }
    }

    fallback(event: KeyboardEvent, action: HistoryAction): string | null {
        const path = event.composedPath()
        const host = path.find(target => editors.has(target))
        if (!host) return null
        const available = editors.get(host)?.(action)
        if (available == null) return null
        if (available) {
            this.nativeAction = action
            // A microtask may run before the editor's target-phase handler.
            setTimeout(() => { this.nativeAction = null }, 0)
            return null
        }
        // Only traverse from a known checkpoint; never skip live local edits.
        if (this.current !== this.base) return null
        const value = (action === 'undo' ? this.past : this.future).pop()
        if (value === undefined) return null
        push(action === 'undo' ? this.future : this.past, this.current)
        this.base = this.current = value
        return value
    }
}
