import { LoaderCircle } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { formatWorkingTimer } from './assistant-timeline-helpers'
import { timelineWorkVerb } from './assistant-work-status'

function formatWorkingIndicatorStatus(startedAt: string | null | undefined, label: string): string {
    if (label === 'Letting compaction finish') return label
    const elapsed = startedAt ? formatWorkingTimer(startedAt, new Date().toISOString()) : null
    return elapsed ? `${timelineWorkVerb(label)} for ${elapsed}` : label
}

export function TimelineWorkingIndicator({ startedAt, label = 'Working...' }: { startedAt?: string | null; label?: string }) {
    const statusTextRef = useRef<HTMLSpanElement | null>(null)
    const statusText = formatWorkingIndicatorStatus(startedAt, label)
    useEffect(() => {
        const updateStatusText = () => {
            if (statusTextRef.current) {
                statusTextRef.current.textContent = formatWorkingIndicatorStatus(startedAt, label)
            }
        }
        updateStatusText()
        if (!startedAt) return
        const intervalId = window.setInterval(updateStatusText, 1000)
        return () => window.clearInterval(intervalId)
    }, [label, startedAt])
    return (
        <div className="max-w-4xl py-0.5" data-assistant-working-indicator="true">
            <div className="inline-flex min-h-7 items-center gap-1 text-[11px] text-white/32">
                <LoaderCircle size={12} data-assistant-working-spinner="true" className="motion-safe:animate-spin" aria-hidden="true" />
                <span ref={statusTextRef} className="shrink-0 font-medium">{statusText}</span>
            </div>
        </div>
    )
}
