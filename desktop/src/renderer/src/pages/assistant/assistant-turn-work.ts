import { settleActivityAtTurnEnd } from '@shared/assistant/activity-settlement'
import { getAssistantInterruptionLabel } from '@shared/assistant/interruption'
import { addPartialAssistantWorkBoundary, prepareAssistantWorkRowBoundaries } from './assistant-work-row-boundaries'
import { prepareAssistantPeerReplyEndings } from './assistant-peer-replies'
import { getAssistantUserTurnBoundaryIds, isVoiceConversationMessage } from './assistant-user-turn-boundaries'
import { inlineAssistantError } from './assistant-inline-error'
import type { AssistantActivity, AssistantMessage, AssistantSessionTurnUsageEntry } from '@shared/assistant/contracts'
import { normalizeAssistantMessageReferenceId } from '@shared/assistant/message-identity'
import {
    getActivityRenderGroupKind,
    getContextCompactionStatus,
    isContextCompactionActivity,
    isModelNoticeActivity,
    isAssistantConnectionRecoveryActivity,
    type TimelineDisplayRow,
    type TimelineRenderRow,
    type TimelineTurnWorkSummaryRow,
    type TimelineWorkInterruption
} from './assistant-timeline-helpers'

function getRowTurnId(row: TimelineRenderRow): string | null {
    if (row.kind === 'message') return row.message.turnId
    if (row.kind === 'plan') return row.plan.turnId
    if (row.kind === 'activity') return row.activity.turnId
    if (row.kind === 'user-input') return row.input.turnId
    if (
        row.kind === 'activity-group'
        || row.kind === 'thought-group'
        || row.kind === 'command-checkpoint-group'
        || row.kind === 'work-trace-group'
    ) return row.activities[0]?.turnId || null
    return null
}

function getActionRowActivities(row: TimelineRenderRow): AssistantActivity[] | null {
    const isAction = (activity: AssistantActivity) => {
        const kind = getActivityRenderGroupKind(activity)
        return kind === 'tool' || kind === 'subagent' || kind === 'issue' || isAssistantConnectionRecoveryActivity(activity)
    }
    if (row.kind === 'activity') return isAction(row.activity) ? [row.activity] : null
    if (row.kind === 'activity-group' && row.activities.length > 0 && row.activities.every(isAction)) {
        return row.activities
    }
    return null
}

function groupConsecutiveActionRows(rows: TimelineRenderRow[]): TimelineRenderRow[] {
    const groupedRows: TimelineRenderRow[] = []
    for (const row of rows) {
        const activities = getActionRowActivities(row)
        const previous = groupedRows[groupedRows.length - 1]
        const previousActivities = previous ? getActionRowActivities(previous) : null
        // This list is already bounded by the user turn. Local/provider IDs can
        // differ during reconciliation without starting a new action block.
        if (!activities || !previous || !previousActivities) {
            groupedRows.push(row)
            continue
        }
        groupedRows[groupedRows.length - 1] = {
            kind: 'activity-group',
            id: previous.id,
            createdAt: previousActivities[0]?.createdAt || activities[0]?.createdAt || '',
            activities: [...previousActivities, ...activities]
        }
    }
    return groupedRows
}

type ProjectedTerminalOutcome = 'interrupted' | 'failed'

function getProjectedActivityTerminalOutcome(activity: AssistantActivity): ProjectedTerminalOutcome | null {
    return activity.turnTerminalOutcome === 'failed' || activity.turnTerminalOutcome === 'interrupted'
        ? activity.turnTerminalOutcome
        : null
}

function getRowActivities(row: TimelineRenderRow): AssistantActivity[] {
    if (row.kind === 'activity') return [row.activity]
    return 'activities' in row ? row.activities : []
}

function getProjectedTerminalOutcomeFromRows(rows: TimelineRenderRow[]): ProjectedTerminalOutcome | null {
    let outcome: ProjectedTerminalOutcome | null = null
    for (const row of rows) {
        for (const activity of getRowActivities(row)) {
            outcome = getProjectedActivityTerminalOutcome(activity) || outcome
        }
    }
    return outcome
}

function withoutProjectedInterruption(row: TimelineRenderRow): TimelineRenderRow | null {
    if (row.kind === 'activity') {
        return getProjectedActivityTerminalOutcome(row.activity) === 'interrupted' ? null : row
    }
    if (!('activities' in row)) return row
    const activities = row.activities.filter((activity) => getProjectedActivityTerminalOutcome(activity) !== 'interrupted')
    if (activities.length === row.activities.length) return row
    if (activities.length === 0) return null
    return {
        ...row,
        id: activities[0]!.id,
        createdAt: activities[0]!.createdAt,
        activities
    }
}

function stripProjectedInterruptions(rows: TimelineRenderRow[]): TimelineRenderRow[] {
    return rows.map(withoutProjectedInterruption).filter((row): row is TimelineRenderRow => Boolean(row))
}

function buildProjectedTerminalOutcomeByTurn(rows: TimelineRenderRow[]): Map<string, ProjectedTerminalOutcome> {
    const outcomes = new Map<string, ProjectedTerminalOutcome>()
    for (const row of rows) {
        const turnId = getRowTurnId(row)
        if (!turnId) continue
        for (const activity of getRowActivities(row)) {
            const outcome = getProjectedActivityTerminalOutcome(activity)
            if (outcome) outcomes.set(turnId, outcome)
        }
    }
    return outcomes
}

function rowMustStayVisible(row: TimelineRenderRow): boolean {
    if (row.kind === 'activity' && row.activity.kind === 'thread-message') return true
    if (row.kind === 'working' || row.kind === 'user-input') return true
    if (row.kind === 'activity') return isModelNoticeActivity(row.activity) || Boolean(inlineAssistantError(row.activity))
    if (row.kind === 'activity-group') {
        return row.activities.some(isModelNoticeActivity)
    }
    return false
}

function getRowCompletedAt(row: TimelineRenderRow): string {
    if (row.kind === 'message') return row.message.updatedAt || row.createdAt
    if (row.kind === 'plan') return row.plan.updatedAt || row.createdAt
    if (row.kind === 'activity') {
        return typeof row.activity.payload?.completedAt === 'string'
            ? row.activity.payload.completedAt
            : row.createdAt
    }
    if ('activities' in row) {
        return row.activities.reduce((latest, activity) => (
            activity.createdAt.localeCompare(latest) > 0 ? activity.createdAt : latest
        ), row.createdAt)
    }
    return row.createdAt || ''
}

function inferLegacyUserTurnId(
    userMessage: AssistantMessage,
    boundaryRows: TimelineRenderRow[],
    turnUsageById: ReadonlyMap<string, AssistantSessionTurnUsageEntry> | undefined
): string | null {
    if (userMessage.turnId) return userMessage.turnId

    const boundaryTurnIds = new Set(boundaryRows.map(getRowTurnId).filter((value): value is string => Boolean(value)))
    const exactUsageMatches = [...(turnUsageById?.values() || [])].filter((usage) => (
        usage.requestedAt === userMessage.createdAt
    ))
    const exactBoundaryMatch = exactUsageMatches.find((usage) => boundaryTurnIds.has(usage.id))
    if (exactBoundaryMatch) return exactBoundaryMatch.id
    if (exactUsageMatches.length === 1) return exactUsageMatches[0]?.id || null

    return boundaryRows.map(getRowTurnId).find((turnId) => turnId && turnUsageById?.has(turnId)) || null
}

function buildAssistantMessageIndexes(messages: AssistantMessage[]): {
    byId: Map<string, AssistantMessage>
    resolvedAssistantIdByReference: Map<string, string>
} {
    const byId = new Map<string, AssistantMessage>()
    const resolvedAssistantIdByReference = new Map<string, string>()
    for (const message of messages) {
        byId.set(message.id, message)
        if (message.role !== 'assistant') continue
        resolvedAssistantIdByReference.set(message.id, message.id)
        const normalizedId = normalizeAssistantMessageReferenceId(message.id)
        if (normalizedId) resolvedAssistantIdByReference.set(normalizedId, message.id)
        if (message.providerItemId) {
            resolvedAssistantIdByReference.set(message.providerItemId, message.id)
            const normalizedProviderId = normalizeAssistantMessageReferenceId(message.providerItemId)
            if (normalizedProviderId) resolvedAssistantIdByReference.set(normalizedProviderId, message.id)
        }
    }
    return { byId, resolvedAssistantIdByReference }
}

function resolveIndexedAssistantMessageId(
    index: ReadonlyMap<string, string>,
    reference: string | null | undefined
): string | null {
    const raw = String(reference || '').trim()
    if (!raw) return null
    return index.get(raw) || index.get(normalizeAssistantMessageReferenceId(raw) || '') || null
}

function getFinalAssistantIdByTurn(
    messages: AssistantMessage[],
    turnUsageById: ReadonlyMap<string, AssistantSessionTurnUsageEntry> | undefined,
    latestAssistantMessageId: string | null,
    messageById: ReadonlyMap<string, AssistantMessage>,
    resolvedAssistantIdByReference: ReadonlyMap<string, string>
): Map<string, string> {
    const finalByTurn = new Map<string, string>()
    for (const message of messages) {
        if (message.role === 'assistant' && message.turnId) finalByTurn.set(message.turnId, message.id)
    }
    for (const [turnId, usage] of turnUsageById || []) {
        const resolvedMessageId = resolveIndexedAssistantMessageId(resolvedAssistantIdByReference, usage.assistantMessageId)
        if (!resolvedMessageId) continue
        const resolvedMessage = messageById.get(resolvedMessageId)
        finalByTurn.set(turnId, resolvedMessageId)
        if (resolvedMessage?.turnId) finalByTurn.set(resolvedMessage.turnId, resolvedMessageId)
    }
    const resolvedLatestMessageId = resolveIndexedAssistantMessageId(resolvedAssistantIdByReference, latestAssistantMessageId)
    if (resolvedLatestMessageId) {
        const latest = messageById.get(resolvedLatestMessageId)
        if (latest?.turnId) finalByTurn.set(latest.turnId, resolvedLatestMessageId)
    }
    return finalByTurn
}

function interruptionEvent(activity: AssistantActivity): TimelineWorkInterruption {
    const label = getAssistantInterruptionLabel(activity.payload?.interruption)
    const detail = activity.detail?.trim() || (typeof activity.payload?.reason === 'string' ? activity.payload.reason.trim() : '')
    const reason = detail && detail !== label && !/^(?:The assistant turn was interrupted|Request was aborted)\.?$/i.test(detail)
        ? detail : undefined
    return { label, reason, at: typeof activity.payload?.completedAt === 'string' ? activity.payload.completedAt : activity.createdAt }
}

// A new turn ID alone says nothing about continuity. Only join an immediately
// adjacent, explicit retry; never infer it from time, a reused ID or a tool.
function resumesInterruptedTask(message: AssistantMessage, original: string): boolean {
    const text = message.text.trim().toLowerCase().replace(/[.!]+$/, '').trim()
    if (/^(?:please )?(?:continue|resume|retry|try again|keep going|go on|continue response|continue from where you left off)$/.test(text)) return true
    const subject = /^(?:please )?(?:continue|resume|retry) (?:the )?([\w-]+)$/.exec(text)?.[1]
    return Boolean(subject && subject.length >= 3 && original.toLowerCase().split(/[^\w-]+/).includes(subject))
}

function combineInterruptedWork(display: TimelineDisplayRow[], histories: Map<string, TimelineWorkInterruption[]>): TimelineDisplayRow[] {
    const result: TimelineDisplayRow[] = []
    let pending: TimelineTurnWorkSummaryRow | null = null
    let original = ''
    for (let index = 0; index < display.length; index++) {
        const prompt = display[index]
        if (prompt.kind !== 'message' || prompt.message.role !== 'user' || isVoiceConversationMessage(prompt.message)) {
            result.push(prompt)
            pending = null
            continue
        }
        const next = display[index + 1]
        const retry: TimelineTurnWorkSummaryRow | null = pending
        result.push(prompt)
        if (!retry) original = prompt.message.text
        pending = null
        // A short response may have no preceding work rows at all.
        if (retry && next?.kind === 'message' && next.message.role === 'assistant' && !next.peerReply && next.message.phase !== 'commentary') {
            const events = histories.get(retry.id)!
            events[events.length - 1]!.resumedAt = prompt.createdAt
            result.push({ ...retry, completedAt: getRowCompletedAt(next), outcome: 'completed', interruptionLabel: events })
            continue
        }
        if (next?.kind !== 'turn-work-summary') continue
        const interrupted = next.outcome === 'interrupted'
        const current = histories.get(next.id) || []
        if (!interrupted && !retry && !current.length) continue
        if (interrupted && !current.length) current.push({ label: 'Interrupted', at: next.completedAt || next.createdAt })
        const events = retry ? histories.get(retry.id)! : current
        const summary: TimelineTurnWorkSummaryRow = { ...next, id: retry?.id || next.id, startedAt: retry?.startedAt || next.startedAt, rows: retry?.rows || [] }
        if (retry) {
            events[events.length - 1]!.resumedAt = next.startedAt
            events.push(...current)
        }
        histories.set(summary.id, events)
        // Keep steering and completed replies visible. Unfinished assistant
        // fragments remain available inside Work, not as additional answers.
        for (const row of next.rows) {
            if (row.kind === 'message' && row.message.role === 'user') result.push(row)
            else summary.rows.push(row)
        }
        summary.interruptionLabel = interrupted && events.length === 1 && !events[0]!.reason ? events[0]!.label : events
        index++
        const following = display[index + 1]
        if (interrupted && !prompt.threadMessage && !prompt.workBoundaryOnly && following?.kind === 'message' && following.message.role === 'user' && !following.threadMessage
            && !isVoiceConversationMessage(following.message) && resumesInterruptedTask(following.message, original)) {
            const attempt = display[index + 2]
            if ((attempt?.kind === 'turn-work-summary' && (attempt.running || attempt.outcome === 'interrupted' || attempt.outcome === 'completed'))
                || (attempt?.kind === 'message' && attempt.message.role === 'assistant' && !attempt.peerReply && attempt.message.phase !== 'commentary')) {
                pending = summary
                continue
            }
        }
        result.push(summary)
    }
    return result
}

// A managed process can report a new timestamp after its answer or even
// after the next prompt. Keep the actual status and group by the owning turn.
// Only move unambiguous command rows, never notices or follow-up messages.
function placeLateCommands(rows: TimelineRenderRow[], finals: ReadonlyMap<string, string>, working: boolean) {
    const answers = new Map<string, TimelineRenderRow>()
    const before = new Map<TimelineRenderRow, TimelineRenderRow[]>()
    const moved = new Set<TimelineRenderRow>()
    for (const row of rows) {
        if (row.kind === 'message') {
            const { turnId, id, role, phase } = row.message
            if (role === 'assistant' && turnId && phase !== 'commentary' && (phase === 'final_answer' || (!working && finals.get(turnId) === id)))
                answers.set(turnId, row)
            continue
        }
        const actions = getRowActivities(row)
        const turn = actions[0]?.turnId
        const answer = turn && answers.get(turn)
        if (!answer || !actions.every(a => a.kind === 'command' && a.turnId === turn && !a.turnTerminalOutcome)) continue
        const commands = before.get(answer) || []
        commands.push(row)
        before.set(answer, commands)
        moved.add(row)
    }
    if (!moved.size) return rows
    return rows.flatMap(row => moved.has(row) ? [] : [...(before.get(row) || []), row])
}

export function groupTimelineRowsIntoWorkSummaries(input: {
    rows: TimelineRenderRow[]
    messages: AssistantMessage[]
    turnUsageById?: ReadonlyMap<string, AssistantSessionTurnUsageEntry>
    latestAssistantMessageId: string | null
    latestTurnStartedAt: string | null
    isWorking: boolean
}): TimelineDisplayRow[] {
    const endings = prepareAssistantPeerReplyEndings(addPartialAssistantWorkBoundary(input.rows), input.messages, input.isWorking)
    const prepared = prepareAssistantWorkRowBoundaries(endings.rows, endings.messages)
    const latestEnding = endings.rows.at(-1)
    const {
        rows: sourceRows,
        messages,
        turnUsageById,
        latestAssistantMessageId,
        latestTurnStartedAt,
        isWorking
    } = { ...input, ...prepared, latestAssistantMessageId: latestEnding?.kind === 'message' && latestEnding.peerReply?.fallback ? latestEnding.message.id : input.latestAssistantMessageId }
    // The completed turn record is authoritative. Older desktop transport
    // errors may have left a failed marker before the server finished work.
    const filteredRows = sourceRows.filter(row => {
        if (row.kind !== 'activity' || !row.activity.turnId) return true
        return !(row.activity.turnTerminalOutcome === 'failed'
            && turnUsageById?.get(row.activity.turnId)?.state === 'completed')
    })
    const { byId: messageById, resolvedAssistantIdByReference } = buildAssistantMessageIndexes(messages)
    const resolvedLatestAssistantMessageId = resolveIndexedAssistantMessageId(resolvedAssistantIdByReference, latestAssistantMessageId)
    const finalByTurn = getFinalAssistantIdByTurn(
        messages,
        turnUsageById,
        latestAssistantMessageId,
        messageById,
        resolvedAssistantIdByReference
    )
    const rows = placeLateCommands(filteredRows, finalByTurn, isWorking)
    // A legacy latest-message pointer may still name the narration before a
    // tool-only reply. Preserve the recovered ending for every task, including
    // historical tasks followed by a new prompt.
    for (const row of rows) if (row.kind === 'message' && row.peerReply?.fallback && row.message.turnId) finalByTurn.set(row.message.turnId, row.message.id)
    const projectedTerminalOutcomeByTurn = buildProjectedTerminalOutcomeByTurn(rows)
    const userBoundaryIds = getAssistantUserTurnBoundaryIds(rows)
    const isUserBoundary = (row: TimelineRenderRow): row is Extract<TimelineRenderRow, { kind: 'message' }> => (
        row.kind === 'message' && userBoundaryIds.has(row.id)
    )
    const previousUserIndexByRow = new Int32Array(rows.length)
    const nextUserIndexByRow = new Int32Array(rows.length)
    let previousUserIndex = -1
    let responseIndex = -1
    let resumedWork = false
    let activeCompaction = false
    const histories = new Map<string, TimelineWorkInterruption[]>()
    const lastInterruptionIndex = new Map<number, number>()
    const legacyInterruption = new Map<string, AssistantActivity>()
    for (let index = 0; index < rows.length; index += 1) {
        previousUserIndexByRow[index] = previousUserIndex
        const row = rows[index]
        if (row.kind === 'message' && userBoundaryIds.has(row.id)) {
            previousUserIndex = index
            responseIndex = -1
            resumedWork = false
            activeCompaction = false
        } else if (row.kind === 'message' && row.message.role === 'user') {
            // A correction continues the original work, but supersedes any
            // earlier response even while the latest-message pointer lags.
            responseIndex = -1
            resumedWork = true
        } else if (row.kind === 'message' && row.message.role === 'assistant') {
            responseIndex = index
            // Local, provider and restored turn IDs can coexist within this
            // boundary. A stale reference must not hide a later answer.
            if (row.message.phase === 'final_answer' || (resumedWork && !row.message.phase)) {
                const prompt = rows[previousUserIndex]
                if (prompt?.kind === 'message' && prompt.message.turnId) finalByTurn.set(prompt.message.turnId, row.message.id)
                if (row.message.turnId) finalByTurn.set(row.message.turnId, row.message.id)
            }
        } else {
            for (const activity of getRowActivities(row)) {
                if (activity.turnTerminalOutcome === 'interrupted' && previousUserIndex >= 0) {
                    const id = `turn-work-summary-${rows[previousUserIndex].id}`
                    const events = histories.get(id) || []
                    events.push(interruptionEvent(activity))
                    histories.set(id, events)
                    lastInterruptionIndex.set(previousUserIndex, index)
                } else if (activity.payload?.interruption && previousUserIndex >= 0) {
                    // Older projections can supply the reason separately from the terminal marker.
                    const id = `turn-work-summary-${rows[previousUserIndex].id}`
                    if (!legacyInterruption.has(id)) legacyInterruption.set(id, activity)
                }
                if (!isContextCompactionActivity(activity)) continue
                const status = getContextCompactionStatus(activity)
                activeCompaction = status === 'running'
                if (status === 'completed') resumedWork = true
            }
        }
    }
    // Restored progress may use a provider ID different from the original
    // prompt. A per-ID latest pointer alone cannot identify a final answer.
    const progressIds = new Set<string>()
    let laterCommentary = false
    let nextUserIndex = rows.length
    for (let index = rows.length - 1; index >= 0; index -= 1) {
        nextUserIndexByRow[index] = nextUserIndex
        const row = rows[index]
        if (row.kind === 'message' && userBoundaryIds.has(row.id)) {
            nextUserIndex = index
            laterCommentary = false
        } else if (row.kind === 'message' && row.message.role === 'assistant' && !row.peerReply) {
            if (row.message.phase === 'commentary') laterCommentary = true
            if (laterCommentary && row.message.phase !== 'final_answer') progressIds.add(row.message.id)
        }
    }
    const runningTurnId = [...(turnUsageById?.entries() || [])]
        .reverse()
        .find(([, usage]) => usage.state === 'running')?.[0] || null
    const latestUserIndex = previousUserIndex
    const latestUserRow = latestUserIndex >= 0 ? rows[latestUserIndex] : undefined
    const latestUserTurnId = latestUserRow?.kind === 'message'
        ? latestUserRow.message.turnId
        : null
    let latestBoundaryTurnId: string | null = null
    for (let index = rows.length - 1; index > latestUserIndex; index -= 1) {
        const turnId = getRowTurnId(rows[index])
        if (turnId) {
            latestBoundaryTurnId = turnId
            break
        }
    }
    const activeTurnId = isWorking
        ? latestUserIndex >= 0
            ? latestUserTurnId || latestBoundaryTurnId
            : latestBoundaryTurnId || runningTurnId
        : null
    // Phase metadata can precede the first renderable delta. Never substitute
    // the previous narration row for that still-empty response.
    const tail = messages.at(-1)
    const pendingFinal = tail?.role === 'assistant' && tail.phase === 'final_answer' && !tail.text.trim()
        && (tail.turnId === activeTurnId || tail.turnId === latestBoundaryTurnId || !tail.turnId || tail.id === resolvedLatestAssistantMessageId)
    const activeFinalRowIndex = pendingFinal ? -1 : responseIndex
    const activeFinalRow = rows[activeFinalRowIndex]
    const response = activeFinalRow?.kind === 'message' ? activeFinalRow.message : null
    const completed = (activeTurnId && turnUsageById?.get(activeTurnId)?.state === 'completed')
        || (response?.turnId && turnUsageById?.get(response.turnId)?.state === 'completed')
    // A resumed stream can omit phase on progress and answers alike. Keep its
    // trailing text visible, but only a final phase or completion may fold Work.
    const followingRows = response && isWorking ? rows.slice(activeFinalRowIndex + 1) : []
    const unmarkedText = response && !response.phase && response.text.trim()
    const terminalResponseVisible = isWorking && Boolean(pendingFinal || response?.phase === 'final_answer'
        || (unmarkedText && completed))
    const showResponse = terminalResponseVisible || (unmarkedText && resumedWork && !activeCompaction
        && followingRows.every(row => row.kind === 'working'))
    const postResponseCompactionRunning = terminalResponseVisible && followingRows.some(row =>
        row.kind === 'activity' && isContextCompactionActivity(row.activity) && getContextCompactionStatus(row.activity) === 'running')
    const ranges = new Map<number, { endIndex: number; summary: TimelineTurnWorkSummaryRow; visibleRows?: TimelineRenderRow[] }>()
    let activeRange: {
        startIndex: number
        endIndex: number
        summary: TimelineTurnWorkSummaryRow
        visibleRows: TimelineRenderRow[]
    } | null = null

    if (isWorking) {
        const userIndex = latestUserIndex
        const activeUserRow = latestUserRow
        const activeUserMessage = activeUserRow?.kind === 'message'
            ? activeUserRow.message
            : null
        if (userIndex >= 0 && activeUserMessage && !isVoiceConversationMessage(activeUserMessage)) {
            const nextBoundaryIndex = nextUserIndexByRow[userIndex] ?? rows.length
            const endIndex = nextBoundaryIndex < rows.length ? nextBoundaryIndex - 1 : rows.length - 1

            // A phase arrives before the first text delta. The empty message
            // is not rendered yet, but its metadata already closes Work.
            const terminalResponseIndex = activeFinalRowIndex >= 0 ? activeFinalRowIndex : rows.length
            const activeEndIndex = showResponse
                ? Math.min(endIndex, terminalResponseIndex - 1)
                : endIndex
            const activeRows = rows.slice(userIndex + 1, activeEndIndex + 1)
            const projectedTerminalOutcome = getProjectedTerminalOutcomeFromRows(activeRows)
            // Peer messages are conversation boundaries. Keep this span chronological
            // instead of moving a received bubble after later work inside a disclosure.
            if (!projectedTerminalOutcome && !activeRows.some(row => row.kind === 'activity' && row.activity.kind === 'thread-message')) {
                const workRows = activeRows.filter((row) => (
                    row.kind !== 'working'
                    && !rowMustStayVisible(row)
                ))
                const groupedWorkRows = groupConsecutiveActionRows(workRows)
                const visibleRows = activeRows.filter((row) => (
                    row.kind !== 'working'
                    && rowMustStayVisible(row)
                ))
                const startedAt = activeTurnId
                    ? turnUsageById?.get(activeTurnId)?.startedAt || turnUsageById?.get(activeTurnId)?.requestedAt
                    : null

                activeRange = activeEndIndex >= userIndex + 1 && workRows.length > 0 ? {
                    startIndex: userIndex + 1,
                    endIndex: activeEndIndex,
                    summary: {
                        kind: 'turn-work-summary',
                        id: `turn-work-summary-${rows[userIndex]?.id || activeTurnId || 'active'}`,
                        createdAt: workRows[0]?.createdAt || rows[userIndex]?.createdAt || latestTurnStartedAt || '',
                        turnId: activeTurnId,
                        startedAt: startedAt || latestTurnStartedAt || rows[userIndex]?.createdAt || '',
                        completedAt: null,
                        running: true,
                        terminalResponseVisible,
                        outcome: null,
                        rows: groupedWorkRows,
                        liveNarrationRow: null
                    },
                    visibleRows
                } : null
            }
        }
    }

    for (let finalIndex = 0; finalIndex < rows.length; finalIndex += 1) {
        const finalRow = rows[finalIndex]
        if (finalRow.kind !== 'message' || finalRow.message.role !== 'assistant' || !finalRow.message.turnId) continue
        const turnId = finalRow.message.turnId
        if (progressIds.has(finalRow.message.id) || finalByTurn.get(turnId) !== finalRow.message.id) continue

        // The optimistic local turn id can differ from the provider turn id until
        // canonical reconciliation. The nearest user boundary still owns this response.
        const userIndex = previousUserIndexByRow[finalIndex] ?? -1
        if (userIndex < 0 || finalIndex - userIndex <= 1) continue
        const boundaryEndIndex = nextUserIndexByRow[userIndex] ?? rows.length
        const boundaryRows = rows.slice(userIndex + 1, boundaryEndIndex)
        if (boundaryRows.some((row) => row.kind === 'user-input')) continue
        const usage = turnUsageById?.get(turnId)
        const projectedTerminalOutcome = projectedTerminalOutcomeByTurn.get(turnId)
            || getProjectedTerminalOutcomeFromRows(boundaryRows)
            || null
        const isLatestFinal = finalRow.message.id === resolvedLatestAssistantMessageId
        const turnCompleted = usage?.state === 'completed'
        const safeHistoricalFallback = turnId !== activeTurnId
            && !finalRow.message.streaming
            && usage?.state !== 'error'
            && usage?.state !== 'interrupted'
            && !projectedTerminalOutcome
        if (!isLatestFinal && !turnCompleted && !safeHistoricalFallback) continue
        if (usage?.state === 'error' || usage?.state === 'interrupted' || projectedTerminalOutcome) continue
        const matchedUserRow = rows[userIndex]
        const userMessage = matchedUserRow?.kind === 'message' ? matchedUserRow.message : null
        if (userMessage && isVoiceConversationMessage(userMessage)) continue

        const workRows = rows.slice(userIndex + 1, finalIndex)
        if (workRows.length === 0 || workRows.some(rowMustStayVisible)) continue
        const groupedWorkRows = groupConsecutiveActionRows(workRows)

        const startedAt = usage?.startedAt
            || usage?.requestedAt
            || (isLatestFinal ? latestTurnStartedAt : null)
            || rows[userIndex]?.createdAt
            || workRows[0]?.createdAt
            || finalRow.createdAt
        const completedAt = finalRow.message.streaming
            ? finalRow.message.createdAt
            : usage?.completedAt || finalRow.message.updatedAt || finalRow.message.createdAt

        ranges.set(userIndex + 1, {
            endIndex: finalIndex,
            summary: {
                kind: 'turn-work-summary',
                id: `turn-work-summary-${rows[userIndex]?.id || turnId}`,
                createdAt: workRows[0]?.createdAt || finalRow.createdAt,
                turnId,
                startedAt,
                completedAt,
                running: false,
                terminalResponseVisible: false,
                outcome: 'completed',
                rows: groupedWorkRows,
                liveNarrationRow: null
            }
        })
    }

    for (let userIndex = 0; userIndex < rows.length; userIndex += 1) {
        const userRow = rows[userIndex]
        if (!isUserBoundary(userRow)) continue
        if (isVoiceConversationMessage(userRow.message)) continue
        if (ranges.has(userIndex + 1)) continue

        const endIndex = nextUserIndexByRow[userIndex] ?? rows.length

        const turnRows = rows.slice(userIndex + 1, endIndex)
        const turnId = inferLegacyUserTurnId(userRow.message, turnRows, turnUsageById)
        if (!turnId) continue
        const usage = turnUsageById?.get(turnId)
        if (turnRows.length === 0 && usage?.state !== 'interrupted') continue
        const nextBoundary = rows[endIndex]
        if (turnRows.length && nextBoundary?.kind === 'message' && nextBoundary.threadMessage) {
            const outcome = getProjectedTerminalOutcomeFromRows(turnRows)
            const workRows = (outcome === 'interrupted' ? stripProjectedInterruptions(turnRows) : turnRows).filter(row => row.kind !== 'working' && !rowMustStayVisible(row))
            if (workRows.length) ranges.set(userIndex + 1, { endIndex, summary: {
                kind: 'turn-work-summary', id: `turn-work-summary-${userRow.id}`, createdAt: workRows[0].createdAt || userRow.createdAt,
                turnId, startedAt: userRow.createdAt, completedAt: nextBoundary.createdAt, running: false,
                terminalResponseVisible: false, outcome, rows: groupConsecutiveActionRows(workRows), liveNarrationRow: null
            }, visibleRows: turnRows.filter(row => row.kind !== 'working' && rowMustStayVisible(row)) })
            continue
        }

        const handoffRows = turnRows.filter((row) => row.kind === 'user-input')
        if (handoffRows.length > 0) {
            const firstHandoffIndex = turnRows.findIndex((row) => row.kind === 'user-input')
            const handoffBoundaryIndex = firstHandoffIndex < 0 ? turnRows.length : firstHandoffIndex
            let handoffResponseIndex = -1
            for (let index = handoffBoundaryIndex - 1; index >= 0; index -= 1) {
                const row = turnRows[index]
                if (row?.kind !== 'message' || row.message.role !== 'assistant' || !row.message.text.trim()) continue
                handoffResponseIndex = index
                break
            }
            const actionFollowsResponse = handoffResponseIndex >= 0 && turnRows
                .slice(handoffResponseIndex + 1, handoffBoundaryIndex)
                .some((row) => Boolean(getActionRowActivities(row)))
            const handoffResponseRow = handoffResponseIndex >= 0 && !actionFollowsResponse
                ? turnRows[handoffResponseIndex] || null
                : null
            const workRows = turnRows.filter((row) => (
                row !== handoffResponseRow
                && row.kind !== 'working'
                && !rowMustStayVisible(row)
            ))
            if (workRows.length === 0) continue
            const lastWorkRow = workRows[workRows.length - 1]
            ranges.set(userIndex + 1, {
                endIndex,
                summary: {
                    kind: 'turn-work-summary',
                    id: `turn-work-summary-${userRow.id || turnId}`,
                    createdAt: workRows[0]?.createdAt || userRow.message.createdAt,
                    turnId,
                    startedAt: usage?.startedAt || usage?.requestedAt || userRow.message.createdAt,
                    completedAt: usage?.completedAt || (lastWorkRow ? getRowCompletedAt(lastWorkRow) : null) || handoffRows[0]!.createdAt,
                    running: false,
                    terminalResponseVisible: false,
                    outcome: 'completed',
                    rows: groupConsecutiveActionRows(workRows),
                    liveNarrationRow: null
                },
                visibleRows: turnRows.filter((row) => (
                    row === handoffResponseRow
                    || (row.kind !== 'working' && rowMustStayVisible(row))
                ))
            })
            continue
        }
        const projectedTerminalOutcome = projectedTerminalOutcomeByTurn.get(turnId)
            || getProjectedTerminalOutcomeFromRows(turnRows)
            || null
        const terminalIncomplete = usage?.state === 'interrupted' || usage?.state === 'error' || Boolean(projectedTerminalOutcome)
        if ((usage?.state === 'running' && !projectedTerminalOutcome) || (isWorking && turnId === activeTurnId && !projectedTerminalOutcome)) continue
        const stopIndex = lastInterruptionIndex.get(userIndex)
        const resumedAnswer = stopIndex !== undefined && projectedTerminalOutcome === 'interrupted' && usage?.state !== 'interrupted' && usage?.state !== 'error'
            ? rows.slice(stopIndex + 1, endIndex).reverse().find(row => row.kind === 'message' && row.message.role === 'assistant'
                && !row.message.streaming && (row.message.phase === 'final_answer' || (!row.message.phase && (usage?.state === 'completed' || !isWorking))))
            : undefined
        const finalRow = resumedAnswer || (terminalIncomplete
            ? turnRows.find(row => row.kind === 'message' && row.peerReply)
            : turnRows.findLast(row => row.kind === 'message' && row.message.role === 'assistant' && !progressIds.has(row.message.id) && row.message.id === finalByTurn.get(turnId)))
        const completedProgress = usage?.state === 'completed' && turnRows.some(row =>
            row.kind === 'message' && progressIds.has(row.message.id)
        )
        const outcome = resumedAnswer ? 'completed' : usage?.state === 'interrupted'
            ? 'interrupted'
            : projectedTerminalOutcome || (usage?.state === 'error' ? 'failed' : finalRow || completedProgress ? 'completed' : 'no-response')
        const displayTurnRows = stopIndex !== undefined || outcome === 'interrupted' ? stripProjectedInterruptions(turnRows) : turnRows
        const workRows = displayTurnRows.filter((row) => row !== finalRow && row.kind !== 'working' && !rowMustStayVisible(row))
        const groupedWorkRows = groupConsecutiveActionRows(workRows)
        const visibleRows = displayTurnRows.filter((row) => row === finalRow || (row.kind !== 'working' && rowMustStayVisible(row)))
        if (workRows.length === 0 && outcome !== 'interrupted' && !resumedAnswer) continue

        const startedAt = usage?.startedAt
            || usage?.requestedAt
            || userRow.message.createdAt
            || workRows[0]?.createdAt
            || ''
        const lastWorkRow = workRows[workRows.length - 1]
        const completedAt = usage?.completedAt
            || (resumedAnswer ? getRowCompletedAt(resumedAnswer) : histories.get(`turn-work-summary-${userRow.id}`)?.at(-1)?.at)
            || (lastWorkRow ? getRowCompletedAt(lastWorkRow) : null)
            || userRow.message.updatedAt
            || userRow.message.createdAt

        ranges.set(userIndex + 1, {
            endIndex,
            summary: {
                kind: 'turn-work-summary',
                id: `turn-work-summary-${userRow.id || turnId}`,
                createdAt: workRows[0]?.createdAt || userRow.message.createdAt,
                turnId,
                startedAt,
                completedAt,
                running: false,
                terminalResponseVisible: false,
                outcome,
                rows: groupedWorkRows,
                liveNarrationRow: null
            },
            visibleRows
        })
    }

    const displayRows: TimelineDisplayRow[] = []
    for (let index = 0; index < rows.length; index += 1) {
        if (activeRange && index === activeRange.startIndex) {
            displayRows.push(activeRange.summary, ...activeRange.visibleRows)
            index = activeRange.endIndex
            continue
        }
        const range = ranges.get(index)
        if (range) {
            displayRows.push(range.summary, ...(range.visibleRows || []))
            index = range.endIndex - 1
            continue
        }
        displayRows.push(rows[index])
        // Stopping before the first action has no rows to consume. Insert its
        // canonical timed summary after the prompt without swallowing a boundary.
        const emptyRange = ranges.get(index + 1)
        if (emptyRange?.endIndex === index + 1) {
            displayRows.push(emptyRange.summary)
            ranges.delete(index + 1)
        }
    }
    let interrupted = false
    const settled = displayRows.filter(row => !(row.kind === 'working' && showResponse && !postResponseCompactionRunning)).map((row): TimelineDisplayRow => {
        if (row.kind === 'turn-work-summary' && row.outcome === 'interrupted') {
            interrupted = true
            const legacy = legacyInterruption.get(row.id)
            if (legacy && !histories.has(row.id)) histories.set(row.id, [interruptionEvent(legacy)])
        }
        if (row.kind !== 'turn-work-summary' || row.running || !row.completedAt) return row
        const settle = (activity: AssistantActivity) => settleActivityAtTurnEnd(activity, row.completedAt!, row.outcome || 'interrupted')
        return { ...row, rows: row.rows.map(nested => nested.kind === 'activity'
            ? { ...nested, activity: settle(nested.activity) }
            : 'activities' in nested ? { ...nested, activities: nested.activities.map(settle) } : nested) }
    })
    const combined = interrupted || histories.size ? combineInterruptedWork(settled, histories) : settled
    return combined.filter(row => !(row.kind === 'message' && row.workBoundaryOnly))
}
