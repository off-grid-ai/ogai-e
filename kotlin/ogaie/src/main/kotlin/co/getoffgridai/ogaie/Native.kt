package co.getoffgridai.ogaie

/** JNI into libogaie.so: the shared engine (native/engine) and QuickJS-ng for the router. */
internal object Native {
    interface PieceSink {
        /** One piece of the answer as llama.cpp's bytes; return false to stop. */
        fun onBytes(bytes: ByteArray): Boolean

        fun onError(message: String)
    }

    @JvmStatic external fun init(coreLibrary: String): String?

    @JvmStatic external fun devices(): String

    @JvmStatic external fun load(
        path: String,
        device: String,
        nCtx: Int,
        embeddings: Boolean,
    ): Long

    @JvmStatic external fun backend(handle: Long): String

    @JvmStatic external fun chat(
        handle: Long,
        roles: Array<String>,
        contents: Array<String>,
        maxTokens: Int,
        temperature: Float,
        sink: PieceSink,
    ): DoubleArray?

    @JvmStatic external fun embed(
        handle: Long,
        text: String,
    ): FloatArray

    @JvmStatic external fun free(handle: Long)

    @JvmStatic external fun jsNew(source: String): Long

    @JvmStatic external fun jsCall(
        handle: Long,
        fn: String,
        json: String,
    ): String

    @JvmStatic external fun jsFree(handle: Long)
}
