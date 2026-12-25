package dev.kaleve.monet.core

import org.junit.Assert.*
import org.junit.Test

class PhoneCleanupTest {
    private fun row(id: Long, size: Long = 1) = Local(id,size,1,false,10,"Camera","$id.jpg",1)
    private fun candidate(local: Local) = local to Seen(local.id,local.size,local.modified,"sha${local.id}",true,1,false)

    @Test fun onlyOfferMatchingOriginalsAndUseTheSecondDeviceByDefault() {
        val locals = (1L..5).map { row(it) }
        val checked = reviewPhone(locals.map(::candidate),
            server = { PhotoReceipts(setOf("sha1","sha2","sha3","sha4"),setOf("sha1","sha5")) },
            hash = { when (it.id) {
                3L -> "changed"
                4L -> null
                else -> "sha${it.id}"
            } })
        assertEquals(5,checked.examined)
        assertEquals(listOf(1L),checked.selected(false).map { it.id })
        assertEquals(listOf(1L,2L),checked.selected(true).map { it.id })
    }

    @Test fun smallBatchesLimitReadsAndLargeVideosTravelAlone() {
        val mib = 1L shl 20
        val locals = (1L..65L).map { row(it) } + listOf(row(66,128*mib),row(67,200*mib),row(68))
        val requests = mutableListOf<Int>()
        val checked = reviewPhone(locals.map(::candidate),
            server = { ids -> requests += ids.size; PhotoReceipts(ids.toSet(),emptySet()) },
            hash = { "sha${it.id}" })
        assertEquals(listOf(64,1,1,1,1),requests)
        assertEquals(locals,checked.files)
        assertTrue(checked.selected(false).isEmpty())
    }

    @Test fun lostServerOrDeviceCopiesInvalidateAnOpenReviewWithoutSubstitution() {
        val rows = listOf(row(1),row(2)).map(::candidate)
        val both = PhotoReceipts(setOf("sha1","sha2"),setOf("sha1"))
        val hash: (Local) -> String = { "sha${it.id}" }
        val checked = reviewPhone(rows,{ both },hash)
        val moved = both.copy(secondary=setOf("sha2"))
        assertNull(checked.confirm(false,{ moved },hash))
        assertNull(checked.confirm(true,{ both.copy(verified=setOf("sha1")) },hash))
        assertNull(checked.confirm(true,{ both },{ "changed" }))
        assertEquals(listOf(row(1)),checked.confirm(false,{ both },hash))
        assertNull(checked.confirm(true,{ moved },hash))
        assertEquals(listOf(row(1),row(2)),checked.confirm(true,{ both },hash))
    }
}
