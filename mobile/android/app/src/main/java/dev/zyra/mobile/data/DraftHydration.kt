package dev.zyra.mobile.data

/** Disk restoration may finish after typing (including deleting the whole draft). */
class DraftHydration(private val openingRevision: Long) {
    fun restore(currentRevision: Long, current: String, saved: String?) =
        if (currentRevision == openingRevision && saved != null) saved else current

    /** Null keeps the current draft. A missing draft on a different canonical chat clears the alias text. */
    suspend fun readAttachedDraft(
        requestedId: String?, canonicalId: String, currentRevision: Long, read: suspend (String) -> String?
    ): String? {
        if (requestedId == null || requestedId == canonicalId || currentRevision != openingRevision) return null
        return read(canonicalId).orEmpty()
    }
}
