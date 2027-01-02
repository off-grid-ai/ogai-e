package ai.offgrid.ogai.litert

/** The person's repeat penalty as LiteRT takes it. */
internal object LiteRTRepetition {
    /** How far back a repeated token counts, as in llama.cpp. */
    const val WINDOW = 64

    /** Null is off: 1 changes nothing, and an NPU picks its tokens by itself, as it does without a SamplerConfig. */
    fun of(penalty: Double, backend: String): Float? = if (penalty <= 1.0 || backend == "npu") null else penalty.toFloat()
}
