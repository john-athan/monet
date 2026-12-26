package dev.kaleve.monet.core

import org.junit.Assert.*
import org.junit.Test

class HashStoreTest {
    private fun local(id: Long, size: Long = 10, mod: Long = 5, bucket: Long = 1) =
        Local(id, size, mod, false, bucket, "Camera", "IMG_$id.jpg", 0)

    @Test fun hitNeedsIdSizeAndDateToMatch() {
        val s = MemoryHashStore(); s.put(Seen(1, 10, 5, "aa", false, 0, false))
        assertNotNull(s.get(1, 10, 5)); assertNull(s.get(1, 11, 5)); assertNull(s.get(1, 10, 6)); assertNull(s.get(2, 10, 5))
    }

    @Test fun markOnServerKeepsFirstUploadTime() {
        val s = MemoryHashStore(); s.put(Seen(1, 10, 5, "aa", false, 0, false))
        s.markOnServer(1, 100); s.markOnServer(1, 200)
        assertEquals(100L, s.get(1, 10, 5)!!.uploadedAt); assertTrue(s.get(1, 10, 5)!!.onServer)
    }

    @Test fun existingInstallationsKeepTheirOriginalCameraAndScreenshotDefaults() {
        assertTrue(onByDefault("Camera")); assertTrue(onByDefault("Screenshots"))
        for (b in listOf("WhatsApp Images", "Download", "Pictures", "")) assertFalse(b, onByDefault(b))
    }

    @Test fun newPairingRespectsExplicitChoiceAndCleanupSkipsDisabledFolders() {
        val selected = setOf("Camera")
        assertTrue(onByDefault("Camera", false, selected))
        assertFalse(onByDefault("Screenshots", false, selected))
        assertFalse(onByDefault("Camera", false, emptySet()))
        assertFalse(onByDefault("Camera", true, selected))
        val s = MemoryHashStore()
        for (i in 1L..2L) s.put(Seen(i, 10, 5, "a$i", true, 1, false))
        val files = listOf(local(1), local(2, bucket = 9))
        assertEquals(listOf(1L), confirmed(files, s, setOf(1L)).map { it.first.id })
        assertTrue(confirmed(files, s, emptySet()).isEmpty())
    }

    @Test fun pairingAgainNeedsFreshFolderConsentEvenForANewCameraBucket() {
        for (b in listOf("Camera", "Screenshots", "Pictures")) assertFalse(b, onByDefault(b, pairedAgain = true))
    }

    @Test fun anEnabledPhotoFolderCanStillBeDisabledAfterRemovingItsLastOriginal() {
        val saved = mapOf(1L to "Camera", 3L to "Pictures")
        val empty = photoFolders(emptyList(), saved) { id, _ -> id == 1L }
        assertEquals(listOf(Folder(1, "Camera", 0, 0, true)), empty)
        val back = listOf(local(1), local(2).copy(video = true))
        assertEquals(listOf(Folder(1, "Camera", 1, 1, false)), photoFolders(back, saved) { _, _ -> false })
        assertTrue(photoFolders(emptyList(), emptyMap()) { _, _ -> true }.isEmpty())
    }

    @Test fun pendingIsEnabledFoldersNotYetOnServer() {
        val s = MemoryHashStore()
        s.put(Seen(1, 10, 5, "aa", true, 1, false))
        val locals = listOf(local(1), local(2), local(3, bucket = 9))
        assertEquals(listOf(2L), pending(locals, setOf(1L), s).map { it.id })
    }

    @Test fun editedPhotoIsPendingAgain() {
        val s = MemoryHashStore(); s.put(Seen(1, 10, 5, "aa", true, 1, false))
        assertEquals(listOf(1L), pending(listOf(local(1, mod = 6)), setOf(1L), s).map { it.id })
    }

    @Test fun confirmedOnlyWhenStoreMatchesCurrentRow() {
        val s = MemoryHashStore()
        s.put(Seen(1, 10, 5, "aa", true, 1, false)); s.put(Seen(2, 10, 5, "bb", false, 0, false)); s.put(Seen(3, 10, 5, "cc", true, 1, false))
        val c = confirmed(listOf(local(1), local(2), local(3, size = 99)), s, setOf(1L))
        assertEquals(listOf(1L), c.map { it.first.id }); assertEquals("aa", c[0].second.sha256)
    }

    @Test fun aPhotoTheServerLostIsPendingAgain() {
        val s = MemoryHashStore()
        s.put(Seen(1, 10, 5, "aa", true, 7, false)); s.put(Seen(2, 10, 5, "bb", true, 7, false)); s.put(Seen(3, 10, 5, "cc", true, 7, false))
        val locals = listOf(local(1), local(2), local(3, bucket = 9))
        val asked = mutableListOf<String>()
        assertEquals(1, recheck(locals, setOf(1L), s) { asked += it; setOf("bb", "cc") })
        assertEquals(listOf("aa", "bb"), asked)  // a folder that is off is not asked about
        assertEquals(listOf(2L), pending(locals, setOf(1L), s).map { it.id })
    }

    @Test fun manyPhotosAreAskedAboutInParts() {
        val s = MemoryHashStore()
        val locals = (1L..2500L).map { s.put(Seen(it, 10, 5, "h$it", true, 7, false)); local(it) }
        val sizes = mutableListOf<Int>()
        assertEquals(0, recheck(locals, setOf(1L), s) { sizes += it.size; emptySet() })
        assertEquals(listOf(1000, 1000, 500), sizes)
    }

    @Test fun removeForgets() {
        val s = MemoryHashStore(); s.put(Seen(1, 10, 5, "aa", true, 1, false)); s.remove(listOf(1L))
        assertTrue(s.all().isEmpty())
    }
}
