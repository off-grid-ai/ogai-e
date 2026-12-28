package co.getoffgridai.ogaie

import android.os.Build
import java.util.Locale

/** What the phone's SoC is, from Build: the maker the router names, and whether it has a Hexagon NPU. */
internal object Soc {
    private const val SOC_API = 31

    // Same patterns as @ogai/llama.rn's loader (RNLlama.java), so both pick the same build on the same phone.
    private val QUALCOMM_HINT = Regex("(adreno|qcom|qualcomm|snapdragon)", RegexOption.IGNORE_CASE)
    private val KNOWN_HEXAGON_SOC = Regex("\\b(SM8450|SM8550|SM8635|SM8650|SM8750|SM8845|SM8850)\\b")
    private val SNAPDRAGON_8_SOC = Regex("\\bSM8\\d{3}\\b|SNAPDRAGON\\s*8")
    private val HEXAGON_CODENAME = Regex("(taro|kalama|pineapple|sun|lanai)")

    private val socModel: String get() = if (Build.VERSION.SDK_INT >= SOC_API) Build.SOC_MODEL else ""
    private val socMaker: String get() = if (Build.VERSION.SDK_INT >= SOC_API) Build.SOC_MANUFACTURER else ""
    private val hardware: String get() = Build.HARDWARE.lowercase(Locale.ROOT)

    private fun hints(): String =
        listOf(Build.HARDWARE, Build.BOARD, Build.MANUFACTURER, Build.BRAND, Build.MODEL, socMaker, socModel)
            .joinToString(" ")
            .lowercase(Locale.ROOT)

    private fun codename(): Boolean = HEXAGON_CODENAME.containsMatchIn("${Build.HARDWARE} ${Build.BOARD}".lowercase(Locale.ROOT))

    fun isQualcomm(): Boolean = codename() || QUALCOMM_HINT.containsMatchIn(hints())

    fun isHexagonSoc(): Boolean {
        val soc = socModel.uppercase(Locale.ROOT)
        return KNOWN_HEXAGON_SOC.containsMatchIn(soc) || isQualcomm() && (SNAPDRAGON_8_SOC.containsMatchIn(soc) || codename())
    }

    private val VENDOR_HINTS: List<Pair<String, List<String>>> =
        listOf(
            "tensor" to listOf("google", "gs", "zuma", "tensor"),
            "mediatek" to listOf("mediatek", "mt"),
            "exynos" to listOf("samsung", "exynos", "s5e"),
        )

    /** The SoC maker as the router names it. */
    fun vendor(): String {
        if (isQualcomm()) return "qualcomm"
        val maker = socMaker.lowercase(Locale.ROOT)
        return VENDOR_HINTS
            .firstOrNull { (_, words) -> words.any { maker.contains(it) || hardware.startsWith(it) } }
            ?.first ?: "unknown"
    }
}
