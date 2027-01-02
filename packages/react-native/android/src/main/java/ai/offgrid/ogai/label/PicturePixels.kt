package ai.offgrid.ogai.label

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.media.ExifInterface
import android.os.Build
import java.io.File
import java.io.IOException

/** A picture file as the pixels a small model reads. ios/OgaiPicture.m does the same sums. */
object PicturePixels {
    /** Red, green and blue bytes, row by row, upright and stretched to this size. */
    fun read(file: File, width: Int, height: Int): ByteArray {
        val asIs = BitmapFactory.Options().apply {
            inPreferredConfig = Bitmap.Config.ARGB_8888
            inPremultiplied = false
            inScaled = false
        }
        val bitmap = BitmapFactory.decodeFile(file.path, asIs)
            ?: throw IOException("${file.name} is missing, or is not a picture.")
        try {
            // getPixels changes other colors to sRGB. Models are trained on the numbers as the file has them.
            if (Build.VERSION.SDK_INT >= 29) bitmap.setColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
            val turn = turnOf(file)
            val lies = turn >= ExifInterface.ORIENTATION_TRANSPOSE
            val stored = stretched(bitmap, if (lies) height else width, if (lies) width else height)
            return upright(stored, turn, width, height)
        } finally {
            bitmap.recycle()
        }
    }

    /** How the camera was held, as its photo says: 1 to 8, where 5 and up lie on their side. */
    private fun turnOf(file: File): Int = try {
        ExifInterface(file.path)
            .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
            .takeIf { it in 1..8 } ?: ExifInterface.ORIENTATION_NORMAL
    } catch (none: IOException) {
        ExifInterface.ORIENTATION_NORMAL
    }

    /** Each new pixel is a mix of the four it falls between, as OpenCV's linear resize does it. */
    private fun stretched(from: Bitmap, width: Int, height: Int): ByteArray {
        val columns = spots(from.width, width)
        val rows = spots(from.height, height)
        val above = IntArray(from.width)
        val below = IntArray(from.width)
        val out = ByteArray(width * height * 3)
        var at = 0
        for (row in rows) {
            from.getPixels(above, 0, from.width, 0, row.first, from.width, 1)
            from.getPixels(below, 0, from.width, 0, row.second, from.width, 1)
            for (column in columns) {
                for (shift in intArrayOf(16, 8, 0)) {
                    fun mix(line: IntArray): Float {
                        val left = line[column.first] shr shift and 0xff
                        val right = line[column.second] shr shift and 0xff
                        return left + (right - left) * column.share
                    }
                    val top = mix(above)
                    out[at++] = (top + (mix(below) - top) * row.share + 0.5f).toInt().toByte()
                }
            }
        }
        return out
    }

    /** The two old pixels a new one falls between, and how much of the second it takes. */
    private class Spot(val first: Int, val second: Int, val share: Float)

    private fun spots(from: Int, to: Int): List<Spot> = List(to) { index ->
        val center = ((index + 0.5f) * from / to - 0.5f).coerceIn(0f, from - 1f)
        val first = center.toInt()
        Spot(first, minOf(first + 1, from - 1), center - first)
    }

    private fun upright(stored: ByteArray, turn: Int, width: Int, height: Int): ByteArray {
        if (turn == ExifInterface.ORIENTATION_NORMAL) return stored
        val lies = turn >= ExifInterface.ORIENTATION_TRANSPOSE
        val storedWidth = if (lies) height else width
        val right = storedWidth - 1
        val bottom = (if (lies) width else height) - 1
        val out = ByteArray(stored.size)
        for (y in 0 until height) for (x in 0 until width) {
            val (column, row) = when (turn) {
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> right - x to y
                ExifInterface.ORIENTATION_ROTATE_180 -> right - x to bottom - y
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> x to bottom - y
                ExifInterface.ORIENTATION_TRANSPOSE -> y to x
                ExifInterface.ORIENTATION_ROTATE_90 -> y to bottom - x
                ExifInterface.ORIENTATION_TRANSVERSE -> right - y to bottom - x
                else -> right - y to x
            }
            stored.copyInto(out, (y * width + x) * 3, (row * storedWidth + column) * 3, (row * storedWidth + column + 1) * 3)
        }
        return out
    }
}
