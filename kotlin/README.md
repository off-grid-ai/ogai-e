# OGAI-E for Android

Run AI on the phone itself with one Kotlin call. It picks the fastest chip, whether that's the Snapdragon's Hexagon
NPU, the Adreno GPU or the CPU, and every answer tells you where it ran.

```kotlin
val reply = OGAIE.get(context).chat(model = File(path), messages = listOf(Message.user("Hi")))
reply.text           // the answer
reply.ranOn.device   // "opencl", "hexagon" or "cpu"
```

Your users' words never leave the phone, and you don't pay for a single server.

## What you get on a Galaxy S25 Ultra

We ran the example app on a Galaxy S25 Ultra (Snapdragon 8 Elite), with Qwen2.5 0.5B (Q4_0). Same question, same
answer, every way:

| How you call it | Where it ran (`ran_on`) | Answer speed | Prompt reading |
|---|---|---|---|
| `chat(...)`, no chip named | llama.cpp on hexagon | 147 tokens/s | 1,714 tokens/s |
| `device = "hexagon"` | llama.cpp on hexagon | 152 tokens/s | 1,826 tokens/s |
| `device = "cpu"` | llama.cpp on cpu | 138 tokens/s | 559 tokens/s |
| `device = "opencl"` | llama.cpp on opencl | 97 tokens/s | 684 tokens/s |

You don't have to pick a chip. Leave it out and you get the NPU, which reads a prompt more than twice as fast as the
CPU. Give it a longer job and the lead grows: with Qwen3 0.6B, a 390-token prompt and a 128-token answer, the NPU
reads at about 6,600 tokens/s against the CPU's 660, ten times faster, and writes at 92 tokens/s against 84. On a Pixel 10 Pro the same call runs on the CPU at 36 tokens/s, and `ran_on` says so.

## Add it

Add JitPack to your repositories, then one line in your app:

```kotlin
// settings.gradle.kts
dependencyResolutionManagement {
    repositories { google(); mavenCentral(); maven("https://jitpack.io") }
}

// app/build.gradle.kts
dependencies {
    implementation("com.github.off-grid-ai:ogai-e:kotlin-0.6.0")
}
```

You'd rather keep the file? Every release on GitHub has `ogaie-release.aar` attached, so you can drop it straight in.

It runs on Android 8 (API 26) and up, on arm64 phones and x86_64 emulators. You bring a GGUF model file, from
Hugging Face or your own server. When the library loads, it reads the phone's CPU and picks the llama.cpp build that fits: the
Hexagon NPU plus Adreno OpenCL build on a Snapdragon 8, and the fastest CPU build everywhere else.

The library leaves `android:allowBackup` and `android:usesCleartextTraffic` alone, so set both in your app's own manifest.

## Every answer says where it ran

```kotlin
val engine = OGAIE.get(context)
val reply = engine.chat(model, messages, maxTokens = 256)
reply.ranOn.runtime          // "llama.cpp"
reply.ranOn.device           // "opencl"
reply.ranOn.backendReported  // "GPUOpenCL", llama.cpp's own name for the chip
reply.ranOn.fallbackFrom     // empty when the first choice ran
reply.usage.tokensPerSecond
```

If a chip can't load the model, OGAI-E moves to the next one and tells you why in `fallbackFrom`. It never switches
chips halfway through an answer. If you pin a chip and it can't run there, you get a `NoRouteException` with the
reason, so it never quietly runs somewhere else.

## Stream the answer

```kotlin
engine.stream(model, messages).collect { event ->
    when (event) {
        is OGAIE.StreamEvent.Token -> textView.append(event.text)
        is OGAIE.StreamEvent.Done -> Log.i("ai", "ran on ${event.reply.ranOn}")
    }
}
```

## Choose the chip, or let it choose

```kotlin
engine.chat(model, messages, routing = Routing(device = "hexagon"))   // only the NPU
engine.chat(model, messages, routing = Routing(device = "npu"))       // the NPU if it can, and it tells you if not
engine.chat(model, messages, routing = Routing(provider = ProviderPrefs(sort = "memory")))
engine.plan(RouteRequest("chat", "qwen"))                              // see the order before you run
engine.devices()                                                       // the chips llama.cpp found
```

Embeddings work the same way: `engine.embed(model, "some text")`.

## The same rules everywhere

The rules that pick the chip are the same TypeScript the rest of OGAI-E uses (`packages/router`). OGAI-E runs them
in QuickJS, a tiny JavaScript engine built into the library, so you don't need a WebView. Your Android app, your
iPhone app and your desktop app all pick chips the same way. When we update the speed rankings, your app gets them
in the next version.

The engine is llama.cpp from [`@ogai/llama.rn`](https://www.npmjs.com/package/@ogai/llama.rn), our build with
Hexagon NPU and Adreno OpenCL support.

## Try the example

```bash
cd kotlin && ./gradlew :example:installDebug
```

Open OGAI-E on your phone and tap "Ask on every chip". It downloads the model once, about 350 MB, then answers on
the router's pick and on every chip the phone has, with the speed of each.

MIT licensed.
