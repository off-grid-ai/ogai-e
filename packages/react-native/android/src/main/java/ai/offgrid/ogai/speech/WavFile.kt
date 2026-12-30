package ai.offgrid.ogai.speech

import java.io.File
import java.io.IOException

/** The 16-bit PCM inside a WAV file. */
internal class WavFile(val sampleRate: Int, val channels: Int, val samples: ByteArray) {
    /** One channel of it: a voice says the same on every channel. */
    fun mono(): ByteArray {
        if (channels <= 1) return samples
        val frame = channels * 2
        return ByteArray(samples.size / frame * 2) { i -> samples[i / 2 * frame + i % 2] }
    }

    companion object {
        private const val HEADER = 12

        fun read(file: File): WavFile {
            val bytes = file.readBytes()
            fun int(at: Int) = (0..3).fold(0) { sum, i -> sum or ((bytes[at + i].toInt() and 0xff) shl (8 * i)) }
            fun short(at: Int) = (bytes[at].toInt() and 0xff) or ((bytes[at + 1].toInt() and 0xff) shl 8)
            if (bytes.size < HEADER || String(bytes, 0, 4) != "RIFF") throw IOException("Not a WAV file")
            var at = HEADER
            var sampleRate = 0
            var channels = 0
            while (at + 8 <= bytes.size) {
                val name = String(bytes, at, 4)
                val size = int(at + 4)
                val body = at + 8
                if (name == "fmt " && body + 16 <= bytes.size) {
                    if (short(body + 14) != 16) throw IOException("Only 16-bit WAV is supported")
                    channels = short(body + 2)
                    sampleRate = int(body + 4)
                }
                if (name == "data") {
                    if (sampleRate == 0) throw IOException("The WAV file has no format")
                    // A recorder that was cut off leaves a wrong size: read what is there.
                    val end = if (size < 0 || body + size > bytes.size) bytes.size else body + size
                    return WavFile(sampleRate, channels, bytes.copyOfRange(body, end))
                }
                if (size < 0) break
                at = body + size + (size and 1)
            }
            throw IOException("The WAV file has no audio")
        }
    }
}
