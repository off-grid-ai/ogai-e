package ai.offgrid.ogai.probe

/** cpp/probe.cpp. Loaded only in the probe's own process. */
internal object ProbeNative {
    init { System.loadLibrary("ogai_probe") }

    external fun run(
        core: String, params: String, prompts: Array<out String>, freshReads: Int, top: Int,
    ): String
}
