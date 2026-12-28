package co.getoffgridai.ogaie

import android.content.Context
import android.os.Build
import android.system.ErrnoException
import android.system.Os
import android.util.Log
import java.io.File
import java.io.IOException
import java.util.Locale

/**
 * Picks the llama.cpp build for this phone's CPU and chips, the way @ogai/llama.rn does: the Hexagon + OpenCL build
 * on a Snapdragon 8 with dotprod and i8mm, else the fastest CPU build the cores can run. Also unpacks the Hexagon
 * DSP skeletons and points FastRPC at them before llama.cpp starts.
 */
internal object NativeLoader {
    private const val TAG = "OGAIE"

    @Volatile var core: String? = null
        private set

    /** What the CPU and SoC can run, read once. */
    private data class Cpu(
        val dotprod: Boolean,
        val i8mm: Boolean,
        val fp16: Boolean,
        val qualcomm: Boolean,
        val hexagon: Boolean,
        val arm64: Boolean,
    )

    @Synchronized
    fun load(context: Context): String {
        core?.let { return it }
        val cpu = readCpu()
        if (cpu.hexagon) unpackHexagon(context)
        System.loadLibrary("ogaie")
        var lastError = "no llama.cpp build fits this phone"
        for (name in candidates(cpu)) {
            val err = tryCore(name)
            if (err == null) {
                Log.i(TAG, "llama.cpp build: $name")
                core = name
                return name
            }
            lastError = "$name: $err"
        }
        error(lastError)
    }

    /** Loads one core library and binds llama.cpp in it; null when it worked, else why not. */
    private fun tryCore(name: String): String? =
        try {
            System.loadLibrary(name)
            Native.init("lib$name.so")
        } catch (e: UnsatisfiedLinkError) {
            e.message ?: "did not load"
        }

    /** The builds this phone can run, fastest first. */
    private fun candidates(cpu: Cpu): List<String> =
        if (!cpu.arm64) {
            listOf("rnllama_x86_64", "rnllama")
        } else {
            buildList {
                if (cpu.dotprod && cpu.i8mm && cpu.hexagon) add("rnllama_v8_2_dotprod_i8mm_hexagon_opencl")
                if (cpu.dotprod && cpu.qualcomm) add("rnllama_v8_2_dotprod_opencl")
                if (cpu.dotprod && cpu.i8mm) add("rnllama_v8_2_dotprod_i8mm")
                if (cpu.dotprod) add("rnllama_v8_2_dotprod")
                if (cpu.i8mm) add("rnllama_v8_2_i8mm")
                if (cpu.fp16) add("rnllama_v8_2")
                add("rnllama_v8")
            }
        }

    private fun readCpu(): Cpu {
        val features = cpuFeatures()
        val qualcomm = Soc.isQualcomm()
        return Cpu(
            dotprod = "asimddp" in features || "dotprod" in features,
            i8mm = "i8mm" in features,
            fp16 = "fphp" in features || "fp16" in features,
            qualcomm = qualcomm,
            hexagon = qualcomm && Soc.isHexagonSoc(),
            arm64 = Build.SUPPORTED_ABIS.any { it.equals("arm64-v8a", true) },
        )
    }

    private fun cpuFeatures(): String =
        try {
            File("/proc/cpuinfo")
                .readLines()
                .filter { it.lowercase(Locale.ROOT).startsWith("features") }
                .joinToString(" ") { it.substringAfter(':').lowercase(Locale.ROOT) }
        } catch (e: IOException) {
            Log.w(TAG, "could not read /proc/cpuinfo; using the plainest CPU build", e)
            ""
        }

    private fun unpackHexagon(context: Context) {
        val dir = File(context.filesDir, "ogaie-htp").apply { mkdirs() }
        try {
            context.assets
                .list("ggml-hexagon")
                .orEmpty()
                .forEach { copySkeleton(context, dir, it) }
            Os.setenv("ADSP_LIBRARY_PATH", dir.absolutePath, true)
            // One HTP session: llama.cpp b13705 probes every session eagerly, and on the S25 Ultra session 1 never
            // returns when more than one is asked for. The Android engine thread is bounding that wait at the source
            // (default 1); raise this again once that build ships in @ogai/llama.rn.
            Os.setenv("GGML_HEXAGON_DEVICES", "1", true)
        } catch (e: IOException) {
            Log.w(TAG, "Hexagon skeletons not unpacked; the NPU will be skipped", e)
        } catch (e: ErrnoException) {
            Log.w(TAG, "FastRPC path not set; the NPU will be skipped", e)
        }
    }

    private fun copySkeleton(
        context: Context,
        dir: File,
        name: String,
    ) {
        val out = File(dir, name)
        if (!out.isFile || out.length() == 0L) {
            context.assets.open("ggml-hexagon/$name").use { input -> out.outputStream().use { input.copyTo(it) } }
        }
        out.setReadable(true, false)
        out.setExecutable(true, false)
    }
}
