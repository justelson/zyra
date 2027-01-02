import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, ListTree, Loader2, Monitor, MousePointer2, Wifi } from 'lucide-react'
import type { AssistantActivity } from '@shared/assistant/contracts'
import { readAssistantActionBatchIntent } from '@shared/assistant/action-batch-intent'
import { isAssistantBackgroundProcessActivity } from '@shared/assistant/activity-settlement'
import { AnimatedHeight } from '@/components/ui/AnimatedHeight'
import { cn } from '@/lib/utils'
import { getAssistantActionFamily, getAssistantActionTitle } from './assistant-action-presentation'
import { useSettings } from '@/lib/settings'
import { formatAssistantActionTime } from './AssistantTimelineActionShell'
import { getActivityDiffStats, getActivityElapsed, getActivityStatus, isAssistantConnectionRecoveryActivity } from './assistant-timeline-helpers'
import { InlineDiffStats } from './AssistantInlineDiffStats'
import { AssistantActionBatchScroll } from './AssistantActionBatchScroll'
import { ASSISTANT_ACTION_ICON_CLASS, ASSISTANT_ACTION_ROW_CLASS, ASSISTANT_ACTION_SUMMARY_CLASS } from './assistant-action-row-layout'
import { requestAssistantTimelineDisclosureAnchor, type AssistantActivityRevealRequest } from './assistant-timeline-scroll-events'

const ACTION_BATCH_MOTION_MS = 220

function ActionBatchContent({ children }: { children: ReactNode | (() => ReactNode) }) {
    return <>{typeof children === 'function' ? children() : children}</>
}

function ActionBatchMeta({ activity, count, running }: { activity: AssistantActivity; count: number; running: boolean }) {
    const [, tick] = useState(0)
    useEffect(() => {
        if (!running) return
        const timer = window.setInterval(() => tick(value => value + 1), 1000)
        return () => window.clearInterval(timer)
    }, [running])
    const elapsed = getActivityElapsed(activity, running ? new Date().toISOString() : null)
    const meta = [
        `${count} ${count === 1 ? 'action' : 'actions'}`,
        formatAssistantActionTime(activity.createdAt),
        elapsed
    ].filter(Boolean).join(' · ')
    return <span className="shrink-0 font-mono text-[9px] tabular-nums text-sparkle-text-muted/70">{meta}</span>
}

export function AssistantTimelineActionBatch(props: {
    activities: AssistantActivity[]
    projectRootPath?: string | null
    controlRun?: boolean
    grouped?: boolean
    revealActivityRequest?: AssistantActivityRevealRequest | null
    children: ReactNode | (() => ReactNode)
}) {
    const { settings } = useSettings()
    const grouped = props.grouped !== false
    const revealActivityId = props.revealActivityRequest?.activityId
    const containsRevealTarget = Boolean(revealActivityId && props.activities.some(activity => activity.id === revealActivityId))
    const [expanded, setExpanded] = useState(containsRevealTarget)
    // Single actions use this same shell before a group exists. Reader
    // interaction keeps their contents visible when more actions arrive.
    const preserveReading = () => { if (!grouped) setExpanded(true) }
    useEffect(() => {
        if (containsRevealTarget) setExpanded(true)
    }, [props.revealActivityRequest, containsRevealTarget])
    const triggerRef = useRef<HTMLButtonElement | null>(null)
    const isRunning = (activity: AssistantActivity) => getActivityStatus(activity) === 'running'
        && !isAssistantBackgroundProcessActivity(activity)
        && (!isAssistantConnectionRecoveryActivity(activity) || activity === props.activities.at(-1))
    const currentActivity = [...props.activities].reverse().find(isRunning)
        || [...props.activities].reverse().find(activity => !isAssistantConnectionRecoveryActivity(activity))
        || props.activities.at(-1)!
    const running = props.activities.some(isRunning)
    const failed = props.activities.some((activity) => getActivityStatus(activity) === 'failed')
    const connecting = running && isAssistantConnectionRecoveryActivity(currentActivity)
    const currentActionTitle = connecting
        ? String(currentActivity.payload?.status).toLowerCase() === 'connecting' ? 'Connecting' : 'Reconnecting'
        : getAssistantActionTitle(currentActivity, props.projectRootPath)
    const settledIntent = [...props.activities].reverse()
        .map(readAssistantActionBatchIntent)
        .find((value): value is string => Boolean(value)) || null
    const browserRun = props.controlRun && getAssistantActionFamily(currentActivity) === 'browser'
    const title = running ? currentActionTitle : settledIntent || (props.controlRun ? browserRun ? 'Using the browser' : 'Using the computer' : currentActionTitle)
    const diffTotals = useMemo(() => props.activities.reduce((totals, activity) => {
        if (activity.payload?.approvalPending === true || getActivityStatus(activity) !== 'success') return totals
        const stats = getActivityDiffStats(activity)
        if (stats) {
            totals.additions += stats.additions
            totals.deletions += stats.deletions
        }
        return totals
    }, { additions: 0, deletions: 0 }), [props.activities])

    return (
        <div
            className={grouped ? 'max-w-4xl py-0.5' : undefined}
            data-assistant-action-batch={grouped ? 'true' : undefined}
            data-assistant-control-run={grouped && props.controlRun ? 'true' : undefined}
            onPointerDownCapture={preserveReading}
            onClickCapture={preserveReading}
            onFocusCapture={preserveReading}
            onWheelCapture={preserveReading}
            data-action-batch-intent={grouped ? settledIntent || undefined : undefined}
            data-current-action-intent={grouped ? currentActionTitle : undefined}
            data-settled-action-intent={grouped && !running && settledIntent ? settledIntent : undefined}
        >
            {grouped ? <button
                key="trigger"
                ref={triggerRef}
                type="button"
                aria-expanded={expanded}
                data-assistant-action-batch-trigger="true"
                onClick={() => {
                    const nextExpanded = !expanded
                    requestAssistantTimelineDisclosureAnchor(triggerRef.current, ACTION_BATCH_MOTION_MS, nextExpanded)
                    setExpanded(nextExpanded)
                }}
                data-assistant-action-row="true"
                className={cn(ASSISTANT_ACTION_ROW_CLASS, 'group/action-batch transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[color-mix(in_srgb,var(--color-text)_25%,transparent)]')}
                title={expanded ? 'Hide actions' : 'Show actions'}
            >
                <span data-assistant-action-summary="true" className={ASSISTANT_ACTION_SUMMARY_CLASS}>
                <span data-assistant-action-icon="true" className={cn(
                    ASSISTANT_ACTION_ICON_CLASS,
                    connecting ? 'text-[var(--status-success)]' : running ? 'text-[color-mix(in_srgb,var(--status-warning)_72%,var(--color-text))]' : failed ? 'text-[color-mix(in_srgb,var(--status-danger)_72%,var(--color-text))]' : 'text-sparkle-text-muted'
                )}>
                    {connecting ? <Wifi size={13} className="motion-safe:animate-pulse" /> : running ? <Loader2 size={13} className="motion-safe:animate-spin" /> : browserRun ? <MousePointer2 size={13} /> : props.controlRun ? <Monitor size={13} /> : <ListTree size={13} />}
                </span>
                <span data-assistant-action-title="true" className={cn(
                    'min-w-0 flex-1 truncate text-[12px] font-medium leading-5 text-sparkle-text-secondary group-hover/action-batch:text-sparkle-text',
                    running && 'assistant-title-shimmer'
                )}>
                    {title}
                </span>
                {diffTotals.additions > 0 || diffTotals.deletions > 0 ? <InlineDiffStats {...diffTotals} animated={!settings.accessibilityReduceMotion} className="shrink-0" /> : null}
                {settings.assistantShowActionStats ? <ActionBatchMeta activity={currentActivity} count={props.activities.length} running={running} /> : null}
                {failed ? <span className="size-1.5 shrink-0 rounded-full bg-[var(--status-danger)] opacity-70" aria-label="Failed action in batch" /> : null}
                <ChevronRight
                    size={11}
                    className={cn('shrink-0 text-sparkle-text-muted transition-transform duration-200', expanded && 'rotate-90')}
                    aria-hidden="true"
                />
                </span>
            </button> : null}
            <AnimatedHeight key="body" isOpen={!grouped || expanded} duration={ACTION_BATCH_MOTION_MS} crispContent unmountOnExit>
                <AssistantActionBatchScroll expanded={!grouped || expanded} grouped={grouped}>
                    <ActionBatchContent>{props.children}</ActionBatchContent>
                </AssistantActionBatchScroll>
            </AnimatedHeight>
        </div>
    )
}
