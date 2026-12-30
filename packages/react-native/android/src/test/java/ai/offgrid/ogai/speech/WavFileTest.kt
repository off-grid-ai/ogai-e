package ai.offgrid.ogai.speech

import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class WavFileTest {
    @get:Rule val folder = TemporaryFolder()

    private fun wav(channels: Int, audio: ByteArray, says: Int = audio.size): File {
        val head = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        head.put("RIFF".toByteArray()).putInt(36 + says).put("WAVEfmt ".toByteArray()).putInt(16)
        head.putShort(1).putShort(channels.toShort()).putInt(22050).putInt(22050 * channels * 2)
        head.putShort((channels * 2).toShort()).putShort(16).put("data".toByteArray()).putInt(says)
        return folder.newFile().apply { writeBytes(head.array() + audio) }
    }

    @Test
    fun `reads the sound and its rate`() {
        val read = WavFile.read(wav(1, byteArrayOf(1, 2, 3, 4)))
        assertEquals(22050, read.sampleRate)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), read.mono())
    }

    @Test
    fun `two channels become one`() {
        val read = WavFile.read(wav(2, byteArrayOf(1, 2, 9, 9, 3, 4, 9, 9)))
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), read.mono())
    }

    @Test
    fun `a recording that was cut off is read as far as it goes`() {
        assertArrayEquals(byteArrayOf(1, 2), WavFile.read(wav(1, byteArrayOf(1, 2), says = 900)).samples)
    }

    @Test
    fun `anything else is refused`() {
        val text = folder.newFile().apply { writeText("not a recording at all") }
        assertThrows(IOException::class.java) { WavFile.read(text) }
    }
}
