package dev.zyra.mobile

import dev.zyra.mobile.data.DraftHydration
import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class DraftHydrationTest {
    @Test fun delayedReadCannotReplaceTypingOrRestoreDeletedText() = runTest {
        val read = CompletableDeferred<String>()
        var revision = 4L; var text = ""
        val ticket = DraftHydration(revision)
        val restore = async { val saved = read.await(); ticket.restore(revision, text, saved) }
        revision++; text = "typing now"
        revision++; text = ""
        read.complete("yesterday's draft")
        assertEquals("", restore.await())
    }
    @Test fun newAndCanonicalChatsSkipTheAttachmentRead() = runTest {
        val ticket = DraftHydration(0)
        val reads = mutableListOf<String>()
        for (requested in listOf(null, "canonical")) {
            val saved = ticket.readAttachedDraft(requested, "canonical", 0) { reads += it; "stale" }
            assertEquals("new idea", ticket.restore(0, "new idea", saved))
            assertEquals("edited", ticket.restore(1, "edited", saved))
        }
        assertTrue(reads.isEmpty())
        assertEquals("restored", ticket.restore(0, "", "restored"))
    }
    @Test fun aliasRestorationReadsOnlyTheCanonicalDraftAndSkipsEditedText() = runTest {
        val ticket = DraftHydration(2)
        val reads = mutableListOf<String>()
        val saved = ticket.readAttachedDraft("alias", "canonical", 2) { reads += it; "canonical draft" }
        assertEquals("canonical draft", ticket.restore(2, "alias text", saved))
        assertEquals("edited", ticket.restore(3, "edited", saved))
        assertEquals("", ticket.restore(3, "", saved))
        assertNull(ticket.readAttachedDraft("alias", "canonical", 3) { reads += it; "stale" })
        assertEquals(listOf("canonical"), reads)
    }
    @Test fun missingCanonicalDraftClearsOnlyUneditedAliasText() = runTest {
        val ticket = DraftHydration(7)
        val saved = ticket.readAttachedDraft("alias", "canonical", 7) { null }
        assertEquals("", ticket.restore(7, "alias text", saved))
        assertEquals("typing", ticket.restore(8, "typing", saved))
    }
}
