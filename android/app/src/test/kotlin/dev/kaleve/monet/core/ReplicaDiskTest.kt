package dev.kaleve.monet.core

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ReplicaDiskTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun reviewCountsProviderEntriesWithoutClaimingUnknownSizesOrAcceptingAmbiguousPaths() {
        val summary = PrivateReview("Aktuell")
        summary.add(listOf("Aktuell"),true,null)
        summary.add(listOf("Aktuell","leer"),true,null)
        summary.add(listOf("Aktuell",".privat"),false,5)
        summary.add(listOf("Aktuell","X"),false,0)
        summary.add(listOf("Aktuell","Rest"),false,null)
        assertEquals(2,summary.folders)
        assertEquals(3,summary.files)
        assertEquals(5L,summary.bytes)
        assertEquals(1,summary.unknown)
        assertEquals(1,summary.hidden)
        for (invalid in listOf(listOf("Aktuell","X"), listOf("Anders","X"), listOf("Aktuell",".."),
            listOf("Aktuell","a/b"), listOf("Aktuell","🍀".repeat(65)))) {
            assertThrows(BrokenReplica::class.java) { summary.add(invalid,false,5L) }
        }
        assertThrows(ReviewLimit::class.java) { summary.add(listOf("Aktuell","zu groß"),false,Long.MAX_VALUE) }
    }

    @Test fun offlineRecoveryChecksOnlySelectedEntriesAndKeepsBothLogicalNames() {
        val root = folder.newFolder()
        val disk = ReplicaDisk(root, 32, 0)
        val hash = replicaSha("test".toByteArray())
        val data = Piece(hash,4)
        disk.receive(data) { _, output -> output.write("test".toByteArray()) }
        val lost = Piece(replicaSha("other".toByteArray()),5)
        val rows = listOf(
            SavedEntry(listOf("A"),null,emptyList()),
            SavedEntry(listOf("A","leer"),null,emptyList()),
            SavedEntry(listOf("A","eins"),hash,listOf(data)),
            SavedEntry(listOf("A","zwei"),hash,listOf(data)),
            SavedEntry(listOf("AB","drei"),lost.sha256,listOf(lost)))
        assertEquals(4,rows.forRecovery("A").size)
        assertEquals(listOf(rows[2]),rows.forRecovery("A/eins"))
        for (invalid in listOf("","A/","A/ei","A/../AB","AB","A/eins/")) {
            assertThrows(BrokenReplica::class.java) { rows.forRecovery(invalid) }
        }
        assertEquals(ReplicaCheck(2, 1, listOf("AB/drei")),disk.checkLocal(rows.forRecovery(null)))
        assertEquals(ReplicaCheck(2, 0, emptyList()),disk.checkLocal(rows.forRecovery("A")))
        root.walkTopDown().first { it.name == hash }.writeText("jazz")
        assertEquals(ReplicaCheck(0, 2, listOf("A/eins","A/zwei")),disk.checkLocal(rows.forRecovery("A")))
        assertEquals(4L,disk.usage)
    }

    @Test fun aHistoricalGrantAcceptsOnlyTheExactPrivateSnapshot() {
        val digest=replicaSha("old".toByteArray())
        val selection="private:6f67d79a-27f0-47de-a7b5-027a01ad841b"
        assertTrue(matchesGrant(selection,selection,digest))
        assertTrue(matchesGrant("saved:$digest",selection,digest))
        assertFalse(matchesGrant("saved:$digest","library",digest))
        assertFalse(matchesGrant("saved:$digest",selection,replicaSha("new".toByteArray())))
        assertFalse(matchesGrant("saved:$digest","saved:$digest",digest))
        assertFalse(matchesGrant("library","library","bad"))
    }

    @Test fun resumesAndRepairsWithoutPublishingBrokenFiles() {
        val root = folder.newFolder()
        val data = "original".toByteArray()
        val item = Piece(replicaSha(data), data.size.toLong())
        val disk = ReplicaDisk(root, 1_000_000, reserve = 0)
        assertThrows(Exception::class.java) {
            disk.receive(item) { offset, out ->
                assertEquals(0L, offset)
                out.write(data, 0, 3)
                error("network lost")
            }
        }
        assertFalse(disk.has(item))
        disk.receive(item) { offset, out ->
            assertEquals(3L, offset)
            out.write(data, 3, data.size - 3)
        }
        assertTrue(disk.has(item))
        disk.receive(item) { _, _ -> fail("downloaded twice") }
        root.walkTopDown().first { it.name == item.sha256 }.writeText("damaged!")
        assertFalse(disk.has(item))
        disk.receive(item) { _, out -> out.write(data) }
        val dest = ByteArrayOutputStream()
        disk.assemble(listOf(item, item), replicaSha(data + data), dest)
        assertArrayEquals(data + data, dest.toByteArray())
        assertThrows(Exception::class.java) { disk.assemble(listOf(item), replicaSha(data + data), dest) }
        disk.assemble(emptyList(), replicaSha(byteArrayOf()), dest)
        assertFalse(validReplicaName(".."))
        assertFalse(validReplicaName("sub/f"))
        assertThrows(Exception::class.java) {
            ReplicaDisk(root, 1, reserve=0).receive(Piece(replicaSha("xx".toByteArray()),2)) { _, _ -> fail() }
        }
        assertTrue(disk.has(item))
    }

    @Test fun preflightCountsUniqueMissingBytesAndLeavesCapacityForSmallerSelections() {
        val root = folder.newFolder()
        val large = "large".toByteArray()
        val p = Piece(replicaSha(large),5)
        val q = Piece(replicaSha("q".toByteArray()),1)
        val disk = ReplicaDisk(root,7,reserve=0)
        val index = File(root,"indices/manifest")
        val manifest = "id".toByteArray()
        val hash = replicaSha(manifest)
        val error = assertThrows(ReplicaLimit::class.java) {
            disk.preflight(sequenceOf(p,p,q),index,manifest.size.toLong(),hash)
        }
        assertEquals(1L,error.shortfall)
        assertEquals(0L,disk.usage)
        disk.preflight(sequenceOf(p,p),index,2,hash)
        assertThrows(IOException::class.java) {
            disk.receive(p) { _,out ->
                out.write(large,0,3)
                throw IOException()
            }
        }
        assertEquals(3L,disk.usage)
        disk.preflight(sequenceOf(p,p),index,2,hash)
        disk.receive(p) { offset,out -> out.write(large,offset.toInt(),2) }
        disk.withIndex(index,hash,{ it.write(manifest) }) { staged ->
            assertArrayEquals(manifest,staged.readBytes())
            assertFalse(index.exists())
        }
        assertEquals(7L,disk.usage)
        disk.preflight(sequenceOf(p,p),index,2,hash)
        assertThrows(ReplicaLimit::class.java) { disk.preflight(sequenceOf(p,q),index,2,hash) }
        assertTrue(disk.has(p))
        assertArrayEquals(manifest,index.readBytes())
    }

    @Test fun anIndexIsPublishedOnlyAfterSuccessfulVerificationAndReusedWithoutASecondDownload() {
        val root = folder.newFolder()
        val disk = ReplicaDisk(root,32,reserve=0)
        val index = File(root,"indices/manifest.json")
        val data = "local complete index".toByteArray()
        val sha = replicaSha(data)
        assertThrows(BrokenReplica::class.java) {
            disk.withIndex(index,sha,{ it.write(data) }) { throw BrokenReplica() }
        }
        assertFalse(index.exists())
        assertEquals(0L,disk.usage)
        assertThrows(BrokenReplica::class.java) {
            disk.withIndex(index,sha,{ it.write(byteArrayOf(1)) }) { fail() }
        }
        assertThrows(ReplicaLimit::class.java) {
            disk.withIndex(index,sha,{ it.write(ByteArray(40)) }) { fail() }
        }
        assertEquals(0L,disk.usage)
        disk.withIndex(index,sha,{ it.write(data) }) { assertEquals(data.size.toLong(),disk.usage) }
        disk.withIndex(index,sha,{ fail() }) { assertEquals(index,it) }
        assertArrayEquals(data,index.readBytes())
        assertEquals(data.size.toLong(),disk.usage)
    }
}
