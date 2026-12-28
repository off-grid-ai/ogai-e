package co.getoffgridai.ogaie.example

import android.content.Intent
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Runs the example on a real phone: one call with no chip named, then every chip the router lists. */
@RunWith(AndroidJUnit4::class)
class ProofTest {
    @Test
    fun answersOnTheFastestChipAndSaysWhere() = run(bench = false)

    /** Like for like with @ogai/react-native: Qwen3 0.6B, about 455 tokens in, up to 128 out, on every chip. */
    @Test
    fun longPromptOnEveryChip() = run(bench = true)

    private fun run(bench: Boolean) {
        MainActivity.done = CompletableDeferred()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val intent = Intent(context, MainActivity::class.java).putExtra("autorun", true).putExtra("bench", bench)
        ActivityScenario.launch<MainActivity>(intent).use {
            val results =
                runBlocking {
                    val r = withTimeout(15 * 60 * 1000L) { MainActivity.done.await() }
                    delay(3000) // keep the last screen in the video
                    r
                }
            val auto = results.firstOrNull { it.optString("mode") == "auto" }
            assertTrue("auto answer: $results", auto != null && auto.getString("text").isNotBlank())
            assertTrue("ran_on: $auto", auto!!.getJSONObject("ran_on").getString("device") != "unknown")
        }
    }
}
