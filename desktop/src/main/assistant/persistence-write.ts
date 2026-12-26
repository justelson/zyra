import { encodeApprovalScope } from './approval-persistence'
import { decodeMessageBytes, messageBytesSql } from './persistence-message-fields'
import {
    logicalTimelineId, repairTimelineReferences, storedTimelineId, timelineInsertKeySql, timelineInsertKeyValues, timelineKeys, transferTimelineRows
} from './persistence-timeline-identity'
import { readChatWorkContext } from '../../shared/assistant/work-context'
import { reconcileAssistantPersistedRequestIdentity } from './persistence-request-identity'
import { readFleetSnapshot, writeFleetSnapshot } from './fleet-persistence'
import { remapAssistantFleetRoot, shouldApplyAssistantFleetSnapshot } from '../../shared/assistant/fleet-projection'
import type { Database as SqlDatabase, SqlValue } from 'sql.js/dist/sql-asm.js'
import type {
    AssistantActivity,
    AssistantDomainEvent,
    AssistantLatestTurn,
    AssistantMessage,
    AssistantPendingApproval,
    AssistantPendingUserInput,
    AssistantPlaygroundLab,
    AssistantProposedPlan,
    AssistantSession,
    AssistantSnapshot,
    AssistantThread,
    FleetSnapshot
} from '../../shared/assistant/contracts'
import { findAssistantMessageReplayDuplicateIds, hasPlainReplayIdentity, isCanonicalProjectedMessage, MAX_MESSAGE_REPLAY_WINDOW_MS } from '../../shared/assistant/message-reconciliation'
import {
    PERSISTENCE_VERSION,
    jsonStringify,
    runSqlTransaction,
    shouldPersistAssistantSession,
    sqlBool
} from './persistence-utils'
import {
    serializeAssistantActivityPayload,
    serializeAssistantActivityTerminalOutcome
} from './persistence-activity-payload'
import { upsertAssistantChatScope } from './assistant-project-persistence'
import { sanitizeOptionalPath } from './utils'
import { normalizeAssistantMessageReferenceId } from '../../shared/assistant/message-identity'

export function upsertAssistantCanonicalTimelineProjection(db: SqlDatabase, input: {
    threadId: string
    messages: AssistantMessage[]
    activities: AssistantActivity[]
    removedMessageIds?: string[]
    removedActivityIds?: string[]
}): void {
    runSqlTransaction(db, () => {
        const thread = { id: input.threadId, messages: input.messages, activities: input.activities }
        upsertAssistantMessages(db, thread)
        upsertAssistantActivities(db, thread)
        deleteAssistantThreadRowsById(db, 'assistant_messages', input.threadId, [
            ...(input.removedMessageIds || []),
            ...readAssistantMessageReplayDuplicateIds(db, thread)
        ])
        deleteAssistantThreadRowsById(db, 'assistant_activities', input.threadId, input.removedActivityIds || [])
        updateAssistantThreadMessageCount(db, input.threadId)
    })
}

export function persistAssistantEvent(db: SqlDatabase, event: AssistantDomainEvent, snapshot: AssistantSnapshot): void {
    const session = event.sessionId ? snapshot.sessions.find((entry) => entry.id === event.sessionId) || null : null
    const thread = event.threadId
        ? snapshot.sessions
            .flatMap((entry) => entry.threads.map((candidate) => ({ sessionId: entry.id, thread: candidate })))
            .find((entry) => entry.thread.id === event.threadId) || null
        : null

    runSqlTransaction(db, () => {
        persistAssistantSnapshotMeta(db, snapshot)
        switch (event.type) {
            case 'session.created':
                if (session) {
                    if (!syncAssistantSessionPersistence(db, session)) break
                    for (const createdThread of session.threads) {
                        upsertAssistantThreadSummary(db, session.id, createdThread)
                    }
                }
                break
            case 'session.updated':
            case 'session.selected':
                if (session) syncAssistantSessionPersistence(db, session)
                break
            case 'playground.updated':
                replaceAssistantPlaygroundLabs(db, snapshot.playground.labs)
                upsertAssistantMeta(db, 'playgroundRootPath', snapshot.playground.rootPath || '')
                break
            case 'session.merged': {
                if (!session || !thread) break
                const duplicateSessionId = String(event.payload['duplicateSessionId'] || '')
                const duplicateThreadId = String(event.payload['duplicateThreadId'] || '')
                if (duplicateSessionId === session.id || duplicateThreadId === thread.thread.id) break
                // The projector leaves a rejected duplicate in the snapshot.
                // Also verify the stored owner before moving rows or deleting
                // a session, including when this event is replayed out of date.
                if (!thread.thread.providerThreadId || thread.sessionId !== session.id
                    || event.payload['sessionId'] !== session.id || event.payload['threadId'] !== thread.thread.id
                    || snapshot.sessions.some(row => row.id === duplicateSessionId)) break
                const confirmed = db.exec(`SELECT 1 FROM assistant_threads
                    WHERE id = ? AND session_id = ? AND provider_thread_id = ?
                      AND NOT EXISTS (SELECT 1 FROM assistant_threads WHERE session_id = ? AND id <> ?)`,
                [duplicateThreadId, duplicateSessionId, thread.thread.providerThreadId, duplicateSessionId, duplicateThreadId])
                if (!confirmed.length) break
                let fleet: FleetSnapshot | null = null
                for (const candidate of [readFleetSnapshot(db, thread.thread.id), snapshot.fleetByThreadId[thread.thread.id], readFleetSnapshot(db, duplicateThreadId)]) {
                    if (!candidate) continue
                    const incoming = remapAssistantFleetRoot(candidate,
                        { rootSessionId: duplicateSessionId, rootThreadId: duplicateThreadId }, { rootSessionId: session.id, rootThreadId: thread.thread.id })
                    if (shouldApplyAssistantFleetSnapshot(fleet, incoming)) fleet = incoming
                }
                // Move even unloaded history before cascading away the redundant cache.
                // Never call the canonical delete/archive API for an identity repair.
                transferTimelineRows(db, 'assistant_messages', duplicateThreadId, thread.thread.id)
                transferTimelineRows(db, 'assistant_activities', duplicateThreadId, thread.thread.id)
                for (const table of ['assistant_turns', 'assistant_proposed_plans', 'assistant_pending_approvals', 'assistant_pending_user_inputs']) {
                    db.run(`UPDATE ${table} SET thread_id = ? WHERE thread_id = ?`, [thread.thread.id, duplicateThreadId])
                }
                db.run('UPDATE assistant_threads SET parent_thread_id = ? WHERE parent_thread_id = ?', [thread.thread.id, duplicateThreadId])
                for (const table of ['assistant_fleet_snapshots', 'assistant_agent_runs', 'assistant_workflow_runs', 'assistant_workflow_phases', 'assistant_workflow_calls', 'assistant_agent_relationships', 'assistant_agent_artifacts']) {
                    db.run(`DELETE FROM ${table} WHERE root_thread_id = ?`, [duplicateThreadId])
                }
                if (fleet) writeFleetSnapshot(db, thread.thread.id, fleet)
                db.run('DELETE FROM assistant_sessions WHERE id = ?', [duplicateSessionId])
                db.run('DELETE FROM assistant_meta WHERE key = ?', [`canonicalSettlement:${duplicateSessionId}`])
                syncAssistantSessionPersistence(db, session)
                upsertAssistantThreadSummary(db, session.id, thread.thread)
                if (thread.thread.latestTurn) upsertAssistantTurn(db, thread.thread.id, thread.thread.model, thread.thread.latestTurn)
                for (const approval of thread.thread.pendingApprovals) upsertAssistantPendingApproval(db, thread.thread.id, approval)
                for (const input of thread.thread.pendingUserInputs) upsertAssistantPendingUserInput(db, thread.thread.id, input)
                break
            }
            case 'session.deleted':
                db.run('DELETE FROM assistant_sessions WHERE id = ?', [event.payload['sessionId'] as SqlValue])
                db.run('DELETE FROM assistant_meta WHERE key = ?', [`canonicalSettlement:${event.payload['sessionId']}`])
                db.run('DELETE FROM assistant_meta WHERE key = ?', [`manualTitle:${event.payload['sessionId']}`])
                db.run('DELETE FROM assistant_meta WHERE key = ?', [`forkOrigin:${event.payload['sessionId']}`])
                db.run('DELETE FROM assistant_meta WHERE key = ?', [`workContext:${event.payload['sessionId']}`])
                break
            case 'thread.created':
                if (session && thread) {
                    if (!syncAssistantSessionPersistence(db, session)) break
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                }
                break
            case 'thread.updated': {
                if (session && !syncAssistantSessionPersistence(db, session)) break
                if (thread) {
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                    const patch = (event.payload['patch'] as Record<string, unknown> | undefined) || {}
                    const readRemovedIds = (key: string) => Array.isArray(event.payload[key])
                        ? event.payload[key].map((entry) => String(entry || '')).filter(Boolean)
                        : []
                    const removedTurnIds = readRemovedIds('removedTurnIds')
                    const removedMessageIds = readRemovedIds('removedMessageIds')
                    const removedActivityIds = readRemovedIds('removedActivityIds')
                    const removedProposedPlanIds = readRemovedIds('removedProposedPlanIds')
                    const removedPendingApprovalIds = readRemovedIds('removedPendingApprovalIds')
                    const removedPendingUserInputIds = readRemovedIds('removedPendingUserInputIds')
                    if (Array.isArray(patch.messages) && patch.messages.length) {
                        // Patches are partial. Write only the touched IDs, with their
                        // normalized phases from the projector. An unrelated hydrated
                        // row may be stale or may have a damaged storage key.
                        const changed = new Set((patch.messages as AssistantMessage[]).map(message => message.id))
                        upsertAssistantMessages(db, {
                            id: thread.thread.id,
                            messages: thread.thread.messages.filter(message => changed.has(message.id))
                        })
                    }
                    if (Object.prototype.hasOwnProperty.call(patch, 'messages') || removedMessageIds.length > 0) {
                        deleteAssistantThreadRowsById(db, 'assistant_messages', thread.thread.id, [
                            ...removedMessageIds,
                            ...readAssistantMessageReplayDuplicateIds(db, thread.thread)
                        ])
                        updateAssistantThreadMessageCount(db, thread.thread.id)
                    }
                    if (Object.prototype.hasOwnProperty.call(patch, 'activities')) upsertAssistantActivities(db, thread.thread)
                    if (Object.prototype.hasOwnProperty.call(patch, 'activities') || removedActivityIds.length > 0) {
                        deleteAssistantThreadRowsById(db, 'assistant_activities', thread.thread.id, removedActivityIds)
                    }
                    if (Object.prototype.hasOwnProperty.call(patch, 'proposedPlans')) upsertAssistantProposedPlans(db, thread.thread)
                    if (Object.prototype.hasOwnProperty.call(patch, 'proposedPlans') || removedProposedPlanIds.length > 0) {
                        deleteAssistantThreadRowsById(db, 'assistant_proposed_plans', thread.thread.id, removedProposedPlanIds)
                    }
                    if (Object.prototype.hasOwnProperty.call(patch, 'pendingApprovals')) upsertAssistantPendingApprovals(db, thread.thread)
                    if (Object.prototype.hasOwnProperty.call(patch, 'pendingApprovals') || removedPendingApprovalIds.length > 0) {
                        deleteAssistantThreadRowsById(db, 'assistant_pending_approvals', thread.thread.id, removedPendingApprovalIds)
                    }
                    if (Object.prototype.hasOwnProperty.call(patch, 'pendingUserInputs')) upsertAssistantPendingUserInputs(db, thread.thread)
                    if (Object.prototype.hasOwnProperty.call(patch, 'pendingUserInputs') || removedPendingUserInputIds.length > 0) {
                        deleteAssistantThreadRowsById(db, 'assistant_pending_user_inputs', thread.thread.id, removedPendingUserInputIds)
                    }
                    if (removedTurnIds.length > 0) deleteAssistantTurns(db, removedTurnIds)
                    if (Object.prototype.hasOwnProperty.call(patch, 'latestTurn') && thread.thread.latestTurn) {
                        upsertAssistantTurn(db, thread.thread.id, thread.thread.model, thread.thread.latestTurn)
                    }
                }
                break
            }
            case 'thread.message.user':
            case 'thread.message.assistant.delta':
            case 'thread.message.assistant.completed':
                if (thread) {
                    if (session && !syncAssistantSessionPersistence(db, session)) break
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                    const payloadMessage = event.payload['message'] as Record<string, unknown> | undefined
                    const messageId = String(event.payload['messageId'] || payloadMessage?.['id'] || '')
                    const message = thread.thread.messages.find((entry) => entry.id === messageId)
                        || (event.type === 'thread.message.user' ? payloadMessage as unknown as AssistantMessage : null)
                    if (message) {
                        upsertAssistantMessage(db, thread.thread.id, message)
                        deleteAssistantThreadRowsById(
                            db,
                            'assistant_messages',
                            thread.thread.id,
                            readAssistantMessageReplayDuplicateIds(db, thread.thread)
                        )
                        updateAssistantThreadMessageCount(db, thread.thread.id)
                    }
                }
                break
            case 'thread.plan.updated':
            case 'thread.latest-turn.updated':
                if (thread) {
                    if (session && !syncAssistantSessionPersistence(db, session)) break
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                    if (thread.thread.latestTurn) upsertAssistantTurn(db, thread.thread.id, thread.thread.model, thread.thread.latestTurn)
                }
                break
            case 'thread.proposed-plan.upserted':
                if (thread) {
                    if (session && !syncAssistantSessionPersistence(db, session)) break
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                    const payloadPlan = event.payload['plan'] as Record<string, unknown> | undefined
                    const plan = thread.thread.proposedPlans.find((entry) => entry.id === String(payloadPlan?.['id'] || ''))
                    if (plan) upsertAssistantProposedPlan(db, thread.thread.id, plan)
                }
                break
            case 'thread.activity.appended':
                if (thread) {
                    if (session && !syncAssistantSessionPersistence(db, session)) break
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                    const payloadActivity = event.payload['activity'] as Record<string, unknown> | undefined
                    const activity = thread.thread.activities.find((entry) => entry.id === String(payloadActivity?.['id'] || ''))
                    if (activity) upsertAssistantActivity(db, thread.thread.id, activity)
                }
                break
            case 'thread.approval.updated':
                if (thread) {
                    if (session && !syncAssistantSessionPersistence(db, session)) break
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                    const payloadApproval = event.payload['approval'] as Record<string, unknown> | undefined
                    const approval = thread.thread.pendingApprovals.find((entry) => entry.requestId === String(payloadApproval?.['requestId'] || ''))
                    if (approval) {
                        upsertAssistantPendingApproval(db, thread.thread.id, approval)
                        // The approval projection also changes its correlated activity.
                        // Persist that flag so switching/hydrating chats stays consistent.
                        if (approval.toolCallId) {
                            for (const activity of thread.thread.activities) {
                                if (activity.payload?.toolCallId === approval.toolCallId || activity.id === `zyra-tool-${approval.toolCallId}`) {
                                    upsertAssistantActivity(db, thread.thread.id, activity)
                                }
                            }
                        }
                    }
                }
                break
            case 'thread.user-input.updated':
                if (thread) {
                    if (session && !syncAssistantSessionPersistence(db, session)) break
                    upsertAssistantThreadSummary(db, thread.sessionId, thread.thread)
                    const payloadUserInput = event.payload['userInput'] as Record<string, unknown> | undefined
                    const userInput = thread.thread.pendingUserInputs.find((entry) => entry.requestId === String(payloadUserInput?.['requestId'] || ''))
                    if (userInput) upsertAssistantPendingUserInput(db, thread.thread.id, userInput)
                }
                break
        }
    })
}

export function replaceAssistantSnapshot(db: SqlDatabase, snapshot: AssistantSnapshot): void {
    runSqlTransaction(db, () => {
        // A fork can share its parent's keys, but two copies within one
        // thread would still overwrite each other during replacement.
        for (const session of snapshot.sessions) {
            if (!shouldPersistAssistantSession(session)) continue
            for (const thread of session.threads) {
                const seenMessageIds = new Set<string>()
                for (const message of thread.messages) {
                    if (!message.id || seenMessageIds.has(message.id)) throw new Error('Invalid or duplicate message ID in assistant snapshot.')
                    seenMessageIds.add(message.id)
                }
            }
        }
        db.run('DELETE FROM assistant_turns')
        db.run('DELETE FROM assistant_pending_user_inputs')
        db.run('DELETE FROM assistant_pending_approvals')
        db.run('DELETE FROM assistant_proposed_plans')
        db.run('DELETE FROM assistant_activities')
        db.run('DELETE FROM assistant_messages')
        db.run('DELETE FROM assistant_threads')
        db.run('DELETE FROM assistant_sessions')
        db.run("DELETE FROM assistant_meta WHERE key LIKE 'canonicalSettlement:%'")
        db.run("DELETE FROM assistant_meta WHERE key LIKE 'manualTitle:%'")
        db.run("DELETE FROM assistant_meta WHERE key LIKE 'forkOrigin:%'")
        db.run("DELETE FROM assistant_meta WHERE key LIKE 'workContext:%'")
        db.run('DELETE FROM assistant_playground_labs')

        persistAssistantSnapshotMeta(db, snapshot)
        replaceAssistantPlaygroundLabs(db, snapshot.playground.labs)
        upsertAssistantMeta(db, 'playgroundRootPath', snapshot.playground.rootPath || '')
        for (const session of snapshot.sessions) {
            if (!syncAssistantSessionPersistence(db, session)) continue
            for (const thread of session.threads) {
                upsertAssistantThreadSummary(db, session.id, thread)
                replaceAssistantMessages(db, thread)
                if (thread.latestTurn) upsertAssistantTurn(db, thread.id, thread.model, thread.latestTurn)
                replaceAssistantActivities(db, thread)
                replaceAssistantProposedPlans(db, thread)
                replaceAssistantPendingApprovals(db, thread)
                replaceAssistantPendingUserInputs(db, thread)
            }
        }
    })
}

const UPDATE_CHANGED_META = `
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
    WHERE assistant_meta.value IS NOT excluded.value
`

export function persistAssistantSnapshotMeta(db: SqlDatabase, snapshot: AssistantSnapshot): void {
    // Keep the checkpoint atomic even when metadata is saved outside an event transaction.
    db.run(`
        INSERT INTO assistant_meta (key, value) VALUES
            ('persistenceVersion', ?), ('snapshotSequence', ?), ('updatedAt', ?),
            ('selectedSessionId', ?), ('knownModels', ?)
        ${UPDATE_CHANGED_META}
    `, [
        String(PERSISTENCE_VERSION),
        String(snapshot.snapshotSequence),
        snapshot.updatedAt,
        snapshot.selectedSessionId || '',
        jsonStringify(snapshot.knownModels)
    ])
}

export function upsertAssistantMeta(db: SqlDatabase, key: string, value: string): void {
    db.run(`INSERT INTO assistant_meta (key, value) VALUES (?, ?) ${UPDATE_CHANGED_META}`, [key, value])
}

function syncAssistantSessionPersistence(db: SqlDatabase, session: AssistantSession): boolean {
    if (!shouldPersistAssistantSession(session)) {
        db.run('DELETE FROM assistant_sessions WHERE id = ?', [session.id])
        return false
    }
    upsertAssistantSession(db, session)
    return true
}

function upsertAssistantSession(db: SqlDatabase, session: AssistantSession): void {
    const projectPath = sanitizeOptionalPath(session.projectPath)
    db.run(`
        INSERT INTO assistant_sessions (
            id, title, mode, project_path, playground_lab_id, pending_lab_request_json, archived, created_at, updated_at, active_thread_id
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            mode = excluded.mode,
            project_path = excluded.project_path,
            playground_lab_id = excluded.playground_lab_id,
            pending_lab_request_json = excluded.pending_lab_request_json,
            archived = excluded.archived,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            active_thread_id = excluded.active_thread_id
    `, [
        session.id,
        session.title,
        'work',
        projectPath,
        null,
        null,
        sqlBool(session.archived),
        session.createdAt,
        session.updatedAt,
        session.activeThreadId
    ])
    if (session.chatScope !== undefined) upsertAssistantChatScope(db, session.id, session.chatScope)
    if (session.forkOrigin) upsertAssistantMeta(db, `forkOrigin:${session.id}`, jsonStringify(session.forkOrigin))
    if (session.workContext !== undefined) upsertAssistantMeta(db, `workContext:${session.id}`, jsonStringify(readChatWorkContext(session.workContext)))
    if (typeof session.titleManuallySet === 'boolean') upsertAssistantMeta(db, `manualTitle:${session.id}`, jsonStringify(session.titleManuallySet))
    // This is a cached server projection, never a local settlement decision.
    if (typeof session.settled === 'boolean') upsertAssistantMeta(db, `canonicalSettlement:${session.id}`, jsonStringify({ settled: session.settled, settlementManual: session.settlementManual === true }))
    else db.run('DELETE FROM assistant_meta WHERE key = ?', [`canonicalSettlement:${session.id}`])
}

function replaceAssistantPlaygroundLabs(db: SqlDatabase, labs: AssistantPlaygroundLab[]): void {
    db.run('DELETE FROM assistant_playground_labs')
    for (const lab of labs) {
        upsertAssistantPlaygroundLab(db, lab)
    }
}

function upsertAssistantPlaygroundLab(db: SqlDatabase, lab: AssistantPlaygroundLab): void {
    db.run(`
        INSERT INTO assistant_playground_labs (id, title, root_path, source, repo_url, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            root_path = excluded.root_path,
            source = excluded.source,
            repo_url = excluded.repo_url,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at
    `, [
        lab.id,
        lab.title,
        lab.rootPath,
        lab.source,
        lab.repoUrl,
        lab.createdAt,
        lab.updatedAt
    ])
}

function upsertAssistantThreadSummary(db: SqlDatabase, sessionId: string, thread: AssistantThread): void {
    db.run(`
        INSERT INTO assistant_threads (
            id, session_id, provider_thread_id, source, parent_thread_id, provider_parent_thread_id, subagent_depth, agent_nickname, agent_role,
            model, thinking, profile, cwd, message_count, last_seen_completed_turn_id,
            runtime_mode, interaction_mode, web_search, web_fetch, state, canonical_presence_json, last_error, created_at, updated_at, latest_turn_json, active_plan_json,
            canonical_history_modified_at, canonical_history_entry_count
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            session_id = excluded.session_id,
            provider_thread_id = excluded.provider_thread_id,
            source = excluded.source,
            parent_thread_id = excluded.parent_thread_id,
            provider_parent_thread_id = excluded.provider_parent_thread_id,
            subagent_depth = excluded.subagent_depth,
            agent_nickname = excluded.agent_nickname,
            agent_role = excluded.agent_role,
            model = excluded.model,
            thinking = excluded.thinking,
            profile = excluded.profile,
            cwd = excluded.cwd,
            message_count = excluded.message_count,
            last_seen_completed_turn_id = excluded.last_seen_completed_turn_id,
            runtime_mode = excluded.runtime_mode,
            interaction_mode = excluded.interaction_mode,
            web_search = excluded.web_search,
            web_fetch = excluded.web_fetch,
            state = excluded.state,
            canonical_presence_json = excluded.canonical_presence_json,
            last_error = excluded.last_error,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            latest_turn_json = excluded.latest_turn_json,
            active_plan_json = excluded.active_plan_json,
            canonical_history_modified_at = excluded.canonical_history_modified_at,
            canonical_history_entry_count = excluded.canonical_history_entry_count
    `, [
        thread.id,
        sessionId,
        thread.providerThreadId,
        thread.source,
        thread.parentThreadId,
        thread.providerParentThreadId,
        thread.subagentDepth,
        thread.agentNickname,
        thread.agentRole,
        thread.model,
        thread.thinking || null,
        thread.profile || null,
        thread.cwd,
        thread.messageCount,
        thread.lastSeenCompletedTurnId,
        thread.runtimeMode,
        thread.interactionMode,
        typeof thread.webSearch === 'boolean' ? sqlBool(thread.webSearch) : null,
        typeof thread.webFetch === 'boolean' ? sqlBool(thread.webFetch) : null,
        thread.state,
        jsonStringify(thread.canonicalPresence),
        thread.lastError,
        thread.createdAt,
        thread.updatedAt,
        jsonStringify(thread.latestTurn),
        jsonStringify(thread.activePlan),
        thread.canonicalHistoryModifiedAt || null,
        Number.isFinite(thread.canonicalHistoryEntryCount) ? thread.canonicalHistoryEntryCount! : null
    ])
}

function deleteAssistantThreadRowsById(db: SqlDatabase, tableName: string, threadId: string, rowIds: string[]): void {
    if (rowIds.length === 0) return
    if (tableName === 'assistant_messages') {
        for (const oldId of rowIds) {
            const canonicalId = normalizeAssistantMessageReferenceId(oldId)
            if (!canonicalId || canonicalId === oldId) continue
            // Preserve final-answer ownership and the existing search-index
            // triggers before removing a legacy replay of the same response.
            const keys = timelineKeys(threadId, canonicalId)
            db.run(`UPDATE assistant_turns SET assistant_message_id = (
                    SELECT id FROM assistant_messages WHERE thread_id = ? AND id IN (?, ?) AND role = 'assistant'
                ) WHERE thread_id = ? AND assistant_message_id IN (?, ?)
                  AND EXISTS (SELECT 1 FROM assistant_messages WHERE thread_id = ? AND id IN (?, ?) AND role = 'assistant')`,
            [threadId, ...keys, threadId, ...timelineKeys(threadId, oldId), threadId, ...keys])
        }
    }
    const keys = tableName === 'assistant_messages' || tableName === 'assistant_activities'
        ? rowIds.flatMap(id => timelineKeys(threadId, id)) : rowIds
    for (let start = 0; start < keys.length; start += 900) {
        const batch = keys.slice(start, start + 900)
        const placeholders = batch.map(() => '?').join(', ')
        db.run(`DELETE FROM ${tableName} WHERE thread_id = ? AND id IN (${placeholders})`, [threadId, ...batch])
    }
}

// When a burst fills a whole replay window, check the small set of local
// bodies in SQLite. No ordinary match exists unless some other stored row
// has the same bytes. Only the negative result is decisive. Attachments,
// unsafe keys, aliases and any plausible match still use the full matcher.
function noPlainReplayTargets(db: SqlDatabase, threadId: string, ids: string[]): boolean {
    if (!ids.length || ids.length > 4) return false
    const placeholders = ids.map(() => '?').join(', ')
    const rows = db.exec(`
        SELECT ${messageBytesSql('id')}, ${messageBytesSql('text')} FROM assistant_messages
        WHERE thread_id = ? AND id IN (${placeholders}) AND length(CAST(text AS BLOB)) <= 65536
    `, [threadId, ...ids])[0]?.values || []
    if (rows.length !== ids.length) return false
    try {
        if (rows.some(([id, text]) => !ids.includes(decodeMessageBytes(id)) || !hasPlainReplayIdentity(decodeMessageBytes(text)))) return false
    } catch {
        return false
    }
    return !db.exec(`
        SELECT 1 AS possible_replay FROM assistant_messages
        WHERE thread_id = ? AND id NOT IN (${placeholders})
          AND text IN (SELECT text FROM assistant_messages WHERE thread_id = ? AND id IN (${placeholders}))
        LIMIT 1
    `, [threadId, ...ids, threadId, ...ids]).length
}

// A partial snapshot can only opt into the original full scan, never exclude a row.
function readReplayCandidates(db: SqlDatabase, threadId: string, loaded: readonly AssistantMessage[]): {
    rowIds: number[]
    expected: Set<string>
} | null {
    const recent = loaded.slice(-12)
    if (recent.filter(message => typeof message.id !== 'string' || !isCanonicalProjectedMessage(message)).length >= 3) return null
    const unusual = db.exec(`
        SELECT id, created_at FROM assistant_messages
        WHERE thread_id = ? AND id NOT GLOB 'assistant-message-*zyra-message:*'
        ORDER BY created_at DESC LIMIT 33
    `, [threadId])[0]?.values || []
    if (unusual.length > 32 || unusual.some(([id]) =>
        typeof id !== 'string' || normalizeAssistantMessageReferenceId(id) !== id)) return null

    // Only desktop Zyra IDs bypass the alias check above. Bare legacy IDs
    // can map to another key independently of both their body and timestamp.
    const local = unusual.map(([id]) => String(id)).filter(id => !isCanonicalProjectedMessage({ id }))
    const hint = unusual.find(([id]) => local[0] === id)
    if (hint) {
        const span = MAX_MESSAGE_REPLAY_WINDOW_MS
        const bucketStart = Math.floor(Date.parse(String(hint[1])) / span) * span
        const from = new Date(bucketStart - span)
        const to = new Date(bucketStart + 2 * span)
        if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) return null
        if (db.exec(`
            SELECT 1 FROM assistant_messages
            WHERE thread_id = ? AND created_at >= ? AND created_at < ?
            LIMIT 1 OFFSET 500
        `, [threadId, from.toISOString(), to.toISOString()]).length) {
            return noPlainReplayTargets(db, threadId, local) ? { rowIds: [], expected: new Set() } : null
        }
    }

    // Native SQLite throws on oversized integers. REAL lets us reject them
    // before binding. Decoded text IDs (e.g. a leading BOM) may not round-trip.
    const keys = db.exec(`
        SELECT CAST(rowid AS REAL), id, created_at FROM assistant_messages WHERE thread_id = ?
    `, [threadId])[0]?.values || []
    const seen = new Set<string>()
    const windows = new Set<number>()
    const bucket = (date: SqlValue) => Math.floor(Date.parse(String(date || '')) / MAX_MESSAGE_REPLAY_WINDOW_MS)
    for (const [rowId, id, date] of keys) {
        // Aliases and decoded ID collisions can affect matches at any distance.
        if (!Number.isSafeInteger(rowId) || typeof id !== 'string') return null
        if (seen.has(id) || normalizeAssistantMessageReferenceId(id) !== id) return null
        seen.add(id)
        const at = bucket(date)
        if (!Number.isFinite(at)) return null
        if (isCanonicalProjectedMessage({ id })) continue
        windows.add(at - 1)
        windows.add(at)
        windows.add(at + 1)
    }
    const rowIds: number[] = []
    const expected = new Set<string>()
    // A match is at most one bucket away. Include every intervening user,
    // even when their own text cannot match. Dense windows favor one scan.
    if (windows.size) {
        for (const [rowId, id, date] of keys) {
            if (!windows.has(bucket(date))) continue
            rowIds.push(Number(rowId))
            expected.add(String(id))
            if (rowIds.length > 500) return null
        }
    }
    return { rowIds, expected }
}

function readAssistantMessageReplayDuplicateIds(db: SqlDatabase, thread: Pick<AssistantThread, 'id' | 'messages'>): string[] {
    const candidates = readReplayCandidates(db, thread.id, thread.messages)
    if (candidates?.rowIds.length === 0) return []
    const read = (rowIds: number[] | null, exact = false) => db.exec(`
        SELECT ${exact ? [
            messageBytesSql('id'), messageBytesSql('role'), messageBytesSql('text'), messageBytesSql('created_at'),
            messageBytesSql('turn_id'), 'streaming', messageBytesSql('phase')
        ].join(', ') : 'id, role, text, created_at, turn_id, streaming, phase'}
        FROM assistant_messages ${rowIds ? 'NOT INDEXED' : ''}
        WHERE thread_id = ? ${rowIds ? `AND rowid IN (${rowIds.map(() => '?').join(', ')})` : ''}
        ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, assistant_messages.id ASC
    `, [thread.id, ...(rowIds || [])])[0]?.values || []
    const match = (rows: SqlValue[][]) => findAssistantMessageReplayDuplicateIds(rows.map(row => ({
        id: logicalTimelineId(thread.id, String(row[0] || '')),
        role: String(row[1] || 'assistant') as AssistantMessage['role'],
        text: String(row[2] || ''),
        createdAt: String(row[3] || ''),
        turnId: typeof row[4] === 'string' ? row[4] : null,
        streaming: Number(row[5]) === 1,
        phase: (row[6] || undefined) as AssistantMessage['phase']
    })))
    // The subset can prove there is nothing to remove. Always verify a
    // positive result against the complete ordered thread in this transaction.
    if (candidates) {
        const subset = read(candidates.rowIds)
        if (subset.length === candidates.rowIds.length &&
            subset.every(([id]) => typeof id === 'string' && candidates.expected.delete(id)) &&
            !match(subset).length) return []
    } else if (!match(read(null)).length) return []
    const rows = read(null, true)
    // The speculative read may miss a match. Only byte-exact values may
    // authorize deletion. A damaged record must not block unrelated saves.
    for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 7) return []
        try {
            row[0] = decodeMessageBytes(row[0])
            row[1] = decodeMessageBytes(row[1])
            row[2] = decodeMessageBytes(row[2])
            row[3] = decodeMessageBytes(row[3])
            if (row[4] !== null) row[4] = decodeMessageBytes(row[4])
            if (row[6] !== null) row[6] = decodeMessageBytes(row[6])
        } catch {
            return []
        }
    }
    const ids = match(rows)
    if (!ids.length) return []
    // A decoder can truncate at NUL, strip a BOM or replace invalid UTF-8.
    // Never rebind an ambiguous ID for an inferred deletion.
    const seen = new Set<string>()
    for (const [id] of rows) {
        if (typeof id !== 'string' || !id || seen.has(id)) return []
        seen.add(id)
    }
    if (db.exec(`
        SELECT 1 FROM assistant_messages
        WHERE thread_id = ? AND (instr(id, char(0)) OR unicode(id) = 65279)
        LIMIT 1
    `, [thread.id]).length) return []
    return ids
}

function upsertTimelineRows<T>(
    db: SqlDatabase, threadId: string, rows: readonly T[], sql: string, values: (threadId: string, row: T) => SqlValue[]
): void {
    if (rows.length <= 1) {
        for (const row of rows) db.run(sql, values(threadId, row))
        return
    }
    const statement = db.prepare(sql)
    try {
        for (const row of rows) statement.run(values(threadId, row))
    } finally {
        statement.free()
    }
}

function upsertAssistantMessages(db: SqlDatabase, thread: Pick<AssistantThread, 'id' | 'messages'>): void {
    upsertTimelineRows(db, thread.id, thread.messages, UPSERT_MESSAGE, assistantMessageValues)
    repairTimelineReferences(db, thread.id, thread.messages.filter(item => item.role === 'assistant' && !item.streaming).map(item => item.id))
}

function upsertAssistantActivities(db: SqlDatabase, thread: Pick<AssistantThread, 'id' | 'activities'>): void {
    upsertTimelineRows(db, thread.id, thread.activities, UPSERT_ACTIVITY, assistantActivityValues)
}

function upsertAssistantProposedPlans(db: SqlDatabase, thread: AssistantThread): void {
    for (const plan of thread.proposedPlans) upsertAssistantProposedPlan(db, thread.id, plan)
}

function upsertAssistantPendingApprovals(db: SqlDatabase, thread: AssistantThread): void {
    for (const approval of thread.pendingApprovals) upsertAssistantPendingApproval(db, thread.id, approval)
}

function upsertAssistantPendingUserInputs(db: SqlDatabase, thread: AssistantThread): void {
    for (const input of thread.pendingUserInputs) upsertAssistantPendingUserInput(db, thread.id, input)
}

function replaceAssistantMessages(db: SqlDatabase, thread: AssistantThread): void {
    db.run('DELETE FROM assistant_messages WHERE thread_id = ?', [thread.id])
    upsertAssistantMessages(db, thread)
    updateAssistantThreadMessageCount(db, thread.id)
}

function replaceAssistantActivities(db: SqlDatabase, thread: AssistantThread): void {
    db.run('DELETE FROM assistant_activities WHERE thread_id = ?', [thread.id])
    upsertAssistantActivities(db, thread)
}

function replaceAssistantProposedPlans(db: SqlDatabase, thread: AssistantThread): void {
    db.run('DELETE FROM assistant_proposed_plans WHERE thread_id = ?', [thread.id])
    upsertAssistantProposedPlans(db, thread)
}

function replaceAssistantPendingApprovals(db: SqlDatabase, thread: AssistantThread): void {
    db.run('DELETE FROM assistant_pending_approvals WHERE thread_id = ?', [thread.id])
    upsertAssistantPendingApprovals(db, thread)
}

function replaceAssistantPendingUserInputs(db: SqlDatabase, thread: AssistantThread): void {
    db.run('DELETE FROM assistant_pending_user_inputs WHERE thread_id = ?', [thread.id])
    upsertAssistantPendingUserInputs(db, thread)
}

function upsertAssistantTurn(db: SqlDatabase, threadId: string, model: string, turn: AssistantLatestTurn): void {
    // A later settled turn on this single-owner thread proves that an older
    // running projection cannot still be live. Never settle by age alone.
    if (turn.completedAt && turn.state !== 'running') {
        db.run("UPDATE assistant_turns SET state = 'interrupted', completed_at = ?, updated_at = ? WHERE thread_id = ? AND id <> ? AND state = 'running' AND requested_at < ?",
            [turn.requestedAt, turn.completedAt, threadId, turn.id, turn.requestedAt])
    }
    db.run(`
        INSERT INTO assistant_turns (
            id, thread_id, model, state, requested_at, started_at, completed_at,
            assistant_message_id, effort, service_tier, usage_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            thread_id = excluded.thread_id,
            model = COALESCE(NULLIF(assistant_turns.model, ''), excluded.model),
            state = excluded.state,
            requested_at = excluded.requested_at,
            started_at = excluded.started_at,
            completed_at = excluded.completed_at,
            assistant_message_id = excluded.assistant_message_id,
            effort = excluded.effort,
            service_tier = excluded.service_tier,
            usage_json = excluded.usage_json,
            updated_at = excluded.updated_at
        WHERE assistant_turns.completed_at IS NULL OR excluded.state <> 'running'
    `, [
        turn.id,
        threadId,
        model,
        turn.state,
        turn.requestedAt,
        turn.startedAt,
        turn.completedAt,
        resolvePersistedAssistantMessageReference(db, threadId, turn.assistantMessageId),
        turn.effort || null,
        turn.serviceTier || null,
        jsonStringify(turn.usage),
        turn.completedAt || turn.startedAt || turn.requestedAt
    ])
}

function resolvePersistedAssistantMessageReference(db: SqlDatabase, threadId: string, reference: string | null): string | null {
    const canonical = normalizeAssistantMessageReferenceId(reference)
    if (!reference) return reference
    if (canonical && canonical !== reference) {
        const stored = storedTimelineId(db, 'assistant_messages', threadId, canonical)
        if (db.exec('SELECT id FROM assistant_messages WHERE thread_id = ? AND id = ? AND role = ? LIMIT 1',
            [threadId, stored, 'assistant'])[0]?.values?.length) return stored
    }
    return storedTimelineId(db, 'assistant_messages', threadId, reference)
}

function deleteAssistantTurns(db: SqlDatabase, turnIds: string[]): void {
    if (turnIds.length === 0) return
    const placeholders = turnIds.map(() => '?').join(', ')
    db.run(`DELETE FROM assistant_turns WHERE id IN (${placeholders})`, turnIds)
}

const UPSERT_MESSAGE = `
        INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, provider_item_id, modality, phase, created_at, updated_at)
        VALUES (${timelineInsertKeySql('assistant_messages')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            thread_id = CASE WHEN assistant_messages.thread_id = excluded.thread_id THEN excluded.thread_id END,
            role = excluded.role,
            text = excluded.text,
            turn_id = excluded.turn_id,
            streaming = excluded.streaming,
            timeline_sequence = excluded.timeline_sequence,
            provider_item_id = COALESCE(excluded.provider_item_id, assistant_messages.provider_item_id),
            modality = COALESCE(excluded.modality, assistant_messages.modality),
            phase = COALESCE(excluded.phase, assistant_messages.phase),
            created_at = excluded.created_at,
            updated_at = excluded.updated_at
    `

function assistantMessageValues(threadId: string, message: AssistantMessage): SqlValue[] {
    return [
        ...timelineInsertKeyValues(threadId, message.id),
        threadId,
        message.role,
        message.text,
        message.turnId,
        sqlBool(message.streaming),
        message.timelineSequence ?? null,
        message.providerItemId || null,
        message.modality || null,
        message.phase === 'final_answer' || message.phase === 'commentary' ? message.phase : null,
        message.createdAt,
        message.updatedAt
    ]
}

function upsertAssistantMessage(db: SqlDatabase, threadId: string, message: AssistantMessage): void {
    db.run(UPSERT_MESSAGE, assistantMessageValues(threadId, message))
    if (message.role === 'assistant' && !message.streaming) repairTimelineReferences(db, threadId, [message.id])
}

function updateAssistantThreadMessageCount(db: SqlDatabase, threadId: string): void {
    db.run(`
        UPDATE assistant_threads
        SET message_count = (
            SELECT COUNT(*)
            FROM assistant_messages
            WHERE thread_id = ?
        )
        WHERE id = ?
    `, [threadId, threadId])
}

const UPSERT_ACTIVITY = `
        INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, detail, turn_id, turn_terminal_outcome, timeline_sequence, created_at, payload_json)
        VALUES (${timelineInsertKeySql('assistant_activities')}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            thread_id = CASE WHEN assistant_activities.thread_id = excluded.thread_id THEN excluded.thread_id END,
            kind = excluded.kind,
            tone = excluded.tone,
            summary = excluded.summary,
            detail = excluded.detail,
            turn_id = excluded.turn_id,
            turn_terminal_outcome = excluded.turn_terminal_outcome,
            timeline_sequence = excluded.timeline_sequence,
            created_at = excluded.created_at,
            payload_json = excluded.payload_json
    `

function assistantActivityValues(threadId: string, activity: AssistantActivity): SqlValue[] {
    return [
        ...timelineInsertKeyValues(threadId, activity.id),
        threadId,
        activity.kind,
        activity.tone,
        activity.summary,
        activity.detail || null,
        activity.turnId,
        serializeAssistantActivityTerminalOutcome(activity.turnTerminalOutcome),
        activity.timelineSequence ?? null,
        activity.createdAt,
        serializeAssistantActivityPayload(activity.payload)
    ]
}

function upsertAssistantActivity(db: SqlDatabase, threadId: string, activity: AssistantActivity): void {
    db.run(UPSERT_ACTIVITY, assistantActivityValues(threadId, activity))
}

function upsertAssistantProposedPlan(db: SqlDatabase, threadId: string, plan: AssistantProposedPlan): void {
    db.run(`
        INSERT INTO assistant_proposed_plans (id, thread_id, turn_id, plan_markdown, timeline_sequence, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            thread_id = excluded.thread_id,
            turn_id = excluded.turn_id,
            plan_markdown = excluded.plan_markdown,
            timeline_sequence = excluded.timeline_sequence,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at
    `, [plan.id, threadId, plan.turnId, plan.planMarkdown, plan.timelineSequence ?? null, plan.createdAt, plan.updatedAt])
}

function upsertAssistantPendingApproval(db: SqlDatabase, threadId: string, approval: AssistantPendingApproval): void {
    reconcileAssistantPersistedRequestIdentity(db, 'assistant_pending_approvals', threadId, approval.id, approval.requestId)
    db.run(`
        INSERT INTO assistant_pending_approvals (
            id, thread_id, request_id, request_type, title, detail, command, paths_json, status, decision, turn_id, created_at, resolved_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET
            id = excluded.id,
            thread_id = excluded.thread_id,
            request_id = excluded.request_id,
            request_type = excluded.request_type,
            title = excluded.title,
            detail = excluded.detail,
            command = excluded.command,
            paths_json = excluded.paths_json,
            status = excluded.status,
            decision = excluded.decision,
            turn_id = excluded.turn_id,
            created_at = excluded.created_at,
            resolved_at = excluded.resolved_at
    `, [
        approval.id,
        threadId,
        approval.requestId,
        approval.requestType,
        approval.title || null,
        approval.detail || null,
        approval.command || null,
        jsonStringify(encodeApprovalScope(approval)),
        approval.status,
        approval.decision,
        approval.turnId,
        approval.createdAt,
        approval.resolvedAt
    ])
}

function upsertAssistantPendingUserInput(db: SqlDatabase, threadId: string, input: AssistantPendingUserInput): void {
    reconcileAssistantPersistedRequestIdentity(db, 'assistant_pending_user_inputs', threadId, input.id, input.requestId)
    db.run(`
        INSERT INTO assistant_pending_user_inputs (
            id, thread_id, request_id, questions_json, status, answers_json, response_message_id, turn_id, created_at, resolved_at, input_mode
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET
            id = excluded.id,
            thread_id = excluded.thread_id,
            request_id = excluded.request_id,
            questions_json = excluded.questions_json,
            status = excluded.status,
            answers_json = excluded.answers_json,
            response_message_id = excluded.response_message_id,
            turn_id = excluded.turn_id,
            created_at = excluded.created_at,
            resolved_at = excluded.resolved_at,
            input_mode = excluded.input_mode
    `, [
        input.id,
        threadId,
        input.requestId,
        jsonStringify(input.questions),
        input.status,
        jsonStringify(input.answers),
        input.responseMessageId || null,
        input.turnId,
        input.createdAt,
        input.resolvedAt,
        input.mode === 'async' ? 'async' : 'blocking'
    ])
}
