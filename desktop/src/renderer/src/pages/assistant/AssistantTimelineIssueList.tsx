import { memo, useCallback, useMemo, useState } from 'react'
import type { AssistantActivity } from '@shared/assistant/contracts'
import { AlertCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { inlineAssistantError } from './assistant-inline-error'
import { areActivityListsEqual } from './assistant-timeline-helpers'
import {
    DismissedIssueRow,
    getIssueActivityDismissKey,
    groupIssueActivities,
    IssueLogDetailsModal,
    IssueLogRow,
    readPersistedIssueDismissState,
    type IssueDismissScope,
    type LogDetailsTab,
    writePersistedIssueDismissState
} from './AssistantPageHelpers'

export const TimelineIssueList = memo(({
    activities
}: {
    activities: AssistantActivity[]
}) => {
    const groupedActivities = useMemo(() => groupIssueActivities(activities), [activities])
    const [selectedLogActivity, setSelectedLogActivity] = useState<AssistantActivity | null>(null)
    const [selectedLogActivities, setSelectedLogActivities] = useState<AssistantActivity[] | null>(null)
    const [logDetailsTab, setLogDetailsTab] = useState<LogDetailsTab>('rendered')
    const [dismissedIssueKeys, setDismissedIssueKeys] = useState<string[]>(() => readPersistedIssueDismissState().keys)
    const [dismissedTones, setDismissedTones] = useState<Array<AssistantActivity['tone']>>(() => readPersistedIssueDismissState().tones)

    const handleShowLogDetails = useCallback((activity: AssistantActivity, detailActivities?: AssistantActivity[]) => {
        setSelectedLogActivity(activity)
        setSelectedLogActivities(detailActivities && detailActivities.length > 0 ? detailActivities : null)
        setLogDetailsTab('rendered')
    }, [])

    const handleDismissIssue = useCallback((activity: AssistantActivity, scope: IssueDismissScope) => {
        if (scope === 'tone') {
            setDismissedTones((current) => {
                const next = current.includes(activity.tone) ? current : [...current, activity.tone]
                writePersistedIssueDismissState({ keys: dismissedIssueKeys, tones: next })
                return next
            })
            return
        }
        const dismissKey = getIssueActivityDismissKey(activity)
        setDismissedIssueKeys((current) => {
            const next = current.includes(dismissKey) ? current : [...current, dismissKey]
            writePersistedIssueDismissState({ keys: next, tones: dismissedTones })
            return next
        })
    }, [dismissedIssueKeys, dismissedTones])

    const renderedGroups = useMemo(() => groupedActivities.map((group) => {
        const dismissKey = getIssueActivityDismissKey(group.activity)
        const dismissed = dismissedTones.includes(group.activity.tone) || dismissedIssueKeys.includes(dismissKey)
        return { ...group, dismissed, error: inlineAssistantError(group.activity) }
    }), [dismissedIssueKeys, dismissedTones, groupedActivities])

    return (
        <>
            <div className="w-full max-w-4xl py-0.5">
                <div className="w-full">
                        {renderedGroups.map((group) => (
                            group.error ? (
                                <div key={group.activity.id} data-assistant-inline-issue="error" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5 text-[13px] leading-5 text-sparkle-text">
                                    <div role="status" className="flex min-w-0 flex-[1_1_220px] items-start gap-2">
                                        <span className="grid h-5 w-4 shrink-0 place-items-center text-[var(--status-danger)]">
                                            <AlertCircle aria-hidden size={16} strokeWidth={1.75} />
                                        </span>
                                        <span className="select-text [overflow-wrap:anywhere]">{group.error.message}</span>
                                    </div>
                                    <div className="ml-auto flex shrink-0 items-center gap-2 text-xs">
                                        {group.error.action && <Link to={group.error.action.to} className="rounded-md border border-[var(--surface-divider)] px-2.5 py-1 font-medium hover:bg-[var(--surface-hover)]">{group.error.action.label}</Link>}
                                        {!group.error.action && <button type="button" className="rounded px-1 py-1 text-sparkle-text-secondary hover:text-sparkle-text" onClick={() => handleShowLogDetails(group.activity, group.activities)}>Details</button>}
                                    </div>
                                </div>
                            ) : group.dismissed ? (
                                <DismissedIssueRow
                                    key={group.activity.id}
                                    activity={group.activity}
                                    activities={group.activities}
                                    count={group.count}
                                    onOpen={handleShowLogDetails}
                                />
                            ) : (
                            <IssueLogRow
                                key={group.activity.id}
                                activity={group.activity}
                                activities={group.activities}
                                count={group.count}
                                onDismiss={handleDismissIssue}
                                onShowMore={handleShowLogDetails}
                                compact
                            />
                            )
                        ))}
                </div>
            </div>
            <IssueLogDetailsModal
                activity={selectedLogActivity}
                activities={selectedLogActivities}
                tab={logDetailsTab}
                onChangeTab={setLogDetailsTab}
                onClose={() => {
                    setSelectedLogActivity(null)
                    setSelectedLogActivities(null)
                }}
            />
        </>
    )
}, (prev, next) => areActivityListsEqual(prev.activities, next.activities))
