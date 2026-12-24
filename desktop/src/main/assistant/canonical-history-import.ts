import type { CanonicalAgentChatHistory } from './zyra-agent-server-worker'

// Avoid repeated projection of the same activity rows while looking for a
// prompt. Eight ordinary pages also bound degenerate runs with no user entry.
const CANONICAL_SINGLE_TURN_MAX_ENTRIES = 1_280

type WindowOptions = {
    before: string | null
    pageSize: number
    read: (before: string | null, limit: number) => Promise<CanonicalAgentChatHistory | null>
    isTurnBoundary: (entry: unknown, index: number, chat: CanonicalAgentChatHistory['chat']) => boolean
}

export async function readCanonicalImportWindow({ before, pageSize, read, isTurnBoundary }: WindowOptions) {
    const history = await read(before, pageSize)
    if (!history) return null
    const pages: unknown[][] = []
    let page = history
    let count = 0
    let requests = 0
    const seen = new Set<string>()
    if (before) seen.add(before)
    while (true) {
        const entries = page.entries || []
        const start = Math.max(0, Number(page.pageInfo?.startCursor) || 0)
        const cursor = page.pageInfo?.oldestCursor || null
        const hasOlder = page.pageInfo?.hasOlder === true
        if (hasOlder && (!cursor || seen.has(cursor))) throw new Error('Canonical history cursor did not advance.')
        pages.push(entries)
        count += entries.length
        requests++
        const candidate = page.pageInfo?.leadingTurn
        const leadingTurn = candidate && Number.isSafeInteger(candidate.entryIndex) && candidate.entryIndex >= 0
            && candidate.entryIndex < start && typeof candidate.sourceId === 'string' ? candidate : null
        // A known turn that cannot fit in this window can open from its
        // newest slice. The next page keeps the same identity and cursor.
        const oversized = leadingTurn && !before && requests === 1 && start + count - leadingTurn.entryIndex > CANONICAL_SINGLE_TURN_MAX_ENTRIES
        if (!hasOlder || !cursor || oversized || count >= CANONICAL_SINGLE_TURN_MAX_ENTRIES || requests >= 8
            || entries.some((entry, index) => isTurnBoundary(entry, start + index, history.chat))) {
            // Even an exceptionally long turn stays readable. Keep its precise
            // continuation for the next scroll instead of dropping the import.
            return { history, leadingTurn, entries: pages.length === 1 ? entries : pages.reverse().flat(), start, cursor, hasOlder }
        }
        seen.add(cursor)
        // When the server knows the boundary, reach it with one bounded
        // request. Older servers keep the incremental page fallback.
        const distance = leadingTurn ? start - (leadingTurn.entryIndex < pageSize ? 0 : leadingTurn.entryIndex) : pageSize * 2
        const older = await read(cursor, Math.min(distance, CANONICAL_SINGLE_TURN_MAX_ENTRIES - count))
        if (!older) throw new Error('Earlier canonical history is unavailable.')
        page = older
    }
}
