# Local Dream

The picture engine in this folder is [Local Dream](https://github.com/xororz/local-dream) by xororz. Thank you for
making it, and for letting people make pictures on their own phones.

**This folder is not under OGAI-E's MIT licence.** It is under Local Dream's own licence, Creative Commons
Attribution-NonCommercial 4.0 International, whose full text is in [LICENSE](LICENSE). You may share and change it
with credit, and not for commercial use. For any other use, ask its author.

| File                                                    | What it is                                                                                                               | What we changed                                                                                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `android/jniLibs/arm64-v8a/libstable_diffusion_core.so` | Local Dream's engine, a program for ARM phones. It draws with MNN on the processor and the GPU, and with Qualcomm's NPU. | A build with MNN 3.4.0 and its GPU tuning for Adreno.                                                                                      |
| `android/java/…/LocalDreamModule.kt` and its test       | Starts the engine and draws with it from React Native. Parts are adapted from Local Dream's app.                         | A React Native module around it: progress and previews, stopping, moving to the processor, freeing memory, and going on in the background. |

It goes into an Android app only when the app asks for pictures and clips (`ext.ogaiMedia = true`). To build pictures
and clips without Local Dream, add `ext.ogaiLocalDream = false`; stable-diffusion.cpp models still work.

Qualcomm's own libraries are not here. The build takes them from Qualcomm's published package.
