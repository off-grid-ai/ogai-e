package co.getoffgridai.ogaie

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** One request for the router: what to run, and any chip or engine the caller chose. */
data class RouteRequest(
    val type: String,
    val model: String,
    val routing: Routing = Routing(),
)

/** What ran for one reply, for [Router.ranOn]. */
data class RanOnRequest(
    val type: String,
    val facts: PhoneFacts,
    val runtimes: List<String>,
    val planned: RouteStep,
    val ran: RouteStep,
    /** llama.cpp's own name for the chip ("HTP0", "GPUOpenCL", "CPU"). */
    val backend: String?,
    val tried: List<Fallback>,
    internal val family: JSONObject?,
)

/**
 * The OGAI-E router on Android: the same TypeScript every OGAI-E host routes by (assets/ogai-router.js, generated
 * from packages/router), run in QuickJS. Nothing here re-states a rule; it only moves JSON in and out.
 */
class Router internal constructor(
    source: String,
) : AutoCloseable {
    private val handle = Native.jsNew(source)
    val version: String = "0.6.2"

    companion object {
        fun fromAssets(context: Context): Router {
            NativeLoader.load(context)
            return Router(
                context.assets
                    .open("ogai-router.js")
                    .bufferedReader()
                    .use { it.readText() },
            )
        }
    }

    @Synchronized
    private fun call(
        fn: String,
        input: JSONObject,
    ): JSONObject = JSONObject(Native.jsCall(handle, fn, input.toString()))

    /** The ordered steps for one request on this phone, with what was left out and why. */
    fun plan(
        request: RouteRequest,
        facts: PhoneFacts,
        runtimes: List<String>,
        demoted: Collection<Pair<String, String>> = emptyList(),
    ): RoutePlan {
        val input =
            JSONObject()
                .put("facts", facts.toJson())
                .put("runtimes", JSONArray(runtimes))
                .put(
                    "request",
                    request.routing
                        .toJson()
                        .put("type", request.type)
                        .put("model", request.model),
                )
        if (demoted.isNotEmpty()) {
            input.put("demoted", JSONArray(demoted.map { JSONObject().put("runtime", it.first).put("device", it.second) }))
        }
        val out = call("plan", input)
        return RoutePlan(
            steps = out.getJSONArray("steps").objects().map(::step),
            rejected = out.getJSONArray("rejected").objects().map(::rejected),
            allowFallbacks = out.getBoolean("allowFallbacks"),
            deviceClass = out.getString("deviceClass"),
            family = out.optJSONObject("family"),
        )
    }

    /** The ran_on record for a reply: where it really ran, and every move on the way. */
    fun ranOn(request: RanOnRequest): RanOn {
        val ran = JSONObject().put("runtime", request.ran.runtime).put("device", request.ran.device)
        request.backend?.let { ran.put("backend", it) }
        val input =
            JSONObject()
                .put("facts", request.facts.toJson())
                .put("runtimes", JSONArray(request.runtimes))
                .put("type", request.type)
                .put("planned", JSONObject().put("runtime", request.planned.runtime).put("device", request.planned.device))
                .put("ran", ran)
                .put("tried", JSONArray(request.tried.map(::fallbackJson)))
        request.family?.let { input.put("family", it) }
        val out = call("ranOn", input)
        val planned = out.getJSONObject("planned")
        return RanOn(
            runtime = out.getString("runtime"),
            device = out.getString("device"),
            backendReported = out.optString("backend_reported").ifEmpty { null },
            planned = planned.getString("runtime") to planned.getString("device"),
            fallbackFrom = out.getJSONArray("fallback_from").objects().map(::fallback),
        )
    }

    override fun close() = Native.jsFree(handle)
}

private fun JSONObject.text(key: String): String? = optString(key).ifEmpty { null }

private fun step(json: JSONObject) =
    RouteStep(
        runtime = json.getString("runtime"),
        device = json.getString("device"),
        format = json.getString("format"),
        rank = if (json.has("rank")) json.getInt("rank") else null,
        source = json.text("source"),
    )

private fun rejected(json: JSONObject) = Rejected(json.text("runtime"), json.text("device"), json.getString("code"), json.text("detail"))

private fun fallback(json: JSONObject) = Fallback(json.getString("runtime"), json.getString("device"), json.getString("reason"))

private fun fallbackJson(f: Fallback) = JSONObject().put("runtime", f.runtime).put("device", f.device).put("reason", f.reason)

internal fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
