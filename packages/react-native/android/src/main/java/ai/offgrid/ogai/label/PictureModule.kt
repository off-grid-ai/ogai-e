package ai.offgrid.ogai.label

import ai.offgrid.ogai.phone.SafePromise
import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.util.concurrent.Executors

/** Reads pictures for the small models that label them. */
class PictureModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val reading = Executors.newSingleThreadExecutor()

    override fun getName() = "OgaiPicture"

    override fun invalidate() {
        reading.shutdown()
    }

    /** The picture as red, green and blue bytes in base64, stretched to this size. */
    @ReactMethod
    fun read(path: String, width: Double, height: Double, promise: Promise) {
        val answer = SafePromise(promise, name)
        reading.execute {
            try {
                val pixels = PicturePixels.read(File(path), width.toInt(), height.toInt())
                answer.resolve(Base64.encodeToString(pixels, Base64.NO_WRAP))
            } catch (error: Exception) {
                answer.reject("unreadable", error.message ?: "This picture can't be read.", error)
            } catch (error: OutOfMemoryError) {
                answer.reject("too_large", "This picture is too large for the memory that is free.", error)
            }
        }
    }
}
