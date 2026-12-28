package co.getoffgridai.ogaie

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction

/**
 * OGAI-E for Android. One call runs a local model on the phone's fastest chip and tells you where it ran:
 *
 * ```
 * val reply = OGAIE.get(context).chat(model = File(path), messages = listOf(Message.user("Hi")))
 * reply.text          // the answer
 * reply.ranOn.device  // "opencl", "hexagon" or "cpu"
 * ```
 *
 * The router (the same TypeScript as every OGAI-E host, in QuickJS) orders the chips; llama.cpp runs the steps; a step
 * that fails before any output falls back to the next one, and [RanOn.fallbackFrom] says so.
 */
class OGAIE private constructor(
    private val context: Context,
) {
    companion object {
        /** The runtimes this library carries. The router plans only these; the rest show up in `rejected`. */
        val RUNTIMES = listOf("llama.cpp")
        private const val CONTEXT_TOKENS = 4096

        @Volatile private var instance: OGAIE? = null

        fun get(context: Context): OGAIE =
            instance ?: synchronized(this) {
                instance ?: OGAIE(context.applicationContext).also { instance = it }
            }
    }

    private val lock = Mutex()
    private val router: Router by lazy { Router.fromAssets(context) }
    private val demoted = mutableSetOf<Pair<String, String>>()

    private class Loaded(
        val key: String,
        val handle: Long,
        val backend: String,
    )

    private var loaded: Loaded? = null

    /** The llama.cpp build picked for this phone (rnllama_v8_2_dotprod_i8mm_hexagon_opencl...). */
    val build: String get() = NativeLoader.load(context)

    /** The chips llama.cpp sees, as it names them: [{"name":"HTP0","type":"gpu",...}, {"name":"GPUOpenCL",...}]. */
    fun devices(): String {
        NativeLoader.load(context)
        return Native.devices()
    }

    /** The phone as the router reads it, from what llama.cpp actually found. */
    val facts: PhoneFacts by lazy {
        val names = JSONArray(devices()).objects().map { it.getString("name") }
        PhoneFacts(
            os = "android",
            vendor = Soc.vendor(),
            hexagon = names.any { it.startsWith("HTP") },
            opencl = names.any { it.startsWith("GPUOpenCL") },
            vulkan = names.any { it.startsWith("Vulkan") }.takeIf { it },
        )
    }

    /** The plan alone: which chips, in what order, and what was left out. */
    fun plan(request: RouteRequest): RoutePlan = router.plan(request, facts, RUNTIMES, synchronized(demoted) { demoted.toList() })

    /**
     * One chat turn on the fastest chip that can take it.
     * @param model a GGUF file on the phone.
     * @param routing pin a chip or engine, or leave it empty and the router picks.
     * @param onToken each piece of the answer as it is written.
     */
    suspend fun chat(
        model: File,
        messages: List<Message>,
        maxTokens: Int = 256,
        temperature: Float = 0.7f,
        routing: Routing = Routing(),
        onToken: ((String) -> Unit)? = null,
    ): ChatReply =
        runSteps(RouteRequest("chat", model.name, routing), model, embeddings = false) { handle, plan ->
            val (text, usage) = run(handle, messages, maxTokens, temperature, onToken)
            val reply: (RanOn) -> ChatReply = { ranOn -> ChatReply(text, ranOn, usage, plan.rejected) }
            reply
        }

    sealed interface StreamEvent {
        data class Token(
            val text: String,
        ) : StreamEvent

        data class Done(
            val reply: ChatReply,
        ) : StreamEvent
    }

    /** Streams the answer as it is written; the last event carries ran_on and usage. */
    fun stream(
        model: File,
        messages: List<Message>,
        maxTokens: Int = 256,
        temperature: Float = 0.7f,
        routing: Routing = Routing(),
    ): Flow<StreamEvent> =
        callbackFlow {
            launch {
                val result = runCatching { chat(model, messages, maxTokens, temperature, routing) { trySend(StreamEvent.Token(it)) } }
                result.onSuccess { send(StreamEvent.Done(it)) }
                close(result.exceptionOrNull())
            }
            awaitClose()
        }

    /** An embedding vector for text, on the fastest chip that can take it. */
    suspend fun embed(
        model: File,
        text: String,
        routing: Routing = Routing(),
    ): EmbedReply =
        runSteps(RouteRequest("embed", model.name, routing), model, embeddings = true) { handle, _ ->
            val vector = beforeOutput { Native.embed(handle, text) }
            val reply: (RanOn) -> EmbedReply = { ranOn -> EmbedReply(vector, ranOn) }
            reply
        }

    /**
     * Tries each planned chip in order. [work] runs the model and returns how to build the reply once ran_on is known.
     * A chip that fails before any output is written down and the next one runs; nothing falls back silently.
     */
    private suspend fun <T> runSteps(
        request: RouteRequest,
        model: File,
        embeddings: Boolean,
        work: (Long, RoutePlan) -> (RanOn) -> T,
    ): T =
        withContext(Dispatchers.Default) {
            lock.withLock {
                val plan = plan(request)
                val tried = mutableListOf<Fallback>()
                for (step in plan.steps) {
                    try {
                        val (handle, backend) = load(model, step.device, embeddings)
                        val reply = work(handle, plan)
                        val ran = RanOnRequest(request.type, facts, RUNTIMES, plan.steps[0], step, backend, tried, plan.family)
                        return@withLock reply(router.ranOn(ran))
                    } catch (e: BeforeOutput) {
                        tried += Fallback(step.runtime, step.device, e.message ?: "failed")
                        synchronized(demoted) { demoted += step.runtime to step.device }
                        if (!plan.allowFallbacks) break
                    }
                }
                val why = if (plan.steps.isEmpty()) "no runtime can run this request here" else "every chip failed"
                throw NoRouteException(why, tried, plan.rejected)
            }
        }

    /** Frees the loaded model. */
    fun unload() {
        loaded?.let { Native.free(it.handle) }
        loaded = null
    }

    /** A chip failed before anything reached the caller, so the next chip may still answer. */
    private class BeforeOutput(
        message: String?,
        cause: Throwable? = null,
    ) : Exception(message, cause)

    /** The engine throws IllegalStateException when a chip can't take the work: that is a step failure. */
    private inline fun <T> beforeOutput(block: () -> T): T =
        try {
            block()
        } catch (e: IllegalStateException) {
            throw BeforeOutput(e.message, e)
        }

    private fun load(
        model: File,
        device: String,
        embeddings: Boolean,
    ): Pair<Long, String> {
        NativeLoader.load(context)
        val key = "${model.absolutePath}|$device|$embeddings"
        loaded?.let { if (it.key == key) return it.handle to it.backend }
        unload()
        val handle = beforeOutput { Native.load(model.absolutePath, device, CONTEXT_TOKENS, embeddings) }
        val backend = Native.backend(handle)
        loaded = Loaded(key, handle, backend)
        return handle to backend
    }

    /** llama.cpp hands out bytes, and one character can span two pieces: emit only whole characters. */
    private class Utf8Sink(
        private val onToken: ((String) -> Unit)?,
    ) : Native.PieceSink {
        private val decoder =
            Charsets.UTF_8
                .newDecoder()
                .onMalformedInput(CodingErrorAction.REPLACE)
                .onUnmappableCharacter(CodingErrorAction.REPLACE)
        private val pending = ByteArrayOutputStream()
        val text = StringBuilder()
        var error: String? = null

        override fun onBytes(bytes: ByteArray): Boolean {
            pending.write(bytes)
            val input = ByteBuffer.wrap(pending.toByteArray())
            val out = CharBuffer.allocate(input.remaining() + 4)
            decoder.decode(input, out, false)
            out.flip()
            val rest = ByteArray(input.remaining()).also { input.get(it) }
            pending.reset()
            pending.write(rest)
            if (out.hasRemaining()) {
                val chunk = out.toString()
                text.append(chunk)
                onToken?.invoke(chunk)
            }
            return true
        }

        override fun onError(message: String) {
            error = message
        }
    }

    private fun run(
        handle: Long,
        messages: List<Message>,
        maxTokens: Int,
        temperature: Float,
        onToken: ((String) -> Unit)?,
    ): Pair<String, Usage> {
        val sink = Utf8Sink(onToken)
        val roles = messages.map { it.role }.toTypedArray()
        val contents = messages.map { it.content }.toTypedArray()
        val stats = checkNotNull(Native.chat(handle, roles, contents, maxTokens, temperature, sink)) { "chat stopped" }
        val failed = stats[0] != 0.0
        val outputStarted = stats[1] != 0.0
        val reason = sink.error ?: "llama.cpp failed"
        // Part of an answer already reached the caller: a second chip answering now would be a silent mix-up.
        check(!(failed && outputStarted)) { reason }
        if (failed) throw BeforeOutput(reason)
        return sink.text.toString() to Usage(stats[2].toInt(), stats[3].toInt(), stats[4], stats[5])
    }
}
