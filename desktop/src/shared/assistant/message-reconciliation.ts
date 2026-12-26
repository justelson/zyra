import type { AssistantMessage } from './contracts'
import { normalizeAssistantMessageReferenceId } from './message-identity'
import {
    isSerializedClipboardAttachment,
    parseSerializedAssistantMessage,
    type SerializedAssistantAttachment
} from './message-attachments'

export const USER_REPLAY_WINDOW_MS = 5 * 60_000
const ASSISTANT_REPLAY_WINDOW_MS = 10 * 60_000
export const MAX_MESSAGE_REPLAY_WINDOW_MS = Math.max(USER_REPLAY_WINDOW_MS, ASSISTANT_REPLAY_WINDOW_MS)

export function isCanonicalProjectedMessage(message: Pick<AssistantMessage, 'id'>): boolean {
    return !message.id.startsWith('assistant-message-')
        || message.id.includes('pi-message:')
        || message.id.includes('zyra-message:')
}


function isImageAttachment(attachment: SerializedAssistantAttachment): boolean {
    return String(attachment.type || '').trim().toUpperCase() === 'IMAGE'
        || String(attachment.mime || '').trim().toLowerCase().startsWith('image/')
}

function isCanonicalMediaAttachment(attachment: SerializedAssistantAttachment): boolean {
    const path = String(attachment.path || '').replace(/\\/g, '/').toLowerCase()
    return /canonical zyra transcript/i.test(String(attachment.origin || ''))
        || path.includes('/assistant/canonical-media/')
}

function normalizedAttachmentSize(attachment: SerializedAssistantAttachment): string {
    return String(attachment.size || '').replace(/[^0-9]/g, '')
}

function imageReplaySignature(attachment: SerializedAssistantAttachment): string {
    return [
        'image',
        String(attachment.mime || '').trim().toLowerCase(),
        normalizedAttachmentSize(attachment)
    ].join(':')
}

function reconcileReplayAttachments(attachments: SerializedAssistantAttachment[]): SerializedAssistantAttachment[] {
    const reconciled: SerializedAssistantAttachment[] = []
    for (const attachment of attachments) {
        if (isImageAttachment(attachment) && isCanonicalMediaAttachment(attachment)) {
            const signature = imageReplaySignature(attachment)
            const matchingOriginal = reconciled.find((candidate) => (
                isImageAttachment(candidate)
                && !isCanonicalMediaAttachment(candidate)
                && imageReplaySignature(candidate) === signature
            ))
            if (matchingOriginal) continue
        }
        reconciled.push(attachment)
    }
    return reconciled
}

function messageReplayTextIdentity(text: string): string {
    const parsed = parseSerializedAssistantMessage(text)
    if (parsed.attachments.length === 0) return text
    const attachmentIdentity = reconcileReplayAttachments(parsed.attachments).map((attachment) => {
        if (isImageAttachment(attachment)) return imageReplaySignature(attachment)
        return [
            String(attachment.type || '').trim().toLowerCase(),
            String(attachment.mime || '').trim().toLowerCase(),
            normalizedAttachmentSize(attachment),
            String(attachment.name || '').trim().toLowerCase(),
            isSerializedClipboardAttachment(attachment) ? 'clipboard' : String(attachment.path || '').trim().toLowerCase()
        ].join(':')
    })
    return `${parsed.body}\u0000${attachmentIdentity.join('\u0001')}`
}

type ReplayMessage = Pick<AssistantMessage, 'id' | 'role' | 'text' | 'createdAt'>
type TimedMessage = { message: ReplayMessage; at: number }
type ReplayIndex = Map<string, TimedMessage[]>

function timeOrder(a: TimedMessage, b: TimedMessage) {
    return a.at - b.at
}

function lowerBound(rows: TimedMessage[], at: number): number {
    let low = 0, high = rows.length
    while (low < high) {
        const middle = (low + high) >>> 1
        if (rows[middle]!.at < at) low = middle + 1
        else high = middle
    }
    return low
}

function replayKey(message: ReplayMessage, identity: string | undefined) {
    return message.role + '\u0000' + identity
}

// A text match only narrows the candidates. Direction, timing and all
// intervening user boundaries still apply, including repeated identical sends.
function indexReplayCandidates(rows: TimedMessage[], identities: Map<string, string>): ReplayIndex {
    const groups: ReplayIndex = new Map()
    for (const row of rows) {
        if (!Number.isFinite(row.at)) continue
        const key = replayKey(row.message, identities.get(row.message.id))
        const group = groups.get(key)
        if (group) group.push(row)
        else groups.set(key, [row])
    }
    for (const group of groups.values()) if (group.length > 1) group.sort(timeOrder)
    return groups
}

// A user can send identical instructions twice, even on the same turn. Only
// match consecutive sends with enough distinct, later acknowledgements. A
// one-use set alone is unsafe because the next projection runs the matcher again.
function matchUserReplays(
    messages: readonly ReplayMessage[], identities: ReadonlyMap<string, string>, aliases: ReadonlySet<string>
): Map<string, ReplayMessage> {
    const users = new Map<string, TimedMessage>()
    for (const message of messages) {
        if (message.role !== 'user' || aliases.has(message.id)) continue
        const at = Date.parse(message.createdAt)
        if (Number.isFinite(at)) users.set(message.id, { message, at })
    }
    const canonical = (row: TimedMessage) => isCanonicalProjectedMessage(row.message)
    const rows = [...users.values()].sort((a, b) => timeOrder(a, b) || Number(canonical(a)) - Number(canonical(b)))
    const pairs = new Map<string, ReplayMessage>()
    for (let start = 0; start < rows.length;) {
        const identity = identities.get(rows[start]!.message.id)
        let end = start + 1
        while (end < rows.length && rows[end]!.at - rows[end - 1]!.at <= USER_REPLAY_WINDOW_MS &&
            identities.get(rows[end]!.message.id) === identity) end++
        const pending: TimedMessage[] = []
        const confirmed: ReplayMessage[] = []
        // A different user message at either boundary makes the order ambiguous.
        let valid = rows[start - 1]?.at !== rows[start]!.at && rows[end]?.at !== rows[end - 1]!.at
        for (let i = start; valid && i < end; i++) {
            const row = rows[i]!
            if (!canonical(row)) {
                pending.push(row)
                continue
            }
            const local = pending[confirmed.length]
            if (!local) continue
            if (row.at - local.at > USER_REPLAY_WINDOW_MS) valid = false
            else confirmed.push(row.message)
        }
        // Resolve the entire run or leave it intact. Removing just the last
        // match could make its acknowledgement consume a second send on reload.
        if (valid && confirmed.length === pending.length) {
            confirmed.forEach((ack, i) => pairs.set(ack.id, pending[i]!.message))
        }
        start = end
    }
    return pairs
}

export function findAssistantMessageReplayDuplicateIds(messages: readonly ReplayMessage[]): string[] {
    const canonicalMessages = messages.filter(isCanonicalProjectedMessage)
    if (canonicalMessages.length === 0) return []
    const currentCanonicalById = new Map<string, ReplayMessage>()
    const textIdentityById = new Map<string, string>()
    for (const message of messages) {
        const identity = messageReplayTextIdentity(message.text)
        if (textIdentityById.has(message.id)) {
            // Incoming and stored pages can overlap. Conflicting or unconfirmed
            // identities cannot safely authorize removal by ID.
            const other = currentCanonicalById.get(message.id)
            if (!other || other.role !== message.role || textIdentityById.get(message.id) !== identity) return []
        }
        if (isCanonicalProjectedMessage(message)) currentCanonicalById.set(message.id, message)
        textIdentityById.set(message.id, identity)
    }
    const legacyCanonicalAliases = canonicalMessages.flatMap((message) => {
        const currentId = normalizeAssistantMessageReferenceId(message.id)!
        if (currentId === message.id) return []
        const current = currentCanonicalById.get(currentId)
        return current
            && current.role === message.role
            && (message.role === 'assistant'
                || textIdentityById.get(current.id)?.trim() === textIdentityById.get(message.id)?.trim())
            ? [message.id] : []
    })
    if (canonicalMessages.length === messages.length) return legacyCanonicalAliases
    const userPairs = matchUserReplays(messages, textIdentityById, new Set(legacyCanonicalAliases))
    const duplicateIds = [...legacyCanonicalAliases, ...Array.from(userPairs.values(), message => message.id)]
    const responses = messages.filter(message => message.role !== 'user')
        .map(message => ({ message, at: Date.parse(message.createdAt) }))
    const index = indexReplayCandidates(responses.filter(row => isCanonicalProjectedMessage(row.message)), textIdentityById)
    for (const { message, at } of responses) {
        if (isCanonicalProjectedMessage(message) || !Number.isFinite(at)) continue
        const matches = index.get(replayKey(message, textIdentityById.get(message.id)))
        if (!matches) continue
        const match = matches[lowerBound(matches, at - ASSISTANT_REPLAY_WINDOW_MS)]
        if (match && match.at <= at + ASSISTANT_REPLAY_WINDOW_MS) duplicateIds.push(message.id)
    }
    return duplicateIds
}

export function reconcileAssistantMessageReplays(messages: AssistantMessage[]): AssistantMessage[] {
    const removedIds = new Set(findAssistantMessageReplayDuplicateIds(messages))
    return removedIds.size > 0 ? messages.filter((message) => !removedIds.has(message.id)) : messages
}

export function preserveCanonicalUserReplayBoundaries(
    existing: readonly AssistantMessage[],
    canonical: readonly AssistantMessage[]
): AssistantMessage[] {
    const optimisticUsers = existing.filter((message) => message.role === 'user' && !isCanonicalProjectedMessage(message))
    if (optimisticUsers.length === 0) return canonical.slice()
    const users = new Map<string, AssistantMessage>()
    for (const message of [...existing, ...canonical]) {
        if (message.role !== 'user') continue
        const other = users.get(message.id)
        if (!other || isCanonicalProjectedMessage(message) || other.createdAt.localeCompare(message.createdAt) < 0) {
            users.set(message.id, message)
        }
    }
    const entries = [...users.values()]
    const identities = new Map(entries.map(message => [message.id, messageReplayTextIdentity(message.text)]))
    const pairs = matchUserReplays(entries, identities, new Set())
    return canonical.map(message => {
        const original = pairs.get(message.id)
        return original && Date.parse(original.createdAt) < Date.parse(message.createdAt)
            ? { ...message, createdAt: original.createdAt } : message
    })
}
