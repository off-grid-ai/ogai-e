package ai.offgrid.ogai.litert

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * Tests for LiteRTModule.resolveEngineCacheDir — the persistent directory that lets
 * LiteRT-LM reuse compiled GPU programs instead of compiling them on every load (the
 * libGLESv2_adreno / eglSwapBuffers ANR during nativeCreateEngine).
 */
@Suppress("kotlin:S100") // Backtick test names are idiomatic Kotlin
class LiteRTEngineCacheDirTest {

    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun `creates a writable cache directory under the base dir`() {
        val base = tmp.newFolder("cache")

        val path = LiteRTModule.resolveEngineCacheDir(base)

        val dir = File(base, LiteRTModule.ENGINE_CACHE_DIR_NAME)
        assertEquals(dir.absolutePath, path)
        assertTrue("cache dir must exist for the native engine", dir.isDirectory)
        assertTrue("cache dir must be writable for the native engine", dir.canWrite())
    }

    @Test
    fun `keeps the same directory and its contents across loads`() {
        val base = tmp.newFolder("cache")
        val first = LiteRTModule.resolveEngineCacheDir(base)
        val compiled = File(first!!, "program.bin").apply { writeText("compiled") }

        val second = LiteRTModule.resolveEngineCacheDir(base)

        assertEquals(first, second)
        assertEquals("compiled", compiled.readText())
    }

    @Test
    fun `creates the directory again after the OS clears the cache`() {
        val base = tmp.newFolder("cache")
        val first = File(LiteRTModule.resolveEngineCacheDir(base)!!)
        first.deleteRecursively()

        val second = LiteRTModule.resolveEngineCacheDir(base)

        assertEquals(first.absolutePath, second)
        assertTrue(first.isDirectory)
    }

    @Test
    fun `drops the programs compiled for 16-bit maths`() {
        val base = tmp.newFolder("cache")
        val old = File(base, LiteRTModule.OLD_ENGINE_CACHE_DIR_NAME).apply { mkdirs() }
        File(old, "program.bin").writeText("compiled")

        LiteRTModule.resolveEngineCacheDir(base)

        assertTrue("the old programs must be gone", !old.exists())
    }

    @Test
    fun `a deleted model takes its own saved files and no other model's`() {
        val base = tmp.newFolder("cache")
        val dir = File(LiteRTModule.resolveEngineCacheDir(base)!!)
        val own = listOf(
            "gemma.litertlm_1798813157_613722264.xnnpack_cache",
            "gemma.litertlm_1_2_mldrift_weight_cache.bin",
            "gemma.litertlm_1_2_mldrift_program_cache.bin",
            "gemma.litertlm.vision_encoder_1_2_mldrift_weight_cache.bin",
        )
        val others = setOf(
            "gemma.litertlm_2.litertlm_1_2.xnnpack_cache",
            "gemma-big.litertlm_1_2.xnnpack_cache",
            "my-gemma.litertlm_1_2.xnnpack_cache",
        )
        (own + others).forEach { File(dir, it).writeText("saved") }

        LiteRTModule.forgetModelFiles(base, "/models/gemma.litertlm")

        assertEquals(others, dir.list()!!.toSet())
    }

    @Test
    fun `forgetting a model that saved nothing is fine`() {
        LiteRTModule.forgetModelFiles(tmp.newFolder("cache"), "/models/gemma.litertlm")
        LiteRTModule.forgetModelFiles(null, "/models/gemma.litertlm")
    }

    @Test
    fun `falls back to the engine default when there is no base dir`() {
        assertNull(LiteRTModule.resolveEngineCacheDir(null))
    }

    @Test
    fun `falls back to the engine default when the directory cannot be created`() {
        // A regular file where the base dir should be: mkdirs cannot create a child.
        val notADir = tmp.newFile("not-a-dir")

        assertNull(LiteRTModule.resolveEngineCacheDir(notADir))
    }

    @Test
    fun `falls back to the engine default when the directory is not writable`() {
        val base = tmp.newFolder("cache")
        val dir = File(base, LiteRTModule.ENGINE_CACHE_DIR_NAME).apply { mkdirs() }
        dir.setWritable(false)
        try {
            assertNull(LiteRTModule.resolveEngineCacheDir(base))
        } finally {
            dir.setWritable(true)
        }
    }
}
