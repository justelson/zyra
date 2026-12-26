package dev.zyra.mobile.data

internal const val NON_DRAFT_LIMIT = 60
private const val BYTE_LIMIT = 24L * 1024 * 1024

// Read all counters inside the write transaction, after count-based pruning. The live
// database pages include the bodies plus indexes, outbox and slack, so they can prove
// a fit but never justify an eviction. No estimate survives a rollback or another writer.
internal inline fun enforceCacheBytes(
    pageSize: Long,
    pageCount: Long,
    freePages: () -> Long,
    bytes: () -> Long,
    evictOldest: () -> Int
) {
    if (pageSize > 0 && pageCount > 0) {
        val maxPages = BYTE_LIMIT / pageSize
        if (pageCount <= maxPages) return
        // SQLite can keep the file large after clearHistory or removeMachine.
        val free = freePages()
        if (free in 1L until pageCount && pageCount - free <= maxPages) return
    }
    while (bytes() > BYTE_LIMIT) {
        check(evictOldest() > 0) { "Draft storage is full. Send or clear older drafts before saving more." }
    }
}
