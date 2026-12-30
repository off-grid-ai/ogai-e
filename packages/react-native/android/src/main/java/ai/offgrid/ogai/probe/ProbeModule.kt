package ai.offgrid.ogai.probe

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.RemoteException
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.rnllama.RNLlama
import java.io.File

/** Asks ProbeService to try a chip. A try that crashes resolves with {"crashed":true}; the app carries on. */
class ProbeModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val main = Handler(Looper.getMainLooper())
    private var current: Try? = null

    override fun getName() = "OgaiProbe"

    @ReactMethod
    fun run(options: ReadableMap, promise: Promise) {
        val core = RNLlama.loadedCore(context)
        if (core == null) {
            promise.resolve("""{"error":"the engine did not load"}""")
            return
        }
        val ask = Bundle().apply {
            putString("core", coreFile(core))
            putString("adspPath", android.system.Os.getenv("ADSP_LIBRARY_PATH"))
            putString("params", options.getString("params"))
            putStringArray("prompts", strings(options.getArray("prompts")))
            putInt("freshReads", options.getInt("freshReads"))
            putInt("top", options.getInt("top"))
        }
        main.post {
            current?.end("""{"error":"another try started"}""")
            current = Try(ask, promise).also { it.start() }
        }
    }

    /** Ends the try that runs now, however stuck its chip is: its process goes. */
    @ReactMethod
    fun stop() {
        main.post { current?.end("""{"error":"stopped"}""") }
    }

    override fun invalidate() {
        stop()
        super.invalidate()
    }

    /** The very file this process runs, which may be from an engine pack; its plain name when it sits inside the APK. */
    private fun coreFile(core: String): String {
        val file = "lib$core.so"
        val mapped = File("/proc/self/maps").useLines { lines -> lines.firstOrNull { it.endsWith("/$file") } }
        return mapped?.let { it.substring(it.indexOf('/')) } ?: file
    }

    private fun strings(values: ReadableArray?): Array<String> =
        Array(values?.size() ?: 0) { values?.getString(it).orEmpty() }

    private inner class Try(private val ask: Bundle, private val promise: Promise) : ServiceConnection {
        private var done = false

        fun start() {
            val intent = Intent(context, ProbeService::class.java)
            if (!context.bindService(intent, this, Context.BIND_AUTO_CREATE or Context.BIND_IMPORTANT)) {
                end("""{"error":"the test could not start"}""")
            }
        }

        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            if (done) return
            val message = Message.obtain()
            message.data = ask
            message.replyTo = Messenger(Handler(Looper.getMainLooper()) { answer ->
                end(answer.data.getString(ProbeService.RESULT).orEmpty())
                true
            })
            try {
                Messenger(binder).send(message)
            } catch (_: RemoteException) {
                end(CRASHED)
            }
        }

        // Only a process that died on its own gets here: end() lets go first.
        override fun onServiceDisconnected(name: ComponentName?) = end(CRASHED)

        override fun onBindingDied(name: ComponentName?) = end(CRASHED)

        fun end(result: String) {
            if (done) return
            done = true
            if (current === this) current = null
            context.unbindService(this)
            promise.resolve(result)
        }
    }

    private companion object {
        const val CRASHED = """{"crashed":true}"""
    }
}
