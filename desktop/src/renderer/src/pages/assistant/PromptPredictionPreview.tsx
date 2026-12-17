import { useLayoutEffect, useRef, useState } from 'react'
import type { VisiblePrediction } from './usePromptPrediction'

// Reserve the full line wrap while revealing graphemes. The editable node and
// its selection stay untouched until the user accepts the complete suggestion.
export function PromptPredictionPreview({ prediction, placeholder, className, reduceMotion }: {
    prediction: VisiblePrediction; placeholder?: string; className?: string; reduceMotion?: boolean
}) {
    const { items, index, select } = prediction
    const text = items[index]
    const previous = useRef(placeholder || '')
    const [frame, setFrame] = useState({ end: 0, opacity: 1, old: '' })
    useLayoutEffect(() => {
        const old = previous.current
        previous.current = text
        if (reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            setFrame({ end: text.length, opacity: 0, old: '' })
            return
        }
        const ends = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), part => part.index + part.segment.length)
        const duration = Math.min(650, Math.max(180, ends.length * 11))
        const start = performance.now()
        let raf = 0
        const tick = (now: number) => {
            const elapsed = Math.max(0, now - start)
            const progress = Math.min(1, Math.max(0, (elapsed - 85) / duration))
            const opacity = Math.max(0, 1 - elapsed / 85)
            setFrame({ end: ends[Math.ceil(ends.length * progress) - 1] || 0, opacity, old: opacity ? old : '' })
            if (progress < 1) raf = requestAnimationFrame(tick)
        }
        tick(start)
        return () => cancelAnimationFrame(raf)
    }, [text, reduceMotion])

    return <div data-prompt-prediction="" className={(className || '') + ' pointer-events-none min-w-0 select-none whitespace-pre-wrap break-words [grid-area:1/1]'}
        style={{ maxHeight: 'none', overflow: 'visible' }}>
        <span aria-hidden="true" style={{ opacity: 0.55 }}>
            {frame.old && <span className="absolute left-[3px] right-2 top-0" style={{ opacity: frame.opacity }}>{frame.old}</span>}
            <span data-prediction-visible="">{text.slice(0, frame.end)}</span><span style={{ visibility: 'hidden' }}>{text.slice(frame.end)}</span>
        </span>
        <span className="ml-2 inline-flex items-center gap-1 align-middle font-sans text-[10px] leading-[14px]" style={{ opacity: frame.end ? 1 : 0 }}>
            <kbd aria-hidden="true" className="rounded border border-current px-1 opacity-60">Tab</kbd>
            {items.length > 1 && items.map((item, i) => <button key={i} type="button" tabIndex={-1}
                className="pointer-events-auto grid h-[18px] min-w-[18px] place-items-center rounded hover:bg-sparkle-card-hover"
                style={i === index ? { background: 'color-mix(in srgb, var(--accent-primary) 16%, transparent)', color: 'var(--accent-primary)' } : { opacity: 0.65 }}
                aria-pressed={i === index} aria-label={'Preview suggestion ' + (i + 1)}
                title={item + ' · Tab + ' + (i + 1) + ' to preview'}
                onMouseDown={event => event.preventDefault()} onClick={() => select(i)}>{i + 1}</button>)}
        </span>
    </div>
}
