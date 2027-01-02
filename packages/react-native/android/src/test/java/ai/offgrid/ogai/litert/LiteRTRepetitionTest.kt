package ai.offgrid.ogai.litert

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LiteRTRepetitionTest {
    @Test
    fun `the person's penalty reaches the GPU and the CPU`() {
        for (backend in listOf("gpu", "cpu")) assertEquals(1.1f, LiteRTRepetition.of(1.1, backend))
    }

    @Test
    fun `one is off, and an NPU gets none`() {
        assertNull(LiteRTRepetition.of(1.0, "gpu"))
        assertNull(LiteRTRepetition.of(1.1, "npu"))
    }
}
