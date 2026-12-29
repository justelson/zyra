import { LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'

function elapsedTime(seconds: number) {
    const pair = (value: number) => String(value).padStart(2, '0')
    const minutes = Math.floor(seconds / 60)
    if (minutes === 0) return `${seconds}s`
    const prefix = minutes < 60 ? minutes : `${Math.floor(minutes / 60)}h ${pair(minutes % 60)}`
    return `${prefix}m ${pair(seconds % 60)}s`
}

export function AssistantWorkStatus({ label, startedAt }: { label: string; startedAt?: string | null }) {
    const start = Date.parse(startedAt || '')
    const [, tick] = useState(0)
    useEffect(() => {
        if (!Number.isFinite(start)) return
        const timer = window.setInterval(() => tick(value => value + 1), 1000)
        return () => window.clearInterval(timer)
    }, [start])
    const elapsed = Number.isFinite(start) ? elapsedTime(Math.max(0, Math.floor((Date.now() - start) / 1000))) : null
    return <div className="pointer-events-none mx-auto mb-2 flex w-full max-w-[760px] justify-center" data-assistant-work-status
        style={{ paddingBottom: 'max(var(--work-inactivity, 0px), calc(var(--assistant-attention-shelf-offset, 0px) + var(--work-attention, 0px)))' }}>
        <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--surface-divider)] bg-[var(--surface-floating)] px-3 py-1.5 text-[12px] leading-4 shadow-sm">
            <LoaderCircle className="shrink-0 text-[var(--accent-primary)] motion-safe:animate-spin" size={14} aria-hidden="true" />
            <span role="status" className="truncate font-medium text-sparkle-text">{label.replace(/(?:\.\.\.|…)$/, '')}</span>
            {elapsed && <span className="shrink-0 tabular-nums text-sparkle-text-muted">{elapsed}</span>}
        </div>
    </div>
}
