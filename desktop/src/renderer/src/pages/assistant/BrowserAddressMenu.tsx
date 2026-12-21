import { useRef, type RefObject } from 'react'
import { AnchoredMenuPopover } from '@/components/ui/AnchoredMenuPopover'

export const isLocalAddress = (value: string) => /^\s*["']?(?:[a-z]:[\\/]|file:|\\\\)/i.test(value)

export function BrowserAddressMenu({ field, close, navigate, error, menu }: {
    field: HTMLInputElement
    close: () => void
    navigate: (url: string) => void
    error: (message: string) => void
    menu: RefObject<HTMLDivElement | null>
}) {
    const anchor = useRef(field)
    const selection = useRef({ start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0, value: field.value }).current
    const selected = selection.value.slice(selection.start,selection.end)
    const restore = () => {
        field.focus({ preventScroll: true })
        field.setSelectionRange(selection.start, selection.end)
    }
    const doc = field.ownerDocument
    async function run(action: string) {
        close()
        if (!field.isConnected) return
        restore()
        if (action === 'search') return navigate(`https://www.google.com/search?q=${encodeURIComponent(selected.trim())}`)
        if (action === 'all') return field.select()
        if (action === 'paste' || action === 'go') {
            try {
                const text = (await navigator.clipboard.readText()).replace(/[\r\n]/g,'')
                if (!text || !field.isConnected || field.value !== selection.value || doc.activeElement !== field) return
                if (action === 'go') return navigate(text.trim())
                restore()
                if (!doc.execCommand('insertText',false,text)) error('Could not paste. Use the keyboard shortcut instead.')
            } catch { error('Could not read the clipboard. Use the paste shortcut instead.') }
            return
        }
        if (!doc.execCommand(action)) error(`Could not ${action} the selection.`)
    }
    const item = (id: string, label: string, disabled = false) => <button type="button" role="menuitem" disabled={disabled}
        className="block w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--surface-hover)] disabled:pointer-events-none disabled:opacity-40"
        onMouseDown={event => event.preventDefault()} onClick={() => void run(id)}>{label}</button>
    return <AnchoredMenuPopover anchorRef={anchor} contentRef={menu} width={200} label="Address actions" onClose={close} browserZIndex={410}>
        {item('undo','Undo',!doc.queryCommandEnabled('undo'))}
        {item('redo','Redo',!doc.queryCommandEnabled('redo'))}
        <hr className="my-1 border-[var(--surface-divider)]" />
        {item('cut','Cut',!selected)}{item('copy','Copy',!selected)}{item('paste','Paste')}
        {item('go','Paste and go or search')}
        {item('delete','Delete',!selected)}{item('all','Select all',!selection.value)}
        {selected.trim() && !isLocalAddress(selection.value) && item('search','Search Google for selection')}
    </AnchoredMenuPopover>
}
