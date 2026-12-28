package co.getoffgridai.ogaie.example

import android.app.Activity
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import co.getoffgridai.ogaie.ChatReply
import co.getoffgridai.ogaie.Message
import co.getoffgridai.ogaie.NoRouteException
import co.getoffgridai.ogaie.OGAIE
import co.getoffgridai.ogaie.RouteRequest
import co.getoffgridai.ogaie.Routing
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URL

/**
 * OGAI-E example: download a small model, ask it a question on the fastest chip, then on every chip the router
 * lists, and show where each answer ran and how fast.
 */
class MainActivity :
    Activity(),
    CoroutineScope by MainScope() {
    companion object {
        const val MODEL_URL = "https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/Qwen2.5-0.5B-Instruct-Q4_0.gguf"

        /** The like-for-like run (extra "bench"): Qwen3 0.6B, a prompt of about 455 tokens, up to 128 out. */
        const val BENCH_URL =
            "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_0.gguf"
        private const val NOTE =
            "Field note: the farm runs a small weather station, three water pumps, a cold room for the harvest and a solar " +
                "array with batteries. Every morning someone checks the pump pressure, the cold room temperature and how " +
                "full the batteries are, and writes it down by hand. Last week the north pump lost pressure twice after " +
                "dark, the cold room drifted two degrees warm on the hottest afternoon, and the batteries fell below a third " +
                "before sunrise on the cloudy days. "
        const val TAG = "OGAIE-PROOF"

        /** Completed when a run finishes: one JSON object per answer. */
        @Volatile var done = CompletableDeferred<List<JSONObject>>()
    }

    private lateinit var log: TextView
    private lateinit var answer: TextView
    private val ogaie by lazy { OGAIE.get(this) }
    private val bench by lazy { intent.getBooleanExtra("bench", false) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (16 * resources.displayMetrics.density).toInt()
        val column =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(pad, pad * 2, pad, pad)
            }
        column.addView(
            TextView(this).apply {
                text = "OGAI-E"
                textSize = 28f
                setTypeface(typeface, Typeface.BOLD)
            },
        )
        column.addView(
            TextView(this).apply {
                text = "Local AI on this phone's fastest chip. Every answer says where it ran."
                textSize = 15f
            },
        )
        column.addView(
            Button(this).apply {
                text = "Ask on every chip"
                setOnClickListener { launch { runAll() } }
            },
        )
        answer =
            TextView(this).apply {
                textSize = 17f
                setPadding(0, pad, 0, pad)
            }
        column.addView(answer)
        log =
            TextView(this).apply {
                typeface = Typeface.MONOSPACE
                textSize = 12f
            }
        column.addView(log)
        setContentView(ScrollView(this).apply { addView(column, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) })
        if (intent.getBooleanExtra("autorun", false)) launch { runAll() }
    }

    override fun onDestroy() {
        cancel()
        super.onDestroy()
    }

    private fun say(line: String) {
        Log.i(TAG, line)
        log.append(line + "\n")
    }

    private suspend fun model(): File =
        withContext(Dispatchers.IO) {
            val url = if (bench) BENCH_URL else MODEL_URL
            val file = File(filesDir, url.substringAfterLast('/'))
            if (file.length() < 300_000_000) {
                val part = File(filesDir, "model.part")
                URL(url).openStream().use { input -> part.outputStream().use { input.copyTo(it, 1 shl 20) } }
                part.renameTo(file)
            }
            file
        }

    private suspend fun runAll() {
        val results = mutableListOf<JSONObject>()
        try {
            val soc = if (Build.VERSION.SDK_INT >= 31) Build.SOC_MODEL else Build.HARDWARE
            say("phone: ${Build.MANUFACTURER} ${Build.MODEL} ($soc)")
            say("llama.cpp build: ${ogaie.build}")
            say("chips llama.cpp sees: ${ogaie.devices()}")
            say("facts: ${ogaie.facts}")
            say(if (bench) "downloading Qwen3 0.6B (382 MB)..." else "downloading Qwen2.5 0.5B (353 MB)...")
            val model = model()
            val plan = ogaie.plan(RouteRequest("chat", model.name))
            say("plan: ${plan.steps.joinToString(" > ") { it.device }}")
            val question = question()
            val maxTokens = if (bench) 128 else 64

            // 1. The one call an app makes: no chip named, the router picks.
            answer.text = ""
            val auto =
                ogaie.chat(
                    model,
                    question,
                    maxTokens = maxTokens,
                    temperature = 0f,
                ) { piece -> runOnUiThread { answer.append(piece) } }
            results += record("auto", auto)
            // 2. Every chip the plan lists, pinned, to show each one answers and how fast.
            for (step in plan.steps) {
                val reply =
                    try {
                        ogaie.chat(model, question, maxTokens = maxTokens, temperature = 0f, routing = Routing(device = step.device))
                    } catch (e: NoRouteException) {
                        say("${step.device}: failed: ${e.message}")
                        results += JSONObject().put("mode", step.device).put("error", e.message)
                        continue
                    }
                results += record(step.device, reply)
            }
            say("DONE")
        } catch (e: NoRouteException) {
            fail(e, results)
        } catch (e: IOException) {
            fail(e, results)
        } catch (e: IllegalStateException) {
            fail(e, results)
        }
        done.complete(results)
    }

    private fun question(): List<Message> =
        if (bench) {
            listOf(Message.user(NOTE.repeat(4) + "Write a detailed plan, step by step, for what the farm should fix first and why."))
        } else {
            listOf(Message.user("In one sentence: why does running AI on the phone keep data private?"))
        }

    private fun fail(
        e: Exception,
        results: MutableList<JSONObject>,
    ) {
        say("ERROR: ${e.message}")
        Log.e(TAG, "run failed", e)
        results += JSONObject().put("error", e.toString())
    }

    private fun record(
        mode: String,
        reply: ChatReply,
    ): JSONObject {
        val u = reply.usage
        val json =
            JSONObject()
                .put("mode", mode)
                .put(
                    "ran_on",
                    JSONObject()
                        .put("runtime", reply.ranOn.runtime)
                        .put("device", reply.ranOn.device)
                        .put("backend_reported", reply.ranOn.backendReported)
                        .put("planned", reply.ranOn.planned.second)
                        .put("fallback_from", reply.ranOn.fallbackFrom.joinToString { "${it.device}: ${it.reason}" }),
                ).put("tok_s", "%.1f".format(u.tokensPerSecond))
                .put("prefill_tok_s", "%.1f".format(u.prefillTokensPerSecond))
                .put("prompt_tokens", u.promptTokens)
                .put("tokens", u.completionTokens)
                .put("text", reply.text.trim())
        say(
            "$mode -> ${reply.ranOn} | ${"%.1f".format(
                u.tokensPerSecond,
            )} tok/s answer, ${"%.1f".format(u.prefillTokensPerSecond)} tok/s prompt",
        )
        Log.i(TAG, "RESULT $json")
        return json
    }
}
