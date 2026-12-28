package co.getoffgridai.ogaie

import org.json.JSONArray
import org.json.JSONObject

data class Message(
    val role: String,
    val content: String,
) {
    companion object {
        fun system(text: String) = Message("system", text)

        fun user(text: String) = Message("user", text)

        fun assistant(text: String) = Message("assistant", text)
    }
}

/** OpenRouter-style preferences (docs/API.md). */
data class ProviderPrefs(
    val order: List<String>? = null,
    val preferDevices: List<String>? = null,
    val only: List<String>? = null,
    val ignore: List<String>? = null,
    val allowFallbacks: Boolean? = null,
    val sort: String? = null,
) {
    internal fun toJson() =
        JSONObject().apply {
            order?.let { put("order", JSONArray(it)) }
            preferDevices?.let { put("prefer_devices", JSONArray(it)) }
            only?.let { put("only", JSONArray(it)) }
            ignore?.let { put("ignore", JSONArray(it)) }
            allowFallbacks?.let { put("allow_fallbacks", it) }
            sort?.let { put("sort", it) }
        }
}

/**
 * Where to run: pin an [engine] or a [device] ("hexagon", "opencl", "cpu", or a kind: "npu", "gpu"), or give
 * [provider] preferences. All empty: the router picks the fastest chip. Pinning turns fallbacks off unless
 * [ProviderPrefs.allowFallbacks] says otherwise.
 */
data class Routing(
    val engine: String? = null,
    val device: String? = null,
    val provider: ProviderPrefs? = null,
) {
    internal fun toJson() =
        JSONObject().apply {
            engine?.let { put("engine", it) }
            device?.let { put("device", it) }
            provider?.let { put("provider", it.toJson()) }
        }
}

/** What the phone is, as the router reads it. */
data class PhoneFacts(
    val os: String,
    val vendor: String,
    val hexagon: Boolean,
    val opencl: Boolean,
    val vulkan: Boolean? = null,
) {
    internal fun toJson() =
        JSONObject()
            .put("os", os)
            .put("vendor", vendor)
            .put("hexagon", hexagon)
            .put("opencl", opencl)
            .apply { vulkan?.let { put("vulkan", it) } }
}

data class RouteStep(
    val runtime: String,
    val device: String,
    val format: String,
    val rank: Int?,
    val source: String?,
)

data class Rejected(
    val runtime: String?,
    val device: String?,
    val code: String,
    val detail: String?,
)

data class RoutePlan(
    val steps: List<RouteStep>,
    val rejected: List<Rejected>,
    val allowFallbacks: Boolean,
    val deviceClass: String,
    internal val family: JSONObject?,
)

data class Fallback(
    val runtime: String,
    val device: String,
    val reason: String,
)

/** Where a reply ran. [fallbackFrom] names every move; it is empty when the first choice ran. */
data class RanOn(
    val runtime: String,
    val device: String,
    val backendReported: String?,
    val planned: Pair<String, String>,
    val fallbackFrom: List<Fallback>,
) {
    override fun toString() =
        "$runtime on $device" +
            if (fallbackFrom.isEmpty()) "" else " (moved from ${fallbackFrom.joinToString { "${it.device}: ${it.reason}" }})"
}

data class Usage(
    val promptTokens: Int,
    val completionTokens: Int,
    val prefillMs: Double,
    val decodeMs: Double,
) {
    /** Answer speed, tokens per second. */
    val tokensPerSecond: Double get() = if (decodeMs > 0) completionTokens * 1000.0 / decodeMs else 0.0

    /** Prompt reading speed, tokens per second. */
    val prefillTokensPerSecond: Double get() = if (prefillMs > 0) promptTokens * 1000.0 / prefillMs else 0.0
}

data class ChatReply(
    val text: String,
    val ranOn: RanOn,
    val usage: Usage,
    val rejected: List<Rejected>,
)

data class EmbedReply(
    val embedding: FloatArray,
    val ranOn: RanOn,
)

/** Nothing could run it: [tried] lists each chip and why, [rejected] what the plan left out. */
class NoRouteException(
    message: String,
    val tried: List<Fallback>,
    val rejected: List<Rejected>,
) : Exception(if (tried.isEmpty()) message else "$message: " + tried.joinToString("; ") { "${it.device}: ${it.reason}" })
