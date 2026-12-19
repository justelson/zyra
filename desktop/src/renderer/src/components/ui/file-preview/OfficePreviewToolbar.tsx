import {
    ChevronDown,
    ChevronUp,
    Minus,
    Plus,
    Search
} from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { OfficeToolbarSlot } from './officeToolbarSlot'
import { cn } from '@/lib/utils'
import type { OfficePreviewPosition, OfficePreviewType } from './officePreviewViewer'

const controlClass = 'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-sparkle-text-muted outline-none hover:bg-[var(--surface-hover)] hover:text-sparkle-text focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]/55 disabled:pointer-events-none disabled:opacity-30'

export function OfficePreviewToolbar({
    type,
    ready,
    position,
    scale,
    query,
    onQueryChange,
    resultCount,
    activeResult,
    searching,
    onSearch,
    onPreviousResult,
    onNextResult,
    onZoomOut,
    onZoomIn,
    onFitWidth,
    onFitPage
}: {
    type: OfficePreviewType
    ready: boolean
    position: OfficePreviewPosition | null
    scale: number
    query: string
    onQueryChange: (query: string) => void
    resultCount: number | null
    activeResult: number
    searching: boolean
    onSearch: () => void
    onPreviousResult: () => void
    onNextResult: () => void
    onZoomOut: () => void
    onZoomIn: () => void
    onFitWidth: () => void
    onFitPage: () => void
}) {
    const slot = useContext(OfficeToolbarSlot)
    const [open, setOpen] = useState<'find' | 'zoom' | null>(null)
    const input = useRef<HTMLInputElement>(null)
    const zoom = useRef<HTMLDivElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    useEffect(() => {
        if (!open || !slot) return
        if (open === 'find') input.current?.focus()
        const outside = (event: Event) => {
            const region = open === 'zoom' ? zoom.current : slot
            if (!region?.contains(event.target as Node)) setOpen(null)
        }
        const doc = slot.ownerDocument
        doc.addEventListener('pointerdown', outside)
        doc.addEventListener('focusin', outside)
        return () => {
            doc.removeEventListener('pointerdown', outside)
            doc.removeEventListener('focusin', outside)
        }
    }, [open, slot])
    if (!slot) return null
    const positionText = position && position.total > 0
        ? `${position.unit[0].toUpperCase()}${position.unit.slice(1)} ${position.index + 1} of ${position.total}`
        : type.toUpperCase()
    const resultText = resultCount === null
        ? ''
        : resultCount === 0 ? 'No results' : `${activeResult} of ${resultCount}`

    const percentage = `${Math.round(scale * 100)}%`
    const zoomOut = <button type="button" className={controlClass} disabled={!ready} onClick={onZoomOut} title="Zoom out"><Minus size={14}/></button>
    const zoomIn = <button type="button" className={controlClass} disabled={!ready} onClick={onZoomIn} title="Zoom in"><Plus size={14}/></button>
    const fit = (apply: () => void) => {
        setOpen(null)
        trigger.current?.focus()
        apply()
    }
    return createPortal(
        <div className="office-controls flex items-center gap-1" data-open={open} onKeyDown={event => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            if (open) slot.querySelector<HTMLButtonElement>(`[data-office-toggle="${open}"]`)?.focus()
            setOpen(null)
        }}>
            <span className="office-position whitespace-nowrap text-[11px] tabular-nums text-sparkle-text-secondary" title={positionText}>
                <span>{positionText}</span><span>{position ? `${position.index+1}/${position.total}` : type.toUpperCase()}</span>
            </span>
            <button type="button" data-office-toggle="find" className="viewer-icon" title="Find in document" aria-expanded={open === 'find'} onClick={() => setOpen(open === 'find' ? null : 'find')}><Search size={14}/></button>
            <form
                className="office-find flex h-7 min-w-0 items-center rounded-md border border-[var(--surface-divider)] bg-[var(--surface-chrome)] focus-within:border-[var(--accent-primary)]/45"
                onSubmit={(event) => {
                    event.preventDefault()
                    onSearch()
                }}
            >
                <Search className="ml-2 size-3 shrink-0 text-sparkle-text-muted" />
                <input
                    ref={input}
                    value={query}
                    onChange={(event) => onQueryChange(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') onQueryChange('')
                    }}
                    placeholder="Find"
                    aria-label="Find in Office document"
                    className="h-full min-w-0 flex-1 bg-transparent px-1.5 text-[11px] text-sparkle-text outline-none placeholder:text-sparkle-text-muted"
                />
                {searching ? <span className="mr-2 text-[9px] text-sparkle-text-muted">Searching…</span> : null}
                {!searching && resultText ? <span className="mr-1 whitespace-nowrap text-[9px] tabular-nums text-sparkle-text-muted">{resultText}</span> : null}
                <button type="button" className={cn(controlClass, 'size-6 rounded')} disabled={!ready || !resultCount} onClick={onPreviousResult} title="Previous match"><ChevronUp className="size-3" /></button>
                <button type="button" className={cn(controlClass, 'mr-0.5 size-6 rounded')} disabled={!ready || !resultCount} onClick={onNextResult} title="Next match"><ChevronDown className="size-3" /></button>
            </form>
            <div ref={zoom} className="office-zoom relative flex items-center tabular-nums">
                {zoomOut}
                <button type="button" ref={trigger} data-office-toggle="zoom" title="Zoom and fit" aria-label={`Zoom and fit, ${percentage}`}
                    className="inline-flex h-7 items-center gap-1 rounded-md px-1 text-[11px] text-sparkle-text-secondary hover:bg-[var(--surface-hover)] aria-expanded:bg-[var(--surface-active)]"
                    disabled={!ready} aria-expanded={open === 'zoom'} onClick={() => setOpen(open === 'zoom' ? null : 'zoom')}>
                    {percentage}<ChevronDown size={12}/>
                </button>
                {open === 'zoom' && <div className="office-fit absolute right-0 top-full mt-1.5 w-36 rounded-lg border border-[var(--surface-divider)] bg-[var(--surface-floating)] p-1 text-xs text-sparkle-text shadow-lg">
                    <div className="office-zoom-steps items-center justify-between border-b border-[var(--surface-divider)] pb-1 mb-1">{zoomOut}{percentage}{zoomIn}</div>
                    <button type="button" onClick={() => fit(onFitWidth)}>Fit width</button>
                    <button type="button" onClick={() => fit(onFitPage)}>Fit page</button>
                </div>}
                {zoomIn}
            </div>
        </div>, slot
    )
}
