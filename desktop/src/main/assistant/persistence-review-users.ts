import { logicalTimelineId } from './persistence-timeline-identity'
import type { Database as SqlDatabase } from 'sql.js/dist/sql-asm.js'
import type { AssistantMessage } from '../../shared/assistant/contracts'
import { reconcileAssistantMessageReplays } from '../../shared/assistant/message-reconciliation'
import { decodeMessageBytes, messageBytesSql, validMessageMetadataSql } from './persistence-message-fields'

// A completed answer can separate two identical prompts. Review normally
// reads just the last response per turn, which may miss that boundary.
export function reconcileAssistantReviewUsers(
    db: SqlDatabase, threadId: string, users: AssistantMessage[]
): AssistantMessage[] {
    const candidates = reconcileAssistantMessageReplays(users)
    if (candidates.length === users.length) return users

    // Only pay for markers when the user-only pass would remove a prompt.
    // Never materialize the bodies of earlier replies or tool commentary.
    const rows = db.exec(`
        SELECT ${messageBytesSql('id')}, ${messageBytesSql('turn_id')}, created_at, ${validMessageMetadataSql}
        FROM assistant_messages
        WHERE thread_id = ? AND (
            (role = 'assistant' AND streaming = 0 AND phase IS NOT 'commentary')
            OR ${validMessageMetadataSql} IS NOT 1
        )
    `, [threadId])[0]?.values || []
    if (!rows.length) return candidates
    const answers: AssistantMessage[] = []
    for (const [id, turnId, at, valid] of rows) {
        if (valid !== 1) return users
        try {
            answers.push({
                id: logicalTimelineId(threadId, decodeMessageBytes(id)),
                turnId: turnId === null ? null : decodeMessageBytes(turnId),
                role: 'assistant',
                text: '',
                streaming: false,
                createdAt: String(at),
                updatedAt: String(at)
            })
        } catch {
            // A damaged earlier marker cannot justify hiding a prompt or
            // prevent Review from opening otherwise readable turns.
            return users
        }
    }
    return reconcileAssistantMessageReplays([...users, ...answers]).filter(message => message.role === 'user')
}

// The reverse also matters: equal replies on either side of a fresh prompt
// belong to separate turns. Already reconciled users act only as boundaries.
export function reconcileAssistantReviewResponses(
    users: AssistantMessage[], responses: AssistantMessage[]
): AssistantMessage[] {
    const candidates = reconcileAssistantMessageReplays(responses)
    if (candidates.length === responses.length || !users.length) return candidates
    const boundaries = users.map(user => ({ ...user, text: user.id }))
    return reconcileAssistantMessageReplays([...boundaries, ...responses]).filter(message => message.role === 'assistant')
}
