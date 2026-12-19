import { AssistantTimelineNetworkRecovery } from './AssistantTimelineNetworkRecovery'
import { TimelineIssueList } from './AssistantTimelineIssueList'
import { Fragment, memo, useMemo } from 'react'
import type { AssistantActivity } from '@shared/assistant/contracts'
import type { AssistantChatDisplayMode, AssistantToolOutputDefaultMode } from '@/lib/settings'
import type { AssistantDiffTarget } from './assistant-diff-types'
import {
    areActivityListsEqual,
    countRunningCommandActivities,
    getActivityPaths,
    getActivityStatus,
    getCreatedFilePaths,
    isIssueActivity,
    isAssistantConnectionRecoveryActivity
} from './assistant-timeline-helpers'
import { getAssistantActionFamily, getAssistantActionTitle, isAssistantToolDiscoveryActivity } from './assistant-action-presentation'
import { groupAssistantControlActionRuns } from './assistant-control-action-runs'
import { AssistantTimelineActionBatch } from './AssistantTimelineActionBatch'
import { AssistantTimelineAgentAction } from './AssistantTimelineAgentAction'
import { AssistantTimelineControlAction } from './AssistantTimelineControlAction'
import { AssistantTimelineToolDiscovery } from './AssistantTimelineToolDiscovery'
import { AssistantTimelineReadAction } from './AssistantTimelineReadAction'
import { AssistantReadPreviewScope } from './AssistantReadPreviewScope'
import { AssistantTimelineSearchAction } from './AssistantTimelineSearchAction'
import { AssistantTimelineSkillAction } from './AssistantTimelineSkillAction'
import { AssistantTimelineWebAction } from './AssistantTimelineWebAction'
import { TimelineToolCallCard } from './AssistantTimelineToolCallCard'
import { PluginToolCallCard } from './PluginToolCallCard'
import { isPluginActivity } from '@shared/assistant/plugin-activity-presentation'
import { AssistantTimelineThreadMessage } from './AssistantTimelineThreadMessage'
import type { AssistantActivityRevealRequest } from './assistant-timeline-scroll-events'

function normalizeTimelineFilePath(value: string): string {
    return value.trim().replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
}

function isStandaloneActivity(activity: AssistantActivity): boolean {
    return activity.kind === 'thread-message'
        || activity.kind === 'thread-collaboration'
}

function buildDisplayActivityList(activities: AssistantActivity[]): AssistantActivity[] {
    const seenFilePaths = new Set<string>()

    return activities.flatMap((activity) => {
        if (activity.kind !== 'file-change') return [activity]

        const filePaths = getActivityPaths(activity)
        if (filePaths.length === 0) return [activity]
        const supplementalTurnDiff = activity.payload?.category === 'turn-diff'
            || activity.payload?.source === 'turn-final'
        if (!supplementalTurnDiff) {
            for (const filePath of filePaths) {
                const comparablePath = normalizeTimelineFilePath(filePath)
                if (comparablePath) seenFilePaths.add(comparablePath)
            }
            return [activity]
        }

        const nextPaths: string[] = []
        const seenInActivity = new Set<string>()
        for (const filePath of filePaths) {
            const comparablePath = normalizeTimelineFilePath(filePath)
            if (!comparablePath || seenInActivity.has(comparablePath)) continue
            seenInActivity.add(comparablePath)
            if (!seenFilePaths.has(comparablePath)) nextPaths.push(filePath)
        }

        for (const filePath of filePaths) {
            const comparablePath = normalizeTimelineFilePath(filePath)
            if (comparablePath) seenFilePaths.add(comparablePath)
        }

        if (nextPaths.length === 0) return []
        if (nextPaths.length === filePaths.length) return [activity]

        const nextPathKeys = new Set(nextPaths.map(normalizeTimelineFilePath))
        const nextCreatedPaths = getCreatedFilePaths(activity).filter((filePath) => (
            nextPathKeys.has(normalizeTimelineFilePath(filePath))
        ))

        return [{
            ...activity,
            detail: nextPaths.join('\n'),
            payload: {
                ...(activity.payload || {}),
                paths: nextPaths,
                createdPaths: nextCreatedPaths,
                fileCount: nextPaths.length,
                patch: undefined
            }
        }]
    })
}

export const TimelineToolCallList = memo(({
    activities,
    displayMode = 'detailed',
    runningCommandCount,
    projectRootPath,
    toolOutputDefaultMode = 'expanded',
    onOpenFilePath,
    onOpenUrl,
    onViewDiff,
    onRevealActivity,
    revealActivityRequest = null
}: {
    activities: AssistantActivity[]
    displayMode?: AssistantChatDisplayMode
    runningCommandCount?: number
    projectRootPath?: string | null
    toolOutputDefaultMode?: AssistantToolOutputDefaultMode
    onOpenFilePath?: (filePath: string) => Promise<void> | void
    onOpenUrl?: (url: string) => Promise<boolean | void> | boolean | void
    onViewDiff?: (target: AssistantDiffTarget) => void
    onRevealActivity?: (activityId: string) => void
    revealActivityRequest?: AssistantActivityRevealRequest | null
}) => {
    const displayActivities = useMemo(() => buildDisplayActivityList(activities), [activities])
    const localRunningCommandCount = useMemo(() => countRunningCommandActivities(displayActivities), [displayActivities])
    const activeRunningCommandCount = runningCommandCount ?? localRunningCommandCount

    const renderActivity = (activity: AssistantActivity) => {
        if (isAssistantToolDiscoveryActivity(activity)) return <AssistantTimelineToolDiscovery key={activity.id} activity={activity} />
        if (isPluginActivity(activity)) return <PluginToolCallCard key={activity.id} activity={activity} onOpenUrl={onOpenUrl}/>
        if (activity.kind === 'thread-message' || activity.kind === 'thread-collaboration') return <AssistantTimelineThreadMessage key={activity.id} activity={activity} displayMode={displayMode} />
        if (isAssistantConnectionRecoveryActivity(activity)) return <AssistantTimelineNetworkRecovery key={activity.id} activity={activity} />
        if (isIssueActivity(activity)) return <TimelineIssueList key={activity.id} activities={[activity]} />
        const family = getAssistantActionFamily(activity)
        const common = { activity, projectRootPath }
        return (
            <div key={activity.id}>
                {family === 'web-search' || family === 'web-fetch' ? (
                    <AssistantTimelineWebAction {...common} onOpenUrl={onOpenUrl} />
                ) : family === 'skill' ? (
                    <AssistantTimelineSkillAction {...common} />
                ) : family === 'read' ? (
                    <AssistantTimelineReadAction {...common} />
                ) : family === 'agent' || family === 'workflow' ? (
                    <AssistantTimelineAgentAction {...common} />
                ) : family === 'browser' || family === 'computer' ? (
                    <AssistantTimelineControlAction {...common} onOpenUrl={onOpenUrl} />
                ) : family === 'search' ? (
                    <AssistantTimelineSearchAction {...common} />
                ) : (
                    <TimelineToolCallCard
                        activity={activity}
                        displayMode={displayMode}
                        runningCommandCount={activeRunningCommandCount}
                        projectRootPath={projectRootPath}
                        toolOutputDefaultMode={toolOutputDefaultMode}
                        actionTitle={getAssistantActionTitle(activity, projectRootPath)}
                        onOpenFilePath={onOpenFilePath}
                        onOpenUrl={onOpenUrl}
                        onViewDiff={onViewDiff}
                        onRevealActivity={onRevealActivity}
                    />
                )}
            </div>
        )
    }
    // Discovery belongs to the surrounding work. Only messages split action runs.
    const activityGroups: AssistantActivity[][] = []
    for (const activity of displayActivities) {
        const previous = activityGroups.at(-1)
        if (previous && !isStandaloneActivity(activity) && !isStandaloneActivity(previous[0]!)) previous.push(activity)
        else activityGroups.push([activity])
    }
    const renderActionGroup = (group: AssistantActivity[]) => {
        if (isStandaloneActivity(group[0]!)) return <Fragment key={group[0]!.id}>{renderActivity(group[0]!)}</Fragment>
        // Mount the disclosure before any routine tool can mount its own live output.
        // A lone failure or recovery notice still needs its dedicated status surface.
        const first = group[0]!
        const standaloneStatus = group.length === 1 && (
            isIssueActivity(first) || isAssistantConnectionRecoveryActivity(first) || getActivityStatus(first) === 'failed'
        )
        const actionRuns = groupAssistantControlActionRuns(group)
        const renderActionRows = () => actionRuns.map((run) => ['browser', 'computer'].includes(getAssistantActionFamily(run[0]!)) ? (
            <AssistantTimelineActionBatch key={run[0]!.id} grouped={actionRuns.length > 1 && run.length > 1} activities={run} projectRootPath={projectRootPath} controlRun revealActivityRequest={revealActivityRequest}>
                {() => run.map(renderActivity)}
            </AssistantTimelineActionBatch>
        ) : renderActivity(run[0]!))
        return (
            <AssistantTimelineActionBatch key={first.id} grouped={!standaloneStatus} activities={group} projectRootPath={projectRootPath} revealActivityRequest={revealActivityRequest}>
                {renderActionRows}
            </AssistantTimelineActionBatch>
        )
    }

    return (
        <AssistantReadPreviewScope>
        <div className="max-w-4xl space-y-0.5 py-0.5" data-assistant-tool-call-list={displayMode}>
            {activityGroups.map(renderActionGroup)}
        </div>
        </AssistantReadPreviewScope>
    )
}, (prev, next) => {
    return prev.projectRootPath === next.projectRootPath
        && prev.displayMode === next.displayMode
        && prev.runningCommandCount === next.runningCommandCount
        && prev.toolOutputDefaultMode === next.toolOutputDefaultMode
        && prev.onOpenFilePath === next.onOpenFilePath
        && prev.onOpenUrl === next.onOpenUrl
        && prev.onViewDiff === next.onViewDiff
        && prev.onRevealActivity === next.onRevealActivity
        && prev.revealActivityRequest === next.revealActivityRequest
        && areActivityListsEqual(prev.activities, next.activities)
})
