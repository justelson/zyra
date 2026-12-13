import { memo, startTransition, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { VisualizationThreadContext } from '@/components/ui/visualization/visualization-thread-context'
import { ChevronRight } from 'lucide-react'
import { AnimatedHeight } from '@/components/ui/AnimatedHeight'
import { useSettings, type AssistantChatDisplayMode } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { formatWorkingTimer, type TimelineTurnWorkSummaryRow, type TimelineWorkInterruption } from './assistant-timeline-helpers'
import {
    requestAssistantTimelineDisclosureAnchor,
    resolveAssistantTimelineCompletionAnchor,
    type AssistantActivityRevealRequest
} from './assistant-timeline-scroll-events'

const WORK_SUMMARY_MOTION_MS = 260
const WORK_SUMMARY_UNMOUNT_DELAY_MS = WORK_SUMMARY_MOTION_MS + 40
const WORK_SUMMARY_EXPANDED_PREFERENCE_KEY = 'zyra:assistant-work-expanded:v2:'

function isWorkContentBeingRead(content: HTMLElement | null): boolean {
    if (!content) return false
    const document = content.ownerDocument
    if (content.contains(document.activeElement)) return true
    const selection = document.getSelection()
    return Boolean(selection && !selection.isCollapsed && selection.rangeCount
        && selection.getRangeAt(0).intersectsNode(content))
}

function readWorkSummaryExpandedPreference(key: string): boolean | null {
    try {
        const value = localStorage.getItem(key)
        if (value === 'true' || value === 'false') return value === 'true'
    } catch {}
    return null
}

function InterruptionHistory({ events }: { events: readonly TimelineWorkInterruption[] }) {
    const time = (at: string) => Number.isFinite(Date.parse(at))
        ? new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : null
    return (
        <ol className="mb-3 ml-1 space-y-2 border-l border-[var(--surface-divider)] pl-3 text-xs text-sparkle-text-secondary">
            {events.map((event, index) => (
                <li key={`${event.at}:${index}`}>
                    <div className="whitespace-pre-wrap break-words">{event.reason || event.label}</div>
                    <div className="text-[11px] text-sparkle-text-muted">
                        {time(event.at)} · Interruption {index + 1}{event.reason && event.label !== 'Interrupted' ? ` · ${event.label}` : null}
                        {event.resumedAt ? ` · Resumed ${time(event.resumedAt) || ''}` : null}
                    </div>
                </li>
            ))}
        </ol>
    )
}

function formatWorkSummaryStatus(
    startedAt: string,
    completedAt: string | null,
    running: boolean,
    actionCount: number,
    interruptionLabel?: string | null,
    events?: readonly TimelineWorkInterruption[]
): string {
    const count = events?.length || 0
    if (!running && interruptionLabel && count > 1) return count === 2 ? 'Interrupted twice' : `Interrupted ${count} times`
    const paused = events?.reduce((total, event) => {
        const gap = event.resumedAt ? Date.parse(event.resumedAt) - Date.parse(event.at) : 0
        return total + (gap > 0 ? gap : 0)
    }, 0) || 0
    const elapsed = formatWorkingTimer(
        paused && Number.isFinite(Date.parse(startedAt)) ? new Date(Date.parse(startedAt) + paused).toISOString() : startedAt,
        running ? new Date().toISOString() : completedAt || new Date().toISOString()
    )
    const terminalInterruption = !running ? interruptionLabel : null
    const verb = terminalInterruption || (running ? 'Working' : 'Worked')
    const duration = elapsed ? `${verb} ${terminalInterruption ? 'after' : 'for'} ${elapsed}` : verb
    if (count && !terminalInterruption) return `${duration} · ${count} ${count === 1 ? 'interruption' : 'interruptions'}`
    if (actionCount < 1) return duration
    return `${duration} · ${actionCount} ${actionCount === 1 ? 'action' : 'actions'}`
}

export function TimelineTurnInterruptionMarker({ label = 'Interrupted' }: { label?: string } = {}) {
    return (
        <div
            className="flex min-h-7 w-full max-w-4xl items-center gap-3 py-1"
            role="status"
            aria-label={label}
            data-assistant-turn-interruption="true"
        >
            <span className="shrink-0 text-[11px] font-medium text-sparkle-text-secondary">{label}</span>
            <span className="h-px min-w-6 flex-1 bg-[var(--surface-divider)]" aria-hidden="true" />
        </div>
    )
}

export const TimelineTurnWorkSummary = memo(function TimelineTurnWorkSummary({
    startedAt,
    completedAt,
    running = false,
    collapseForTerminalResponse = false,
    outcome = null,
    displayMode = 'detailed',
    actionCount = 0,
    hasWork = true,
    revealContent = false,
    activityRevealRequest = null,
    statusLabel = null,
    interruptionLabel = 'Interrupted',
    renderChildren
}: {
    startedAt: string
    completedAt: string | null
    running?: boolean
    collapseForTerminalResponse?: boolean
    outcome?: 'completed' | 'interrupted' | 'failed' | 'no-response' | null
    displayMode?: AssistantChatDisplayMode
    actionCount?: number
    hasWork?: boolean
    revealContent?: boolean
    activityRevealRequest?: AssistantActivityRevealRequest | null
    statusLabel?: string | null
    interruptionLabel?: TimelineTurnWorkSummaryRow['interruptionLabel']
    renderChildren: () => ReactNode
}) {
    const { settings } = useSettings()
    // Maintenance can outlive the work that produced the answer. Only the
    // projected response boundary controls disclosure, not the session spinner.
    const working = running && !collapseForTerminalResponse
    const activeCollapseLocked = working && !settings.assistantAllowCollapseWhileWorking
    const visibleActionCount = settings.assistantShowActionStats ? actionCount : 0
    const threadId = useContext(VisualizationThreadContext)
    const preferenceKey = useRef('')
    const preference = useRef<boolean | null>(null)
    const events = typeof interruptionLabel === 'string' ? undefined : interruptionLabel
    const label = typeof interruptionLabel === 'string' ? interruptionLabel : interruptionLabel.at(-1)?.label || 'Interrupted'
    const initialExpanded = activeCollapseLocked || (working && !events?.length) || outcome === 'failed'
    const [expanded, setExpanded] = useState(initialExpanded)
    const [contentMounted, setContentMounted] = useState(initialExpanded)
    // Restoring existing work is not a disclosure action. Its first layout
    // must include the work, otherwise opening a chat lands on its prompt.
    const [contentVisible, setContentVisible] = useState(initialExpanded)
    const panelId = useId()
    const triggerRef = useRef<HTMLButtonElement | null>(null)
    const contentRef = useRef<HTMLDivElement | null>(null)
    const statusTextRef = useRef<HTMLSpanElement | null>(null)
    const previousWorkingRef = useRef(working)
    const contentRevealFrameRef = useRef<number | null>(null)
    const contentUnmountTimerRef = useRef<number | null>(null)
    const pendingExpansionAnchorRef = useRef<HTMLElement | null>(null)
    const minimal = displayMode === 'minimal'
    // The timeline container carries the original prompt's key across retries,
    // turn reconciliation and compaction. Detached agent transcripts lack it.
    useLayoutEffect(() => {
        const id = triggerRef.current?.closest<HTMLElement>('[data-assistant-timeline-row-id]')?.dataset.assistantTimelineRowId
        // Detached transcripts can share a timestamp. Never persist without a stable row.
        if (!id) return
        const key = WORK_SUMMARY_EXPANDED_PREFERENCE_KEY + JSON.stringify([threadId, id])
        if (key === preferenceKey.current) return
        preferenceKey.current = key
        preference.current = readWorkSummaryExpandedPreference(key)
        const restored = activeCollapseLocked || (preference.current ?? initialExpanded)
        setExpanded(restored)
        setContentVisible(restored)
        setContentMounted(restored)
    }, [threadId, startedAt, hasWork, Boolean(events?.length)])
    const statusText = statusLabel || formatWorkSummaryStatus(startedAt, completedAt, running, visibleActionCount, outcome === 'interrupted' ? label : null, events)
    useEffect(() => {
        const updateStatusText = () => {
            if (statusTextRef.current) {
                if (running && !statusLabel) {
                    statusTextRef.current.textContent = formatWorkSummaryStatus(startedAt, completedAt, true, visibleActionCount, null, events)
                } else {
                    statusTextRef.current.textContent = statusText
                }
            }
        }
        updateStatusText()
        if (!running || statusLabel) return
        const intervalId = window.setInterval(updateStatusText, 1000)
        return () => window.clearInterval(intervalId)
    }, [visibleActionCount, completedAt, running, startedAt, statusLabel, statusText, events])
    const outcomeLabel = outcome === 'failed'
        ? 'Failed'
        : outcome === 'no-response'
            ? 'No response'
            : null
    const cancelPendingContentWork = () => {
        if (contentRevealFrameRef.current !== null) {
            window.cancelAnimationFrame(contentRevealFrameRef.current)
            contentRevealFrameRef.current = null
        }
        if (contentUnmountTimerRef.current !== null) {
            window.clearTimeout(contentUnmountTimerRef.current)
            contentUnmountTimerRef.current = null
        }
    }
    const setWorkExpanded = (nextExpanded: boolean, anchor: HTMLElement | null) => {
        if (!nextExpanded && activeCollapseLocked) return
        cancelPendingContentWork()
        setExpanded(nextExpanded)
        if (nextExpanded) {
            pendingExpansionAnchorRef.current = anchor
            if (contentMounted) {
                requestAssistantTimelineDisclosureAnchor(anchor, WORK_SUMMARY_MOTION_MS, true)
                setContentVisible(true)
            } else {
                setContentVisible(false)
                startTransition(() => setContentMounted(true))
            }
            return
        }
        pendingExpansionAnchorRef.current = null
        requestAssistantTimelineDisclosureAnchor(anchor, WORK_SUMMARY_MOTION_MS, false)
        setContentVisible(false)
        contentUnmountTimerRef.current = window.setTimeout(() => {
            contentUnmountTimerRef.current = null
            setContentMounted(false)
        }, WORK_SUMMARY_UNMOUNT_DELAY_MS)
    }

    useEffect(() => {
        if (activeCollapseLocked && !expanded) setWorkExpanded(true, triggerRef.current)
    }, [activeCollapseLocked, expanded])

    const previousRevealContentRef = useRef(false)
    useEffect(() => {
        if (activityRevealRequest) setWorkExpanded(true, triggerRef.current)
    }, [activityRevealRequest])
    useEffect(() => {
        const shouldReveal = revealContent && !previousRevealContentRef.current
        previousRevealContentRef.current = revealContent
        if (shouldReveal) setWorkExpanded(true, triggerRef.current)
    }, [revealContent])

    useEffect(() => {
        if (!expanded || !contentMounted || contentVisible || contentRevealFrameRef.current !== null) return
        contentRevealFrameRef.current = window.requestAnimationFrame(() => {
            contentRevealFrameRef.current = null
            requestAssistantTimelineDisclosureAnchor(
                pendingExpansionAnchorRef.current || triggerRef.current,
                WORK_SUMMARY_MOTION_MS,
                true
            )
            pendingExpansionAnchorRef.current = null
            setContentVisible(true)
        })
    }, [contentMounted, contentVisible, expanded])

    useEffect(() => {
        // Collapse once at the start of the answer. Turn settlement and later
        // deltas must not close work the reader has since reopened.
        if (previousWorkingRef.current === working) return
        previousWorkingRef.current = working
        // Stop must not move a reader mid-task. Untouched interrupted work
        // starts collapsed when reopened; explicit disclosure choices persist.
        if (!working && outcome === 'interrupted') return
        const restoreExpanded = activeCollapseLocked || (preference.current ?? initialExpanded)
        if (restoreExpanded === expanded) return
        if (restoreExpanded) {
            setWorkExpanded(true, triggerRef.current)
            return
        }
        // Completion is a data update. It cannot make an actively focused or
        // selected tool inert, remove its contents or discard its selection.
        if (isWorkContentBeingRead(contentRef.current)) return
        cancelPendingContentWork()
        pendingExpansionAnchorRef.current = null
        requestAssistantTimelineDisclosureAnchor(
            resolveAssistantTimelineCompletionAnchor(triggerRef.current),
            WORK_SUMMARY_MOTION_MS,
            false
        )
        setExpanded(false)
        setContentVisible(false)
        contentUnmountTimerRef.current = window.setTimeout(() => {
            contentUnmountTimerRef.current = null
            setContentMounted(false)
        }, WORK_SUMMARY_UNMOUNT_DELAY_MS)
    }, [working, running, outcome])

    useEffect(() => () => {
        if (contentRevealFrameRef.current !== null) {
            window.cancelAnimationFrame(contentRevealFrameRef.current)
            contentRevealFrameRef.current = null
        }
        if (contentUnmountTimerRef.current !== null) {
            window.clearTimeout(contentUnmountTimerRef.current)
            contentUnmountTimerRef.current = null
        }
    }, [])

    if (outcome === 'interrupted' && !hasWork && !events?.length) {
        return <div className="max-w-4xl py-0.5"><TimelineTurnInterruptionMarker label={statusText} /></div>
    }
    if (running && collapseForTerminalResponse && !hasWork && !events?.length) return null

    return (
        <div
            className={cn('max-w-4xl', minimal ? 'py-0' : 'py-0.5')}
            data-assistant-work-summary-shell="true"
            data-assistant-work-summary-display={displayMode}
        >
            <div className={cn(
                'transition-[background-color,backdrop-filter] duration-150',
                expanded && 'sticky top-0 z-10 bg-sparkle-bg/95 backdrop-blur-md'
            )}>
                <button
                    ref={triggerRef}
                    type="button"
                    onClick={() => {
                        preference.current = !expanded
                        if (preferenceKey.current) {
                            try { localStorage.setItem(preferenceKey.current, String(!expanded)) } catch {}
                        }
                        setWorkExpanded(!expanded, triggerRef.current)
                    }}
                    data-assistant-turn-interruption={outcome === 'interrupted' ? 'true' : undefined}
                    disabled={activeCollapseLocked}
                    aria-expanded={expanded}
                    aria-controls={panelId}
                    className={cn(
                        'group/work inline-flex min-h-7 items-center rounded-sm pr-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30',
                        minimal ? 'gap-1.5' : 'gap-1'
                    )}
                    title={activeCollapseLocked ? 'Ongoing work stays visible' : expanded ? 'Hide work' : 'Show work'}
                >
                    {working ? (
                        <span data-assistant-working-dots="true" className="inline-flex shrink-0 items-center gap-[3px]" aria-hidden="true">
                            <span className="h-1 w-1 rounded-full bg-white/25 motion-safe:animate-pulse" />
                            <span className="h-1 w-1 rounded-full bg-white/25 motion-safe:animate-pulse [animation-delay:200ms]" />
                            <span className="h-1 w-1 rounded-full bg-white/25 motion-safe:animate-pulse [animation-delay:400ms]" />
                        </span>
                    ) : null}
                    <span ref={statusTextRef} className={cn(
                        'shrink-0 text-[11px] font-medium transition-colors',
                        minimal ? 'text-sparkle-text-muted/65 group-hover/work:text-sparkle-text-secondary' : 'text-white/32 group-hover/work:text-white/48'
                    )}>
                        {statusText}
                    </span>
                    {outcomeLabel ? (
                        <span className={cn(
                            'shrink-0 text-[10px] font-medium',
                            outcome === 'failed' ? 'text-red-300/55' : 'text-white/25'
                        )}>
                            · {outcomeLabel}
                        </span>
                    ) : null}
                    {!activeCollapseLocked ? <ChevronRight
                        size={12}
                        aria-hidden="true"
                        className={cn('shrink-0 text-white/20 transition-[transform,color] duration-[260ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] group-hover/work:text-white/35 motion-reduce:transition-none', expanded && 'rotate-90')}
                    /> : null}
                </button>
                {!minimal && outcome !== 'interrupted' ? <div className="h-px w-full bg-white/[0.07]" aria-hidden="true" /> : null}
            </div>
            <div id={panelId} ref={contentRef}>
                <AnimatedHeight isOpen={contentVisible} duration={WORK_SUMMARY_MOTION_MS} crispContent>
                    {contentMounted ? (
                        <div className={minimal ? 'pt-1' : 'pt-2'}>
                            {events?.length ? <InterruptionHistory events={events} /> : null}
                            {renderChildren()}
                        </div>
                    ) : null}
                </AnimatedHeight>
            </div>
        </div>
    )
})
