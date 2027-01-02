package ai.offgrid.ogai.packs

import android.app.Application
import android.content.Context
import com.rnllama.RNLlama
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowBuild
import java.io.File

/** What a launch hands llama.rn, over the real store: the pack in use, or nothing where the store forbids packs. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class EnginePacksTest {
    @get:Rule val tmp = TemporaryFolder()

    private val context: Context get() = RuntimeEnvironment.getApplication()

    private fun folderGivenToLlama(): File? =
        RNLlama::class.java.getDeclaredField("enginePackDir").apply { isAccessible = true }.get(null) as File?

    private fun packInUse(): String {
        ShadowBuild.setSupported64BitAbis(arrayOf("arm64-v8a"))
        val staging = tmp.newFolder("staging")
        val core = File(staging, "librnllama.so").apply { writeText("core") }
        val jni = File(staging, "librnllama_jni.so").apply { writeText("jni") }
        val app = EnginePacks.appBuild()
        val entry = JSONObject()
            .put("engineVersion", "9.0.0")
            .put("llamaBuild", 99999)
            .put("reactNative", app.reactNative)
            .put("bridge", app.bridge)
            .put("abi", "arm64-v8a")
            .put("sha256", "ab".repeat(32))
            .put("files", JSONObject().put(core.name, EnginePackStore.sha256(core)).put(jni.name, EnginePackStore.sha256(jni)))
        val store = EnginePacks.store(context)
        return store.install(staging, entry, app).also(store::accept)
    }

    @Test
    fun `where packs are not allowed the bundled engine loads over a pack in use, and elsewhere the pack still does`() {
        val id = packInUse()

        EnginePacks.apply(context, allowed = false)
        assertFalse(EnginePacks.allowed)
        assertNull(EnginePacks.choice)
        assertNull(folderGivenToLlama())

        EnginePacks.apply(context)
        assertTrue(EnginePacks.allowed)
        assertEquals(id, EnginePacks.choice?.packId)
        assertEquals(EnginePacks.choice?.dir, folderGivenToLlama())
    }
}
