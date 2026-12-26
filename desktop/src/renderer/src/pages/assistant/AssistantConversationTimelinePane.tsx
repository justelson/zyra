import type { ReadAssistantHistoryViewport } from '@/lib/assistant/assistant-history-state'
import { memo, Suspense, useLayoutEffect, useRef, type RefObject } from 'react'
import type { AssistantActivity, AssistantMessage, AssistantPendingUserInput, AssistantProposedPlan, AssistantSessionTurnUsageEntry } from '@shared/assistant/contracts'
import type { AssistantChatDisplayMode, AssistantTextStreamingMode, AssistantToolOutputDefaultMode } from '@/lib/settings'
import { LoadingSpinner } from '@/components/ui/LoadingState'
import type { AssistantDiffTarget } from './assistant-diff-types'
import type { AssistantElementBounds } from './assistant-composer-types'
import { resolveAssistantScrollButtonBottom } from './assistant-pane-layout'
import { AssistantReadPreviewScope } from './AssistantReadPreviewScope'
import { useSettings } from '@/lib/settings'
import { useChatWallpaper } from '@/lib/use-chat-wallpaper'
import { useAssistantTimelineModule } from './assistant-timeline-loader'
import { AssistantTimelineLatestButton } from './AssistantTimelineLatestButton'

function TimelineLoading() {
    return <LoadingSpinner message="Loading conversation..." className="h-full py-0" minHeightClassName="min-h-0" />
}

export const AssistantConversationTimelinePane = memo(function AssistantConversationTimelinePane(props: {
    loading: boolean
    threadId?: string | null
    timelineScrollRef: RefObject<HTMLDivElement | null>
    timelineContentRef: RefObject<HTMLDivElement | null>
    messages: AssistantMessage[]
    activities: AssistantActivity[]
    proposedPlans?: AssistantProposedPlan[]
    userInputs: AssistantPendingUserInput[]
    sessionMode: 'work' | 'playground'
    latestProjectLabel: string
    projectTitle: string | null
    assistantMessageFilePath?: string | null
    windowKey: string
    isWorking: boolean
    waitingForCompaction?: boolean
    activeStatusLabel: string
    isConnecting: boolean
    behindVoice?: boolean
    suppressEmptyProjectBadge?: boolean
    activeWorkStartedAt: string | null
    latestAssistantMessageId: string | null
    latestTurnStartedAt: string | null
    turnUsageById?: ReadonlyMap<string, AssistantSessionTurnUsageEntry>
    deletingMessageId: string | null
    focusMessageId?: string | null
    followLatestRequestKey?: string | null
    loadingChats: boolean
    selectionHydrating: boolean
    coldStart?: boolean
    assistantTextStreamingMode: AssistantTextStreamingMode
    assistantToolOutputDefaultMode: AssistantToolOutputDefaultMode
    assistantChatDisplayMode: AssistantChatDisplayMode
    bottomComposerOverlayActive?: boolean
    contentInsetEndAdjustment?: number
    scrollButtonBottomOverride?: number
    hasOlder?: boolean
    hasNewer?: boolean
    loadingOlder?: boolean
    loadingNewer?: boolean
    loadOlderError?: string | null
    loadNewerError?: string | null
    onLoadOlder?: (turnLimit?: number, readViewport?: ReadAssistantHistoryViewport) => Promise<boolean> | boolean | void
    onLoadNewer?: (turnLimit?: number, readViewport?: ReadAssistantHistoryViewport) => Promise<boolean> | boolean | void
    showScrollToBottom: boolean
    scrollToBottomLabel?: string
    scrollToBottomPending?: boolean
    elevateScrollToBottom?: boolean
    onScrollButtonBoundsChange?: (bounds: AssistantElementBounds | null) => void
    onScrollTimeline: (element: HTMLDivElement) => void
    onScrollToBottom: () => void
    onRequestDeleteUserMessage: (message: AssistantMessage) => void
    onImplementProposedPlan?: (plan: AssistantProposedPlan) => Promise<void> | void
    onShowPlanPanel?: () => void
    onOpenAssistantLink?: (href: string) => Promise<boolean | void> | boolean | void
    onLinkNotice?: (message: string, tone: 'info' | 'error') => void
    onOpenEditedFile?: (filePath: string) => Promise<void> | void
    onViewDiff?: (target: AssistantDiffTarget) => void
}) {
    const AssistantTimeline = useAssistantTimelineModule()?.AssistantTimeline
    const wallpaper = useChatWallpaper(useSettings().settings.appearanceChatWallpaper)
    const projectRootPath = props.projectTitle
    const floatingPlanOverlayRef = useRef<HTMLDivElement | null>(null)
    const scrollButtonRef = useRef<HTMLButtonElement | null>(null)

    useLayoutEffect(() => {
        const element = scrollButtonRef.current
        if (!props.showScrollToBottom || !element) {
            props.onScrollButtonBoundsChange?.(null)
            return
        }

        const measure = () => {
            const rect = element.getBoundingClientRect()
            props.onScrollButtonBoundsChange?.({
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                left: rect.left,
                width: rect.width,
                height: rect.height
            })
        }

        const frameId = window.requestAnimationFrame(measure)
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null
        observer?.observe(element)
        window.addEventListener('resize', measure)

        return () => {
            window.cancelAnimationFrame(frameId)
            observer?.disconnect()
            window.removeEventListener('resize', measure)
        }
    }, [props.elevateScrollToBottom, props.onScrollButtonBoundsChange, props.showScrollToBottom])

    return (
        <div inert={props.behindVoice || undefined} style={props.behindVoice ? { visibility: 'hidden' } : undefined} className="relative isolate min-h-0 min-w-0 flex-1 overflow-clip bg-sparkle-bg" data-assistant-conversation-timeline-pane="true" data-zyra-part="chat.timeline" data-chat-wallpaper={wallpaper ? '' : undefined}>
            {wallpaper && <div aria-hidden="true" data-wallpaper-image className="pointer-events-none absolute inset-0 -z-10" style={wallpaper} />}
            {wallpaper && <style>{'[data-chat-wallpaper] [data-zyra-part="chat.assistantMessage"], [data-chat-wallpaper] [data-zyra-part="chat.userMessage"] { background-color:var(--surface-floating); border-radius:.5rem; }'}</style>}
            {props.loading ? (
                <LoadingSpinner
                    message="Loading assistant snapshot..."
                    className="h-full py-0"
                    minHeightClassName="min-h-0"
                />
            ) : (
                <>
                    <AssistantReadPreviewScope owner={props.threadId || props.windowKey}>
                    <Suspense fallback={<TimelineLoading />}>
                    {AssistantTimeline ? <AssistantTimeline
                        threadId={props.threadId}
                        messages={props.messages}
                        activities={props.activities}
                        proposedPlans={props.proposedPlans || []}
                        userInputs={props.userInputs}
                        sessionMode={props.sessionMode}
                        projectLabel={projectRootPath && !props.suppressEmptyProjectBadge ? props.latestProjectLabel : null}
                        projectTitle={projectRootPath}
                        projectRootPath={projectRootPath}
                        assistantMessageFilePath={props.assistantMessageFilePath}
                        windowKey={props.windowKey}
                        scrollContainerRef={props.timelineScrollRef}
                        overlayContainerRef={floatingPlanOverlayRef}
                        isWorking={props.isWorking}
                        waitingForCompaction={props.waitingForCompaction}
                        workingLabel={props.activeStatusLabel}
                        activeWorkStartedAt={props.activeWorkStartedAt}
                        latestAssistantMessageId={props.latestAssistantMessageId}
                        latestTurnStartedAt={props.latestTurnStartedAt}
                        turnUsageById={props.turnUsageById}
                        deletingMessageId={props.deletingMessageId}
                        focusMessageId={props.focusMessageId}
                        followLatestRequestKey={props.followLatestRequestKey}
                        loadingChats={props.loadingChats}
                        selectionHydrating={props.selectionHydrating}
                        coldStart={props.coldStart}
                        assistantTextStreamingMode={props.assistantTextStreamingMode}
                        assistantToolOutputDefaultMode={props.assistantToolOutputDefaultMode}
                        assistantChatDisplayMode={props.assistantChatDisplayMode}
                        isConnecting={props.isConnecting}
                        contentInsetEndAdjustment={props.contentInsetEndAdjustment || 0}
                        hasOlder={props.hasOlder}
                        hasNewer={props.hasNewer}
                        loadingOlder={props.loadingOlder}
                        loadingNewer={props.loadingNewer}
                        loadOlderError={props.loadOlderError}
                        loadNewerError={props.loadNewerError}
                        onLoadOlder={props.onLoadOlder}
                        onLoadNewer={props.onLoadNewer}
                        onScrollContainer={props.onScrollTimeline}
                        onRequestDeleteUserMessage={props.onRequestDeleteUserMessage}
                        onImplementProposedPlan={props.onImplementProposedPlan}
                        onShowPlanPanel={props.onShowPlanPanel}
                        onOpenInternalLink={props.onOpenAssistantLink}
                        onLinkNotice={props.onLinkNotice}
                        onOpenFilePath={props.onOpenEditedFile}
                        onViewDiff={props.onViewDiff}
                    /> : <TimelineLoading />}
                    </Suspense>
                    </AssistantReadPreviewScope>
                    <div ref={floatingPlanOverlayRef} className="pointer-events-none absolute inset-0 z-20 overflow-clip" />
                    <div
                        className="pointer-events-none absolute inset-x-0 z-30 flex justify-center px-4 transition-[bottom,opacity,transform] duration-200"
                        style={{
                            bottom: `${props.scrollButtonBottomOverride ?? resolveAssistantScrollButtonBottom(
                                props.contentInsetEndAdjustment || 0,
                                props.elevateScrollToBottom === true
                            )}px`
                        }}
                    >
                        <AssistantTimelineLatestButton buttonRef={scrollButtonRef} visible={props.showScrollToBottom} label={props.scrollToBottomLabel || 'Scroll to bottom'} pending={props.scrollToBottomPending} onClick={props.onScrollToBottom} />
                    </div>
                </>
            )}
        </div>
    )
})
