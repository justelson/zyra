const ROW_SELECTOR = '[data-assistant-timeline-row-id]'

/** A character, rather than a paragraph origin, also survives text reflow. */
export type AssistantTimelineMediaAnchor = {
    windowKey: string
    scroller: HTMLElement
    row: HTMLElement
    rowId: string
    text: Text
    textValue: string
    textOffset: number
    range: Range
    offsetWithinRow: number
    visible?: boolean
}

type CaretDocument = Omit<Document, 'caretRangeFromPoint'> & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
}

function anchorAtRange(scroller: HTMLElement, windowKey: string, range: Range): AssistantTimelineMediaAnchor | null {
    const text = range.startContainer
    if (text.nodeType !== Node.TEXT_NODE || !text.textContent?.trim()) return null
    const parent = text.parentElement
    // Player labels/timers can remount or change while prose stays connected.
    // Controls, hidden copy text and sandbox documents are not reading anchors.
    if (!parent || parent.closest('button, summary, [aria-hidden="true"], .sr-only, [data-audio-player], [data-video-player]')) return null
    const row = parent.closest<HTMLElement>(ROW_SELECTOR)
    if (!row || !scroller.contains(row)) return null
    const character = range.cloneRange()
    const start = Math.min(range.startOffset, Math.max(0, text.textContent.length - 1))
    character.setStart(text, start)
    character.setEnd(text, start + 1)
    const rect = character.getBoundingClientRect()
    const viewport = scroller.getBoundingClientRect()
    if (!rect.height || rect.bottom <= viewport.top || rect.top >= viewport.bottom) return null
    return {
        windowKey, scroller, row, rowId: row.dataset.assistantTimelineRowId!,
        text: text as Text, textValue: text.textContent, textOffset: start, range: character,
        offsetWithinRow: rect.top - row.getBoundingClientRect().top
    }
}

/** Find visible prose before doing a native caret hit test. Media-only viewports
 * need no caret queries; long replies still have a bounded fallback. */
export function captureAssistantTimelineMediaAnchor(scroller: HTMLElement, windowKey: string): AssistantTimelineMediaAnchor | null {
    if (!scroller.isConnected || scroller.clientHeight <= 0) return null
    const doc = scroller.ownerDocument as CaretDocument
    const viewport = scroller.getBoundingClientRect()
    const atPoint = (x: number, y: number) => {
        const range = doc.caretRangeFromPoint?.(x, y)
        if (!range) return null
        const anchor = anchorAtRange(scroller, windowKey, range)
        return anchor && Math.abs(anchor.range.getBoundingClientRect().top - y) < 32 ? anchor : null
    }
    // Also works without Chromium's caret API. Only inspect mounted semantic blocks.
    const blocks = doc.createTreeWalker(scroller, NodeFilter.SHOW_ELEMENT, {
        acceptNode: node => {
            const element = node as Element
            // Overscan can include entire long answers. Skip their subtrees
            // before traversing hundreds of offscreen paragraphs.
            if (element.matches(ROW_SELECTOR)) {
                const rect = element.getBoundingClientRect()
                if (rect.height && (rect.bottom <= viewport.top || rect.top >= viewport.bottom)) return NodeFilter.FILTER_REJECT
            }
            return element.matches('p, li, pre, h1, h2, h3, h4, h5, h6, td, th, blockquote, header, .whitespace-pre-wrap') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        }
    })
    let inspected = 0
    for (; inspected < 256; inspected++) {
        const block = blocks.nextNode() as Element | null
        if (!block) break
        const rect = block.getBoundingClientRect()
        if (rect.bottom <= viewport.top || rect.top >= viewport.bottom || !rect.height) continue
        const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT)
        let text: Node | null = null
        for (let attempt = 0; attempt < 8; attempt++) {
            const candidate = walker.nextNode()
            if (!candidate) break
            if (candidate.textContent?.trim() && candidate.parentElement && !candidate.parentElement.closest('button, summary, [aria-hidden="true"], .sr-only')) { text = candidate; break }
        }
        if (!text) continue
        if (doc.caretRangeFromPoint) {
            const y = Math.max(rect.top, viewport.top) + Math.min(8, Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top) - 1)
            for (const fraction of [.25, .5, .75]) {
                const left = Math.max(rect.left, viewport.left), right = Math.min(rect.right, viewport.right)
                const anchor = atPoint(left + (right - left) * fraction, y)
                if (anchor) return anchor
            }
        }
        const range = doc.createRange()
        range.setStart(text, 0)
        const anchor = anchorAtRange(scroller, windowKey, range)
        if (anchor) return anchor
    }
    // The visible paragraph can lie beyond the bounded block scan in a single
    // unusually long row. Use one scanline instead of probing 21 media points.
    if (inspected >= 256 && doc.caretRangeFromPoint) {
        for (const fraction of [.25, .5, .75]) {
            const anchor = atPoint(viewport.left + viewport.width * fraction, viewport.top + viewport.height / 2)
            if (anchor) return anchor
        }
    }
    return null
}

/**
 * LegendList MVCP already restores the row's origin. Return ONLY the change
 * inside that row, never the character's viewport displacement (which would
 * count previous-row growth twice).
 */
export function measureAssistantTimelineMediaAnchorDelta(anchor: AssistantTimelineMediaAnchor, scroller: HTMLElement, windowKey: string): number | null {
    if (anchor.windowKey !== windowKey || anchor.scroller !== scroller || !scroller.isConnected
        || !anchor.row.isConnected || !anchor.text.isConnected || !scroller.contains(anchor.row)
        || !anchor.row.contains(anchor.text) || anchor.row.dataset.assistantTimelineRowId !== anchor.rowId
        || anchor.text.data !== anchor.textValue
        || anchor.textOffset < 0 || anchor.textOffset >= anchor.text.data.length) return null
    // A live Range can collapse onto an ancestor when LegendList reorders its
    // containers, even though this exact text node remains connected. Rebuild
    // from the saved character identity, never the live Range's mutated endpoints.
    const range = anchor.text.ownerDocument.createRange()
    range.setStart(anchor.text, anchor.textOffset)
    range.setEnd(anchor.text, anchor.textOffset + 1)
    anchor.range = range
    const rect = range.getBoundingClientRect()
    if (!rect.height) return null
    const offset = rect.top - anchor.row.getBoundingClientRect().top
    const delta = offset - anchor.offsetWithinRow
    if (!Number.isFinite(delta)) return null
    const viewport = scroller.getBoundingClientRect()
    anchor.visible = rect.bottom - delta > viewport.top && rect.top - delta < viewport.bottom
    anchor.offsetWithinRow = offset
    return delta
}
