package ai.offgrid.ogai.speech

import ai.offgrid.ogai.phone.SafePromise
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Base64
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.io.IOException
import java.util.Locale
import java.util.UUID

/**
 * The phone's own voice and speech recognition.
 *
 * Only what runs on the phone is offered: a voice that needs the network is left out, and recognition uses the
 * on-device recognizer, never the one that may send audio to a server.
 */
class SpeechModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    private class Making(val file: File, val promise: SafePromise)

    private val main = Handler(Looper.getMainLooper())
    private val recognition by lazy { OnDeviceRecognition(reactContext) }

    // Main thread only.
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val waiting = mutableListOf<(TextToSpeech?) -> Unit>()
    private val making = mutableMapOf<String, Making>()

    override fun getName(): String = NAME

    /** Run [use] on the main thread with the phone's voice engine, or null when it has none. */
    private fun withTts(use: (TextToSpeech?) -> Unit) = main.post {
        if (ttsReady) return@post use(tts)
        waiting.add(use)
        if (tts != null) return@post
        tts = TextToSpeech(reactContext) { status -> main.post { onTtsStarted(status) } }
    }

    private fun onTtsStarted(status: Int) {
        val engine = tts.takeIf { status == TextToSpeech.SUCCESS }
        if (engine == null) {
            // Not kept: a person can install or enable a voice engine and try again.
            Log.w(NAME, "No text-to-speech engine started (status=$status)")
            tts?.shutdown()
            tts = null
        } else {
            ttsReady = true
            engine.setOnUtteranceProgressListener(progress)
        }
        val ready = waiting.toList()
        waiting.clear()
        ready.forEach { it(engine) }
    }

    private val progress = object : UtteranceProgressListener() {
        override fun onStart(id: String) = Unit
        override fun onDone(id: String) = settle(id, null)
        override fun onStop(id: String, interrupted: Boolean) = settle(id, "The voice was stopped")

        @Deprecated("Replaced by onError(id, code), which older engines never call")
        override fun onError(id: String) = settle(id, "The phone's voice failed")
        override fun onError(id: String, code: Int) = settle(id, "The phone's voice failed (code $code)")
    }

    private fun settle(id: String, failure: String?) {
        main.post { finish(making.remove(id) ?: return@post, failure) }
    }

    private fun finish(made: Making, failure: String?) {
        try {
            if (failure != null) return made.promise.reject("voice", failure)
            val wav = WavFile.read(made.file)
            made.promise.resolve(
                Arguments.createMap().apply {
                    putString("audio", Base64.encodeToString(wav.mono(), Base64.NO_WRAP))
                    putInt("sampleRate", wav.sampleRate)
                },
            )
        } catch (error: IOException) {
            made.promise.reject("voice", "The phone's voice made no sound", error)
        } finally {
            made.file.delete()
        }
    }

    private fun offlineVoices(engine: TextToSpeech): List<Voice> = try {
        engine.voices.orEmpty().filter {
            !it.isNetworkConnectionRequired &&
                TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()
        }
    } catch (error: RuntimeException) {
        // Some vendors' engines throw here instead of answering.
        Log.w(NAME, "The voice engine could not list its voices", error)
        emptyList()
    }

    private fun preferred(engine: TextToSpeech): String? = runCatching { engine.defaultVoice?.name }.getOrNull()

    @ReactMethod
    fun voices(rawPromise: Promise) {
        val promise = SafePromise(rawPromise, NAME)
        withTts { engine ->
            val list = Arguments.createArray()
            if (engine != null) {
                val preferred = preferred(engine)
                offlineVoices(engine).sortedBy { it.name }.forEach { voice ->
                    list.pushMap(
                        Arguments.createMap().apply {
                            putString("id", voice.name)
                            putString("language", voice.locale.toLanguageTag())
                            putString("languageLabel", voice.locale.getDisplayName(Locale.getDefault()))
                            putBoolean("isDefault", voice.name == preferred)
                        },
                    )
                }
            }
            promise.resolve(list)
        }
    }

    /** [text] as 16-bit samples, one channel, in base64. */
    @ReactMethod
    fun synthesize(text: String, voiceId: String?, speed: Double, rawPromise: Promise) {
        val promise = SafePromise(rawPromise, NAME)
        withTts { engine ->
            if (engine == null) return@withTts promise.reject("voice", "This phone has no voice engine")
            // Only ever a voice that works offline: the engine's current one may send the text away.
            val offline = offlineVoices(engine)
            val preferred = preferred(engine)
            val voice = offline.firstOrNull { it.name == voiceId }
                ?: offline.firstOrNull { it.name == preferred }
                ?: offline.firstOrNull()
            if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) {
                return@withTts promise.reject("voice", "This phone has no voice that works offline")
            }
            engine.setSpeechRate(speed.toFloat())
            val id = UUID.randomUUID().toString()
            val file = File(reactContext.cacheDir, "ogai-voice-$id.wav")
            making[id] = Making(file, promise)
            if (engine.synthesizeToFile(text, Bundle(), file, id) != TextToSpeech.SUCCESS) {
                settle(id, "The phone's voice refused this text")
            }
        }
    }

    @ReactMethod
    fun stop() {
        main.post { if (ttsReady) tts?.stop() }
    }

    @ReactMethod
    fun canRecognize(promise: Promise) {
        promise.resolve(recognition.isAvailable())
    }

    @ReactMethod
    fun transcribe(path: String, language: String, rawPromise: Promise) {
        val promise = SafePromise(rawPromise, NAME)
        main.post { recognition.transcribe(path, language, promise) }
    }

    override fun invalidate() {
        main.post {
            tts?.shutdown()
            tts = null
            ttsReady = false
            making.values.forEach { it.file.delete() }
            making.clear()
        }
        super.invalidate()
    }

    companion object {
        const val NAME = "OgaiSpeech"
    }
}
