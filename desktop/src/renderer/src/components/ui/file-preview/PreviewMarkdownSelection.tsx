import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { SelectionActionBar } from '../SelectionActionBar'
import { selectionToolbarPosition } from '../selection-actions'
import { usePreviewAskActions } from './PreviewAskZyra'

function selectionAnchor(range: Range, text: string) {
    const block = (node: Node) => (node.nodeType === Node.ELEMENT_NODE ? node as HTMLElement : node.parentElement)?.closest<HTMLElement>('[data-markdown-start][data-markdown-end]')
    const first = block(range.startContainer), last = block(range.endContainer)
    if (!first || !last) return
    const walker = first.ownerDocument.createTreeWalker(first, NodeFilter.SHOW_TEXT)
    let before = ''
    for (let leaf = walker.nextNode(); leaf; leaf = walker.nextNode()) {
        if (leaf.parentElement?.closest('button, [aria-hidden=true], textarea')) continue
        if (leaf === range.startContainer) { before += leaf.textContent?.slice(0, range.startOffset) || ''; break }
        if (range.comparePoint(leaf, 0) >= 0) break
        before += leaf.textContent
    }
    return { start: Number(first.dataset.markdownStart), end: Number(last.dataset.markdownEnd),
        renderedStart: before.length, occurrence: before.split(text).length - 1 }
}

export function PreviewMarkdownSelection({ rootRef, formatting }: { rootRef: RefObject<HTMLDivElement | null>; formatting?: ReactNode }) {
    const actions = usePreviewAskActions()
    const [selection, setSelection] = useState<{ text: string; range: Range } | null>(null)
    const toolbar = useRef<HTMLDivElement>(null)
    const enabled = Boolean(actions?.active || formatting)
    useEffect(() => {
        const root = rootRef.current
        if (!root || !enabled) { setSelection(null); return }
        const doc = root.ownerDocument
        let dragging = false
        const update = () => {
            const selected = doc.getSelection()
            if (dragging || !selected || selected.isCollapsed || selected.rangeCount !== 1 ||
                !root.contains(selected.anchorNode) || !root.contains(selected.focusNode)) {
                setSelection(null)
                return
            }
            const text = selected.toString()
            setSelection(text.trim() ? { text, range: selected.getRangeAt(0).cloneRange() } : null)
        }
        const down = (event: PointerEvent) => {
            if (toolbar.current?.contains(event.target as Node)) return
            dragging = root.contains(event.target as Node)
            setSelection(null)
        }
        const up = () => { if (dragging) { dragging = false; update() } }
        doc.addEventListener('selectionchange', update)
        doc.addEventListener('pointerdown', down, true)
        doc.addEventListener('pointerup', up, true)
        doc.addEventListener('pointercancel', up, true)
        return () => {
            doc.removeEventListener('selectionchange', update)
            doc.removeEventListener('pointerdown', down, true)
            doc.removeEventListener('pointerup', up, true)
            doc.removeEventListener('pointercancel', up, true)
        }
    }, [enabled, rootRef])
    useLayoutEffect(() => {
        const node = toolbar.current
        const view = node?.ownerDocument.defaultView
        if (!node || !view || !selection) return
        const position = () => {
            const rect = selection.range.getBoundingClientRect()
            if (!rect.height || rect.bottom < 0 || rect.top > view.innerHeight) { setSelection(null); return }
            const { left, top } = selectionToolbarPosition(rect, node.getBoundingClientRect(), { width: view.innerWidth, height: view.innerHeight })
            node.style.left = `${left}px`
            node.style.top = `${top}px`
        }
        const key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setSelection(null) }
            if (event.key === 'Tab' && !event.shiftKey && (event.target === node.ownerDocument.body || rootRef.current?.contains(event.target as Node))) {
                event.preventDefault(); node.querySelector('button')?.focus()
            }
        }
        position()
        view.addEventListener('resize', position)
        view.addEventListener('scroll', position, true)
        view.addEventListener('keydown', key, true)
        return () => {
            view.removeEventListener('resize', position)
            view.removeEventListener('scroll', position, true)
            view.removeEventListener('keydown', key, true)
        }
    }, [selection, actions?.canAsk, actions?.canEdit, rootRef])
    if ((!actions?.active && !formatting) || !selection || !rootRef.current) return null
    const { text } = selection
    const canAsk = actions?.canAsk && text.length <= 64_000
    const dismiss = () => setSelection(null)
    return createPortal(<div ref={toolbar} style={{ position: 'fixed', zIndex: 10000 }}>
        <SelectionActionBar text={text} formatting={formatting} onDismiss={dismiss} onAttached={dismiss}
            onAsk={canAsk ? () => actions.askSelection(text, false, selectionAnchor(selection.range, text)) : undefined}
            onEdit={canAsk && actions.canEdit ? () => actions.askSelection(text, true, selectionAnchor(selection.range, text)) : undefined} />
    </div>, rootRef.current.ownerDocument.body)
}
