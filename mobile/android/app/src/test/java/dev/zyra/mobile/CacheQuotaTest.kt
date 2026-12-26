package dev.zyra.mobile

import dev.zyra.mobile.data.enforceCacheBytes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class CacheQuotaTest {
    private val limit = 24L * 1024 * 1024

    @Test fun ordinarySavesSkipBothTheFreelistAndBodyScans() {
        for (size in listOf(512L, 4096L, 16384L, 65536L)) {
            enforceCacheBytes(size, limit / size, { error("freelist") }, { error("scan") }, { error("eviction") })
        }
    }

    @Test fun clearingHistoryCanRestoreTheFastPathWithoutShrinkingTheFile() {
        val pages = limit / 4096
        enforceCacheBytes(4096, pages + 50, { 50 }, { error("scan") }, { error("eviction") })
        var scans = 0
        // A second handle reuses one free page. The outbox may account for the excess.
        enforceCacheBytes(4096, pages + 50, { 49 }, { scans++; limit }, { error("eviction") })
        assertEquals(1, scans)
    }

    @Test fun exactBytesAloneDecideWhenToStopEvicting() {
        var evictions = 0
        val values = listOf(limit + 5, limit + 1, limit)
        enforceCacheBytes(4096, limit / 4096 + 1, { 0 }, { values[evictions] }, { evictions++; 1 })
        assertEquals(2, evictions)
    }

    @Test fun draftOverflowAbortsAndNoEstimateSurvivesTheFailedWrite() {
        val pages = limit / 4096 + 1
        assertThrows(IllegalStateException::class.java) {
            enforceCacheBytes(4096, pages, { 0 }, { limit + 1 }, { 0 })
        }
        enforceCacheBytes(4096, pages - 1, { error("freelist") }, { error("scan") }, { error("eviction") })
        var scans = 0
        enforceCacheBytes(4096, pages, { 0 }, { scans++; limit - 1 }, { error("eviction") })
        assertEquals(1, scans)
    }

    @Test fun unusableOrVeryLargeCountersFallBackToExactBytes() {
        val invalid = listOf(
            Triple(0L, 1L, 0L), Triple(4096L, 0L, 0L), Triple(4096L, 8000L, 8000L),
            Triple(4096L, 8000L, -1L), Triple(65536L, Long.MAX_VALUE, 0L)
        )
        var scans = 0
        for ((size, pages, free) in invalid) {
            enforceCacheBytes(size, pages, { free }, { scans++; 0 }, { error("eviction") })
        }
        assertEquals(invalid.size, scans)
    }
}
