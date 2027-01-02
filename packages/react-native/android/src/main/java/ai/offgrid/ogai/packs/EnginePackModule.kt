package ai.offgrid.ogai.packs

import android.content.Intent
import ai.offgrid.ogai.BuildConfig
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.rnllama.RNLlama
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * The engine-pack store for JS (src/updates): what this launch loaded, install a verified pack on trial, accept or
 * reject it, and relaunch so a rejected pack leaves the process.
 */
class EnginePackModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    private val worker = Executors.newSingleThreadExecutor()

    override fun getName(): String = "OgaiEnginePack"

    private companion object {
        val launchCounted = AtomicBoolean(false)
    }

    private val store get() = EnginePacks.store(reactApplicationContext)

    /** The app's own version, like 0.0.137: a pack can name the oldest app it is for. */
    private fun appVersion(): String =
        reactApplicationContext.run { packageManager.getPackageInfo(packageName, 0).versionName.orEmpty() }

    override fun invalidate() {
        worker.shutdown()
        super.invalidate()
    }

    private fun answer(promise: Promise, code: String, work: () -> Any?) = worker.execute {
        try {
            promise.resolve(work())
        } catch (e: Exception) {
            promise.reject(code, e.message, e)
        }
    }

    @ReactMethod
    fun getStatus(promise: Promise) = answer(promise, "ENGINE_PACK_STATUS") {
        val choice = EnginePacks.choice
        // JS is running, so this launch will load and test the pack: count it, once per process.
        val trialId = choice?.packId?.takeIf { choice.trial }
        if (trialId != null && launchCounted.compareAndSet(false, true)) store.countTrialLaunch(trialId)
        val app = EnginePacks.appBuild()
        Arguments.createMap().apply {
            putBoolean("allowed", EnginePacks.allowed)
            putString("bootPackId", choice?.packId)
            putBoolean("trial", choice?.trial ?: false)
            if (choice?.llamaBuild != null) putInt("llamaBuild", choice.llamaBuild) else putNull("llamaBuild")
            putString("engineVersion", choice?.engineVersion)
            putString("bundledVersion", BuildConfig.LLAMA_ENGINE_VERSION)
            // "pack" or "bundled" once llama.rn has loaded its libraries; null before.
            putString("source", RNLlama.getNativeLibrarySource())
            putString("error", RNLlama.getEnginePackError())
            putString("reactNative", app.reactNative)
            putString("bridge", app.bridge)
            putString("appVersion", appVersion())
            putArray("abis", Arguments.fromList(app.abis))
            putString("state", store.snapshot().toString())
        }
    }

    /** `zip` is the pack as it was downloaded; `entryJson` is its signed manifest entry. */
    @ReactMethod
    fun install(zip: String, entryJson: String, promise: Promise) = answer(promise, "ENGINE_PACK_INSTALL") {
        store.installZip(File(zip), JSONObject(entryJson), EnginePacks.appBuild())
    }

    @ReactMethod
    fun accept(id: String, promise: Promise) = answer(promise, "ENGINE_PACK_ACCEPT") { store.accept(id); null }

    @ReactMethod
    fun keepOnTrial(id: String, promise: Promise) = answer(promise, "ENGINE_PACK_KEEP") { store.keepOnTrial(id); null }

    @ReactMethod
    fun reject(id: String, reason: String, promise: Promise) =
        answer(promise, "ENGINE_PACK_REJECT") { store.reject(id, reason); null }

    /** Remember when JS last looked for a newer pack, in milliseconds. */
    @ReactMethod
    fun noteCheck(at: Double, promise: Promise) = answer(promise, "ENGINE_PACK_NOTE") { store.noteCheck(at.toLong()); null }

    /** A loaded library cannot be unloaded, so a rejected pack leaves only with the process. */
    @ReactMethod
    fun relaunch() {
        val context = reactApplicationContext
        val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        (context.currentActivity ?: context).startActivity(intent)
        Runtime.getRuntime().exit(0)
    }
}
