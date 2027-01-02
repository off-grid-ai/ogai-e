package ai.offgrid.ogai.label

import android.graphics.Bitmap
import android.graphics.Color
import android.media.ExifInterface
import java.io.File
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class PicturePixelsTest {
    @get:Rule val folder = TemporaryFolder()

    private fun saved(bitmap: Bitmap, format: Bitmap.CompressFormat): File =
        folder.newFile().apply { outputStream().use { bitmap.compress(format, 100, it) } }

    private fun picture(width: Int, height: Int, color: (Int, Int) -> Int): Bitmap =
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply {
            for (y in 0 until height) for (x in 0 until width) setPixel(x, y, color(x, y))
        }

    private fun rgb(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }

    @Test
    fun `a picture of the right size comes back as it is`() {
        val file = saved(picture(2, 1) { x, _ -> if (x == 0) Color.rgb(1, 2, 3) else Color.rgb(250, 128, 0) }, Bitmap.CompressFormat.PNG)
        assertArrayEquals(rgb(1, 2, 3, 250, 128, 0), PicturePixels.read(file, 2, 1))
    }

    @Test
    fun `a new pixel is a mix of the ones it falls between`() {
        val file = saved(picture(4, 2) { x, _ -> Color.rgb(x * 40, 0, 200) }, Bitmap.CompressFormat.PNG)
        assertArrayEquals(rgb(20, 0, 200, 100, 0, 200), PicturePixels.read(file, 2, 1))
    }

    @Test
    fun `a photo is read upright however the phone was held`() {
        // The quarters of the photo as it is stored: red and green above, blue and white below.
        val corners = listOf(Color.RED, Color.GREEN, Color.BLUE, Color.WHITE)
        val photo = picture(64, 32) { x, y -> corners[x / 32 + 2 * (y / 16)] }
        // Which of them belongs in each corner once it is upright, for every way a camera can write it.
        val upright = mapOf(1 to "0123", 2 to "1032", 3 to "3210", 4 to "2301", 5 to "0213", 6 to "2031", 7 to "3120", 8 to "1302")
        for ((turn, order) in upright) {
            val file = saved(photo, Bitmap.CompressFormat.JPEG)
            ExifInterface(file.path).apply {
                setAttribute(ExifInterface.TAG_ORIENTATION, "$turn")
                saveAttributes()
            }
            val pixels = PicturePixels.read(file, 2, 2)
            assertEquals(12, pixels.size)
            order.forEachIndexed { corner, stored ->
                val wanted = corners[stored.digitToInt()]
                val seen = List(3) { pixels[corner * 3 + it].toInt() and 0xff }
                val off = listOf(Color.red(wanted), Color.green(wanted), Color.blue(wanted)).zip(seen).maxOf { (a, b) -> kotlin.math.abs(a - b) }
                assertTrue("turn $turn, corner $corner: $seen", off < 40)
            }
        }
    }

    @Test
    fun `a file that is no picture is refused`() {
        val text = folder.newFile().apply { writeText("hello") }
        assertThrows(IOException::class.java) { PicturePixels.read(text, 2, 2) }
        assertThrows(IOException::class.java) { PicturePixels.read(File("/nowhere.png"), 2, 2) }
    }
}
