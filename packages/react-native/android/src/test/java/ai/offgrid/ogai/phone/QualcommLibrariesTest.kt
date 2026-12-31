package ai.offgrid.ogai.phone

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.content.res.AssetManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Which folder the NPU's libraries load from. The assets are read from a real package file. */
@Suppress("kotlin:S100") // Backtick test names are idiomatic Kotlin
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class QualcommLibrariesTest {
    private val app: Context = RuntimeEnvironment.getApplication()

    private fun carrying(vararg files: Pair<String, String>): Context {
        val apk = File.createTempFile("app", ".apk", app.cacheDir)
        ZipOutputStream(apk.outputStream()).use { zip ->
            files.forEach { (name, text) ->
                zip.putNextEntry(ZipEntry("assets/qnnlibs/$name"))
                zip.write(text.toByteArray())
                zip.closeEntry()
            }
        }
        val assets = AssetManager::class.java.getDeclaredConstructor().newInstance()
        AssetManager::class.java.getMethod("addAssetPath", String::class.java).invoke(assets, apk.path)
        return object : ContextWrapper(app) {
            override fun getAssets(): AssetManager = assets
        }
    }

    @Test
    fun `an app without its own uses the ones built in`() {
        app.applicationInfo.nativeLibraryDir = "/data/app/ours/lib/arm64" // Android sets it as it installs an app.
        assertEquals(File("/data/app/ours/lib/arm64"), QualcommLibraries.folder(app))
    }

    @Test
    fun `an app's own are unpacked, and a changed one replaces the old`() {
        val folder = QualcommLibraries.folder(carrying("libQnnHtp.so" to "first", "libQnnHtpV73.so" to "chip"))
        assertEquals(File(app.filesDir, "runtime_libs"), folder)
        assertEquals("chip", File(folder, "libQnnHtpV73.so").readText())
        assertTrue(File(folder, "libQnnHtp.so").canExecute())
        QualcommLibraries.folder(carrying("libQnnHtp.so" to "a newer one"))
        assertEquals("a newer one", File(folder, "libQnnHtp.so").readText())
    }
}
