package ai.offgrid.ogai.packs

import android.content.Context
import android.os.Build
import android.util.Log
import ai.offgrid.ogai.BuildConfig
import com.facebook.react.modules.systeminfo.ReactNativeVersion
import com.rnllama.RNLlama
import java.io.File
import kotlin.concurrent.thread

/**
 * Lets an Android app run a newer llama.cpp that arrived without an app update (src/updates). Call [apply] in
 * Application.onCreate, before React Native: it picks the engine pack this launch loads and hands its folder to
 * llama.rn, which loads it in place of the bundled libraries, and falls back to them itself when the pack does not
 * load. Whatever goes wrong here, the bundled engine loads.
 */
object EnginePacks {
    private const val TAG = "OgaiEnginePack"

    @Volatile
    internal var choice: EnginePackStore.BootChoice? = null
        private set

    /** False when this install takes new engines only with the app itself, so JS offers no update either. */
    @Volatile
    internal var allowed = true
        private set

    // The folder name is where phones already keep their packs.
    internal fun store(context: Context) = EnginePackStore(File(context.filesDir, "engine-packs"))

    /** What a pack must match in this build: the exact React Native its JNI libraries need, and llama.rn's bridge. */
    internal fun appBuild(): EnginePackStore.AppBuild {
        val v = ReactNativeVersion.VERSION
        val reactNative = "${v["major"]}.${v["minor"]}.${v["patch"]}"
        return EnginePackStore.AppBuild(reactNative, BuildConfig.LLAMA_ENGINE_BRIDGE, Build.SUPPORTED_64_BIT_ABIS.toList())
    }

    /**
     * Pass `allowed = false` where a store's rules keep an app from loading code it did not ship (Google Play). The
     * bundled engine then loads, src/updates neither checks nor downloads, and a pack left by an earlier version is deleted.
     */
    @JvmStatic
    @JvmOverloads
    fun apply(context: Context, allowed: Boolean = true) {
        this.allowed = allowed
        if (!allowed) {
            // Nothing in this process is given a pack, so none is in use. Beside the launch, which waits for nothing here.
            thread(name = "ogai-engine-packs") {
                try {
                    store(context).removeAll()
                } catch (e: Exception) {
                    Log.w(TAG, "An unused engine pack could not be deleted; the next launch tries again", e)
                }
            }
            return
        }
        try {
            val chosen = store(context).chooseAtBoot(appBuild())
            choice = chosen
            chosen.dropped.forEach { Log.w(TAG, "Dropped engine pack $it") }
            if (chosen.dir != null) {
                Log.i(TAG, "Loading engine pack ${chosen.packId} (trial=${chosen.trial})")
                RNLlama.setEnginePackDir(chosen.dir)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Engine pack boot failed; the bundled engine loads", e)
        }
    }
}
