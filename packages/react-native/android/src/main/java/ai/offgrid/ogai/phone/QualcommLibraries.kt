package ai.offgrid.ogai.phone

import android.content.Context
import android.util.Log
import java.io.File
import java.io.IOException

/**
 * The folder with Qualcomm's NPU libraries. They come with this package, in the app's native library folder. An app
 * that brings its own keeps them in `assets/qnnlibs` (`ext.ogaiQualcommInApp = true`), and they are unpacked once.
 */
object QualcommLibraries {
    private const val TAG = "QualcommLibraries"
    private const val IN_APP = "qnnlibs"
    private const val UNPACKED = "runtime_libs"

    @Synchronized
    fun folder(context: Context): File {
        val names = context.assets.list(IN_APP).orEmpty()
        if (names.isEmpty()) return File(context.applicationInfo.nativeLibraryDir)
        val folder = File(context.filesDir, UNPACKED).apply { mkdirs() }
        try {
            names.forEach { unpack(context, "$IN_APP/$it", File(folder, it)) }
        } catch (error: IOException) {
            Log.w(TAG, "Qualcomm's libraries were not unpacked: ${error.message}")
        }
        return folder
    }

    private fun unpack(context: Context, asset: String, to: File) {
        val size = context.assets.open(asset).use { it.available().toLong() }
        if (to.length() != size) context.assets.open(asset).use { from -> to.outputStream().use { from.copyTo(it) } }
        to.setReadable(true, true)
        to.setExecutable(true, true)
    }
}
