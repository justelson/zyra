import type { AssistantMessage } from './contracts'
import { normalizeAssistantMessageReferenceId } from './message-identity'
import {
    isSerializedClipboardAttachment,
    parseSerializedAssistantMessage,
    type SerializedAssistantAttachment
} from './message-attachments'

const USER_REPLAY_WINDOW_MS = 5 * 60_000
const ASSISTANT_REPLAY_WINDOW_MS = 10 * 60_000
const USER_REPLAY_SKEW_MS = 1_000
export const MAX_MESSAGE_REPLAY_WINDOW_MS = Math.max(USER_REPLAY_WINDOW_MS, ASSISTANT_REPLAY_WINDOW_MS, USER_REPLAY_SKEW_MS)

export function isCanonicalProjectedMessage(message: Pick<AssistantMessage, 'id'>): boolean {
    return !message.id.startsWith('assistant-message-')
        || message.id.includes('pi-message:')
        || message.id.includes('zyra-message:')
}

function replayWindowMs(role: AssistantMessage['role']): number {
    return role === 'user' ? USER_REPLAY_WINDOW_MS : ASSISTANT_REPLAY_WINDOW_MS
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

function hasInterveningUser(users: TimedMessage[], local: TimedMessage, canonical: TimedMessage) {
    if (local.at >= canonical.at) return false
    for (let i = lowerBound(users, local.at + 1); i < users.length; i++) {
        const boundary = users[i]!
        if (boundary.at >= canonical.at) break
        if (boundary.message.id !== local.message.id && boundary.message.id !== canonical.message.id) return true
    }
    return false
}

export function findAssistantMessageReplayDuplicateIds(messages: readonly ReplayMessage[]): string[] {
    const canonicalMessages = messages.filter(isCanonicalProjectedMessage)
    if (canonicalMessages.length === 0) return []
    const textIdentityById = new Map(messages.map((message) => [message.id, messageReplayTextIdentity(message.text)]))
    const currentCanonicalById = new Map(canonicalMessages.map((message) => [message.id, message]))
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
    const timed = messages.map(message => ({ message, at: Date.parse(message.createdAt) }))
    const users = timed.filter(row => row.message.role === 'user' && Number.isFinite(row.at)).sort(timeOrder)
    const index = indexReplayCandidates(timed.filter(row => isCanonicalProjectedMessage(row.message)), textIdentityById)
    const duplicateIds = [...legacyCanonicalAliases]
    for (const local of timed) {
        const { message, at } = local
        if (isCanonicalProjectedMessage(message) || !Number.isFinite(at)) continue
        const matches = index.get(replayKey(message, textIdentityById.get(message.id)))
        if (!matches) continue
        const user = message.role === 'user'
        const window = replayWindowMs(message.role)
        for (let i = lowerBound(matches, at - (user ? USER_REPLAY_SKEW_MS : window)); i < matches.length; i++) {
            const candidate = matches[i]!
            if (candidate.at > at + window) break
            if (user && hasInterveningUser(users, local, candidate)) continue
            duplicateIds.push(message.id)
            break
        }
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
    const users = optimisticUsers.map(message => ({ message, at: Date.parse(message.createdAt) }))
        .filter(row => Number.isFinite(row.at)).sort(timeOrder)
    const identities = new Map(optimisticUsers.map(message => [message.id, messageReplayTextIdentity(message.text)]))
    // Recovery can contain several revisions of one local ID. Matching any
    // revision selects the newest visible timestamp for that same ID.
    const newestById = new Map<string, AssistantMessage>()
    if (identities.size < optimisticUsers.length) {
        for (const value of optimisticUsers) {
            const latest = newestById.get(value.id)
            if (!latest || value.createdAt.localeCompare(latest.createdAt) > 0) newestById.set(value.id, value)
        }
    }
    const grouped = indexReplayCandidates(users, identities)
    return canonical.map((message) => {
        if (message.role !== 'user' || !isCanonicalProjectedMessage(message)) return message
        const at = Date.parse(message.createdAt)
        if (!Number.isFinite(at)) return message
        const matches = grouped.get(replayKey(message, messageReplayTextIdentity(message.text)))
        if (!matches) return message
        const row = { message, at }
        let optimistic: ReplayMessage | undefined
        for (let i = lowerBound(matches, at - USER_REPLAY_WINDOW_MS); i < matches.length; i++) {
            const candidate = matches[i]!
            if (candidate.at > at + 1_000) break
            if (hasInterveningUser(users, candidate, row)) continue
            const other = newestById.get(candidate.message.id) || candidate.message
            if (!optimistic || other.createdAt.localeCompare(optimistic.createdAt) > 0
                || (other.createdAt === optimistic.createdAt && other.id.localeCompare(optimistic.id) > 0)) optimistic = other
        }
        if (!optimistic || optimistic.createdAt >= message.createdAt) return message
        return { ...message, createdAt: optimistic.createdAt }
    })
}
