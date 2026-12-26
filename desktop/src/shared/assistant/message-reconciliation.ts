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

// A double NUL cannot occur in an ordinary text or attachment signature.
const RAW_REPLAY_TEXT_PREFIX = '\u0000\u0000'

function messageReplayTextIdentity(text: string): string {
    if (text.includes('\u0000') || text.includes('\ufeff')) return RAW_REPLAY_TEXT_PREFIX + text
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

// Ordinary identities contain no NUL separators. They can only be
// matched by the exact same untransformed body.
export function hasPlainReplayIdentity(text: string): boolean {
    return !text.includes('\u0000') && messageReplayTextIdentity(text) === text
}

type ReplayMessage = Pick<AssistantMessage, 'id' | 'role' | 'text' | 'createdAt'>
    & Partial<Pick<AssistantMessage, 'turnId' | 'phase' | 'streaming'>>
type TimedMessage = { message: ReplayMessage; at: number }
type ReplayIndex = Map<string, TimedMessage[]>

export function areReplayTurnsCompatible(a: Pick<ReplayMessage, 'turnId'>, b: Pick<ReplayMessage, 'turnId'>): boolean {
    if (!a.turnId || !b.turnId || a.turnId === b.turnId) return true
    // Hydration assigns shared-turn:<session>:<source> to both Pi and Zyra
    // transcripts. A live desktop or server turn does not have that ID yet.
    const local = a.turnId.startsWith('shared-turn:') ? b.turnId
        : b.turnId.startsWith('shared-turn:') ? a.turnId : null
    return !!local && /^(?:assistant-turn-|agent-turn-|turn:|pending-turn:).+/.test(local)
}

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
    for (const group of groups.values()) if (group.length > 1) group.sort((a, b) =>
        timeOrder(a, b) || (a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0))
    return groups
}

function isOptimisticUser(message: ReplayMessage): boolean {
    return message.role === 'user' && !isCanonicalProjectedMessage(message)
}

// A user can send identical instructions twice, even on the same turn. Only
// match consecutive sends with enough distinct, later acknowledgements. A
// one-use set alone is unsafe because the next projection runs the matcher again.
function matchUserReplays(
    messages: readonly ReplayMessage[], identities: ReadonlyMap<string, string>, aliases: ReadonlySet<string>
): Map<string, ReplayMessage> {
    const users = new Map<string, TimedMessage>()
    const answers: TimedMessage[] = []
    for (const message of messages) {
        if (aliases.has(message.id)) continue
        if (message.role !== 'user' && !(message.role === 'assistant' && !message.streaming && message.phase !== 'commentary')) continue
        const at = Date.parse(message.createdAt)
        // A damaged boundary cannot be ordered safely on either side of a send.
        if (!Number.isFinite(at)) return new Map()
        if (message.role === 'user') users.set(message.id, { message, at })
        else answers.push({ message, at })
    }
    const canonical = (row: TimedMessage) => isCanonicalProjectedMessage(row.message)
    const rows = [...users.values()].sort((a, b) => timeOrder(a, b) || Number(canonical(a)) - Number(canonical(b))
        || (a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0))
    answers.sort(timeOrder)
    // A completed answer separates sends unless all three rows belong to
    // the same turn. Track the last different turn too, even for overlapping pairs.
    let answerIndex = 0
    let lastAnswer: TimedMessage | undefined
    let otherAnswer: TimedMessage | undefined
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
            if (!local) {
                // A canonical message before any pending send is history. Two
                // possible acknowledgements after one send are ambiguous.
                const last = pending[pending.length - 1]
                if (last && row.at - last.at <= USER_REPLAY_WINDOW_MS) valid = false
                continue
            }
            while (answerIndex < answers.length && answers[answerIndex]!.at <= row.at) {
                const answer = answers[answerIndex++]!
                if (lastAnswer?.message.turnId !== answer.message.turnId) otherAnswer = lastAnswer
                lastAnswer = answer
            }
            const turnId = local.message.turnId
            if (row.at - local.at > USER_REPLAY_WINDOW_MS || !areReplayTurnsCompatible(local.message, row.message)) valid = false
            else if (lastAnswer && lastAnswer.at >= local.at && (
                !turnId || turnId !== row.message.turnId || turnId !== lastAnswer.message.turnId
                || (otherAnswer && otherAnswer.at >= local.at)
            )) valid = false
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

// A Pi transcript can rename both the message and the turn that starts
// with it. Other established roots identify independent sends, even if a
// legacy numeric ID and the prompt text happen to match.
function compatibleUserAlias(legacy: ReplayMessage, current: ReplayMessage): boolean {
    const from = legacy.turnId
    const to = current.turnId
    if (from === to || !from?.startsWith('shared-turn:') || !to?.startsWith('shared-turn:')) return true
    const legacySource = legacy.id.replace(/^assistant-message-(?:user-)?/, '')
    const currentSource = current.id.replace(/^assistant-message-(?:user-)?/, '')
    return from.endsWith(':' + legacySource) && from.slice(0, -legacySource.length) + currentSource === to
}

function replayIdentities(messages: readonly ReplayMessage[]) {
    const currentCanonicalById = new Map<string, ReplayMessage>()
    const textIdentityById = new Map<string, string>()
    const repeatedIds = new Set<string>()
    for (const message of messages) {
        if (!message.id || message.id.trim() !== message.id || message.id.includes('\u0000')) return null
        const identity = messageReplayTextIdentity(message.text)
        if (textIdentityById.has(message.id)) {
            // Overlapping pages may contain the same canonical record. A
            // collision in decoded IDs must never turn two rows into one.
            const other = currentCanonicalById.get(message.id)
            if (!other || other.role !== message.role || other.text !== message.text
                || other.createdAt !== message.createdAt || other.turnId !== message.turnId
                || other.phase !== message.phase || !!other.streaming !== !!message.streaming) return null
            repeatedIds.add(message.id)
        }
        if (isCanonicalProjectedMessage(message)) currentCanonicalById.set(message.id, message)
        textIdentityById.set(message.id, identity)
    }
    const legacyCanonicalAliases = new Set<string>()
    for (const message of currentCanonicalById.values()) {
        const currentId = normalizeAssistantMessageReferenceId(message.id)!
        if (currentId === message.id) continue
        const current = currentCanonicalById.get(currentId)
        if (!current || current.role !== message.role) continue
        if (message.role === 'user' && !compatibleUserAlias(message, current)) continue
        const left = textIdentityById.get(message.id)!
        const right = textIdentityById.get(currentId)!
        if (left.startsWith(RAW_REPLAY_TEXT_PREFIX) || right.startsWith(RAW_REPLAY_TEXT_PREFIX)) {
            if (left !== right) continue
        } else if (message.role !== 'assistant' && left.trim() !== right.trim()) continue
        // A removal by ID would also erase every copy of the alias.
        if (repeatedIds.has(message.id)) return null
        legacyCanonicalAliases.add(message.id)
    }
    return { textIdentityById, legacyCanonicalAliases }
}

export function findAssistantMessageReplayDuplicateIds(messages: readonly ReplayMessage[]): string[] {
    if (!messages.some(isCanonicalProjectedMessage)) return []
    const identities = replayIdentities(messages)
    if (!identities) return []
    const { textIdentityById, legacyCanonicalAliases } = identities
    if (messages.every(isCanonicalProjectedMessage)) return [...legacyCanonicalAliases]
    const userPairs = messages.some(isOptimisticUser)
        ? matchUserReplays(messages, textIdentityById, legacyCanonicalAliases)
        : new Map<string, ReplayMessage>()
    const duplicateIds = [...legacyCanonicalAliases, ...Array.from(userPairs.values(), message => message.id)]
    const responses = messages.filter(message => message.role !== 'user' && !legacyCanonicalAliases.has(message.id))
        .map(message => ({ message, at: Date.parse(message.createdAt) }))
    const index = indexReplayCandidates(responses.filter(row => isCanonicalProjectedMessage(row.message)), textIdentityById)
    if (!index.size) return duplicateIds
    // Match against the surviving user rows, so reading the result again
    // cannot open a new gap when a local send was just acknowledged.
    const boundaries: TimedMessage[] = []
    const pending: TimedMessage[] = []
    const paired = new Set(duplicateIds)
    for (const message of messages) {
        if (message.role !== 'user' || paired.has(message.id)) continue
        const at = Date.parse(message.createdAt)
        if (!Number.isFinite(at)) return duplicateIds
        boundaries.push({ message, at })
        if (!isCanonicalProjectedMessage(message)) pending.push({ message, at })
    }
    boundaries.sort(timeOrder)
    pending.sort(timeOrder)
    // One projected reply cannot account for multiple distinct local replies.
    // Resolve competing claims together so a second pass cannot consume more.
    const owners = new Map<string, string | null>()
    for (const { message, at } of responses) {
        if (isCanonicalProjectedMessage(message) || !Number.isFinite(at)) continue
        const matches = index.get(replayKey(message, textIdentityById.get(message.id)))
        if (!matches) continue
        // At most one neighbor on either side of the local timestamp. Never
        // search through intervening turns for a more convenient text match.
        const cursor = lowerBound(matches, at)
        for (const match of [matches[cursor], matches[cursor - 1]]) {
            if (!match || Math.abs(match.at - at) > ASSISTANT_REPLAY_WINDOW_MS) continue
            if (!areReplayTurnsCompatible(message, match.message)) continue
            if ((message.phase === 'commentary') !== (match.message.phase === 'commentary')) continue
            const first = Math.min(at, match.at)
            const last = Math.max(at, match.at)
            const pos = lowerBound(boundaries, first)
            const boundary = boundaries[pos]
            const before = pending[lowerBound(pending, first - USER_REPLAY_WINDOW_MS)]
            const unresolved = before && before.at <= last
            if (!!message.streaming !== !!match.message.streaming) {
                // On reconnect an inactive cache can hold the completed prefix of
                // a stream with the exact same creation time. Coalesce that prefix
                // before the next delta, without erasing a pending send's boundary.
                if (!match.message.streaming || at !== match.at || unresolved) continue
            }
            // The cursor sits at the first or the last matching row for the
            // timestamp. Both ends of a tie must refer to the same identity.
            const firstTied = matches[lowerBound(matches, match.at)]
            const lastTied = matches[lowerBound(matches, match.at + 1) - 1]
            if (firstTied?.message.id !== lastTied?.message.id) continue
            // A remapped response can be the only evidence separating two
            // unresolved same-text prompts, even at an identical timestamp.
            if (unresolved && message.turnId !== match.message.turnId) continue
            if (boundary && boundary.at <= last) {
                if (unresolved && first !== last) continue
                const sameTurn = message.turnId && message.turnId === match.message.turnId && message.turnId === boundary.message.turnId
                const sentAt = Date.parse(userPairs.get(boundary.message.id)?.createdAt || '')
                if (!sameTurn || (boundaries[pos + 1]?.at ?? Infinity) <= last) continue
                if (boundary.at !== first && boundary.at !== last && sentAt !== first && sentAt !== last) continue
            }
            const key = match.message.id
            owners.set(key, owners.has(key) ? null : message.id)
            break
        }
    }
    for (const id of owners.values()) if (id) duplicateIds.push(id)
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
    if (!existing.some(isOptimisticUser)) return canonical.slice()
    const entries = [...existing, ...canonical]
    const identities = replayIdentities(entries)
    if (!identities) return canonical.slice()
    const pairs = matchUserReplays(entries, identities.textIdentityById, identities.legacyCanonicalAliases)
    return canonical.map(message => {
        const original = pairs.get(message.id)
        return original && Date.parse(original.createdAt) < Date.parse(message.createdAt)
            ? { ...message, createdAt: original.createdAt } : message
    })
}
