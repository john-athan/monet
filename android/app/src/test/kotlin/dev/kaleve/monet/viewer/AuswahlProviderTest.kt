package dev.kaleve.monet.viewer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

class AuswahlProviderTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun root() = tmp.newFolder("cache", "auswahl").also { File(it, "a").mkdirs(); File(it, "a/Auswahl.txt").writeText("x") }

    @Test fun `names a shared file`() {
        val root = root()
        assertEquals(File(root, "a/Auswahl.txt").canonicalFile, AuswahlProvider.shared(root, listOf("auswahl", "a", "Auswahl.txt")))
    }

    @Test fun `never leaves the folder`() {
        val root = root()
        File(root.parentFile, "secret").writeText("token")
        for (path in listOf(
            listOf("auswahl", "..", "secret"), listOf("auswahl", "a", "..", "..", "secret"), listOf("auswahl", "a/../../secret"),
            listOf("auswahl", ".", "a", "Auswahl.txt"), listOf("auswahl", "", "secret"), listOf("secret"), listOf("..", "secret"),
            listOf("auswahl"), listOf("auswahl", "a"), listOf("auswahl", "a", "missing"), listOf("auswahl", "a\u0000"),
            listOf("other", "a", "Auswahl.txt"), emptyList(),
        )) assertNull(path.toString(), AuswahlProvider.shared(root, path))
    }

    @Test fun `a link out of the folder names nothing`() {
        val root = root()
        val secret = File(root.parentFile, "secret").apply { writeText("token") }
        Files.createSymbolicLink(File(root, "a/link").toPath(), secret.toPath())
        assertNull(AuswahlProvider.shared(root, listOf("auswahl", "a", "link")))
    }

    // the apk kit fills ${applicationId} only in overlay manifests: here it stayed as written, and no app could open the file
    @Test fun `the manifest registers the authority that uriFor names`() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue("android:authorities=\"dev.kaleve.monet.auswahl\"" in manifest)
        assertFalse("a placeholder in the manifest", "\${" in manifest)
    }
}
