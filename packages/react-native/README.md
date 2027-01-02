# @ogai/react-native

Put AI chat, vision and search inside your React Native app, running on your user's phone. You don't need a server or
an API bill, and it keeps working in airplane mode.

You write one call. It picks the fastest chip the phone has, whether that's a Snapdragon's Hexagon NPU, its Adreno
GPU, an iPhone's GPU or the CPU, and every answer tells you which chip made it.

```ts
import { run } from '@ogai/react-native';

const reply = await run({
  type: 'chat',
  model: 'qwen3-0.6b',
  input: { messages: [{ role: 'user', content: 'What is the capital of France?' }] }
});

reply.text; // "The capital of France is Paris."
reply.ran_on; // { runtime: 'llama.cpp', device: 'hexagon', fallback_from: [] }
```

The first call downloads the model once. After that it runs offline, and your user's words never leave the phone.

## Install

```bash
npm install --save-exact @ogai/react-native @ogai/llama.rn@0.13.0-b13705.16 @dr.pogodin/react-native-fs
```

`@ogai/llama.rn` is the engine for GGUF models: llama.cpp built for phones, with the NPU and GPU libraries already compiled in.
Your app has to list it itself, at this version, because React Native links only what is in your app's own `package.json`.
The same goes for two engines you can add when you need them: `whisper.rn@0.7.4` for speech to text with Whisper, and
`react-native-executorch` for the Kokoro voice and picture labels.
`@dr.pogodin/react-native-fs` downloads models. Skip it if you ship your own model files and pass their paths instead.

On Android, your app needs Kotlin 2.3 or newer. React Native 0.88 and older come with an older one, so change these two
lines in `android/build.gradle`, inside `buildscript { }`:

```gradle
kotlinVersion = "2.4.0" // in ext { }
classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:${kotlinVersion}") // in dependencies { }
```

You need both. Without `:${kotlinVersion}` on the second line, the first changes nothing.

On iOS, run `cd ios && pod install`. On Android, add this to `android/app/build.gradle` inside `android { }`, so the
NPU driver can load the engine and the phone's own OpenCL driver gets used:

```gradle
packaging {
    jniLibs {
        useLegacyPackaging = true
        excludes += ["**/libOpenCL.so"]
    }
}
```

The Kokoro voice and picture labels run on ExecuTorch, which has needs of its own: React Native 0.83 with the New
Architecture, Android 8 (`minSdkVersion = 26`) and iOS 17. Add its packages to your app, so they get linked:

```bash
npm install react-native-executorch@1.0.0 react-native-worklets@^0.12.2 react-native-blob-util@^0.25.1
```

Put `'react-native-worklets/plugin'` last in the `plugins` of your `babel.config.js`, and restart Metro with
`--reset-cache`. To keep your app small, say which parts you use in your app's `package.json`:

```json
"react-native-executorch": { "backends": ["xnnpack"], "libs": ["phonemis", "opencv"] }
```

Then rebuild the app, since the package carries a small native module that reads the phone's chip.

The library leaves `android:allowBackup` and `android:usesCleartextTraffic` alone, so set both in your app's own manifest.

## What you can run

**Chat**, with streaming:

```ts
const reply = await run(
  { type: 'chat', model: 'qwen3-0.6b', input: { messages }, params: { max_tokens: 256 } },
  { onToken: token => setText(t => t + token) }
);
```

`onReasoning` streams a model's thinking on its own, so it never lands in the answer. Turn it on with
`params: { thinking: true }`, and cap it with `thinking_budget`.

**Stop.** Pass a `signal` and abort it. You get back what was written so far, with `finish_reason: 'stopped'`:

```ts
const stop = new AbortController();
const reply = await run({ type: 'chat', model: 'qwen3-0.6b', input: { messages } }, { signal: stop.signal });
```

**Tools**, in OpenAI's shape. A model that wants one answers with `tool_calls` and `finish_reason: 'tool_calls'`:

```ts
const reply = await run({ type: 'chat', model: 'qwen3-0.6b', input: { messages, tools } });
reply.tool_calls; // [{ type: 'function', function: { name: 'weather', arguments: '{"city":"Pune"}' } }]
```

**Many conversations.** Name each one with `session`. When your user goes back to a chat, the phone picks up where it
left off instead of reading the whole history again. A request with no name runs beside the current chat and leaves it
alone, which is what you want for a title or a summary. Call `saveChat()` when your app goes to the background, and the
open chat picks up there even if the phone closes the app.

**Vision**. Send a picture the same way you would to OpenAI:

```ts
const reply = await run({
  type: 'chat',
  model: 'lfm2-vl-450m',
  input: {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'file:///path/to/photo.jpg' } },
          { type: 'text', text: 'What is in this photo?' }
        ]
      }
    ]
  }
});
```

**Embeddings**, for search and RAG over your user's own notes and files:

```ts
const { embeddings } = await run({
  type: 'embed',
  model: 'all-minilm-l6-v2',
  input: { input: ['first text', 'second text'] }
});
```

**Reranking**, to put the best matches first:

```ts
const { results } = await run({ type: 'rerank', model: '/path/to/bge-reranker.gguf', input: { query, documents } });
```

On a Snapdragon, a search model prepared for the AI chip (`.onnx`) reads documents faster. Give the same model as a
`.gguf` too: it splits the text, and the chip is used only when its answers match on this phone.

```ts
await run({ type: 'embed', model: '/path/to/minilm-hexagon.onnx', load: { tokenizer: '/path/to/minilm.gguf' }, input });
```

It needs `ext.ogaiOnnx = true` in `android/build.gradle`, which adds ONNX Runtime (about 20 MB).

The build takes Qualcomm's NPU libraries from Qualcomm's own package. If your app already carries them, keep them in
`android/app/src/main/assets/qnnlibs` and set `ext.ogaiQualcommInApp = true`: search and pictures then use yours.

A small picture model (ExecuTorch, `.pte`) says how likely each of its labels is, for example to check a picture before
anyone sees it:

```ts
const { items } = await run({
  type: 'label',
  model: '/path/to/safety.pte',
  load: { labels: ['NSFW', 'SFW'], pixels: { mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] } },
  input: { image: '/path/to/picture.png' }
}); // [{ label: 'SFW', score: 0.98, index: 1 }, { label: 'NSFW', score: 0.02, index: 0 }]
```

A model that can't load, or gives no score, is an error and never an answer.

**Speech to text**, from a recording or from a microphone your app holds open:

```ts
const { text, segments } = await run({
  type: 'stt',
  model: '/path/to/ggml-base.bin',
  input: { audio: '/path/to/memo.wav', language: 'en', timestamps: true }
});
```

To see the words while someone speaks, pass a `LiveSound` as `audio` and read them in `onTranscript`.

| `model`               | What listens                                                                  |
| --------------------- | ----------------------------------------------------------------------------- |
| a Whisper `.bin` file | whisper.cpp, with live words and the time of each part                        |
| a Qwen3-ASR `.gguf`   | llama.cpp. Pass its second file as `params: { mmproj }`                       |
| `'system'`            | The phone's own recognition. Ask for microphone access (`RECORD_AUDIO`) first |

**Text to speech**, which starts with the first sentence:

```ts
const { audio } = await run(
  { type: 'tts', model: 'kokoro', input: { input: 'Hello there. It is a good day.', voice: 'af_heart' } },
  { onAudio: ({ samples, sampleRate }) => play(samples, sampleRate) }
);
```

`audio` is the whole WAV file.

| `model`            | What speaks                                                                           |
| ------------------ | ------------------------------------------------------------------------------------- |
| `'kokoro'`         | Kokoro. `kokoro.voices()` lists its voices, and `kokoro.download()` fetches one early |
| an OuteTTS `.gguf` | llama.cpp. Pass its audio decoder as `params: { mmproj }`                             |
| `'system'`         | The phone's own voices, listed by `phoneSpeech.voices()`. Nothing to download         |

Pass a `signal` to stop. A stopped speech run rejects with the code `'stopped'`.

`model` takes a name from the list below, an `https` link to any `.gguf` file, or a file path on the phone.

| Name               | Does               | Download |
| ------------------ | ------------------ | -------- |
| `qwen3-0.6b`       | chat               | 382 MB   |
| `lfm2-vl-450m`     | chat with pictures | 323 MB   |
| `all-minilm-l6-v2` | embeddings         | 25 MB    |

## Bring a LiteRT or MLX model

The same `run()` call takes more than GGUF. The file tells it which engine to use:

| Model                        | Runs on                                             |
| ---------------------------- | --------------------------------------------------- |
| `.gguf`                      | llama.cpp, on Android and iPhone                    |
| `.litertlm`                  | Google's LiteRT-LM, on Android and iPhone           |
| a folder with `.safetensors` | Apple's MLX, on iPhone. Pass its first weights file |

LiteRT-LM works out of the box. On iOS, `pod install` downloads Google's engine once.

MLX needs iOS 17 and two steps:

1. Put `$OgaiMLX = true` at the top of your Podfile.
2. In Xcode, add these Swift packages to your app target, at these exact versions: `mlx-swift-lm` 3.33.0 (`MLXLLM`,
   `MLXVLM` and `MLXLMCommon`) and `swift-transformers` 1.4.0 (`Tokenizers`). They carry MLX's GPU programs, and only
   your app target can ship those.

## Load it your way

`run()` loads the model when it needs it. Call `load()` first when you want to choose the moment or the settings, and
to see what the model can do. The next `run()` uses the model as you loaded it:

```ts
const model = await load({
  type: 'chat',
  model: '/path/to/model.gguf',
  devices: ['opencl', 'cpu'], // only these chips, first choice first
  load: { context: 8192, threads: 6 }
});

model.vision; // false
model.tools; // true
model.ran_on; // where it sits, and why

await unload('chat'); // stops the reply, then gives the memory back
```

`load` also takes `batch`, `micro_batch`, `gpu_layers`, `kv_cache`, `flash_attention`, `speculative`, `map_weights`,
`repack`, `prompt_cache_mib` and `chat_template`. Leave out what you don't need, and you get what measured best on
the chip.

A model that can't load throws an `OgaiError`. Its `code` says why (`out_of_memory`, `model_corrupt`,
`engine_outdated`), and `tried` lists every chip and its reason.

## Where it runs

`run()` asks the [OGAI-E router](../router) for a plan, fastest chip first, then loads the model there. If the model
doesn't land on that chip, it moves to the next one before writing a word, and `ran_on.fallback_from` tells you why:

```ts
{
  runtime: 'llama.cpp',
  device: 'cpu',
  planned: { runtime: 'llama.cpp', device: 'opencl' },
  fallback_from: [{ runtime: 'llama.cpp', device: 'opencl', reason: 'This model answers wrongly on the GPU.' }],
  processor_share: 1,
}
```

`processor_share` is how much of the heavy maths the CPU ended up doing. The engine counts that itself, so you can
see when a GPU quietly handed work back.

Want a certain chip? Pin it with `device: 'hexagon'`, `'opencl'`, `'metal'` or `'cpu'`, or ask for a kind with
`device: 'npu'` or `device: 'gpu'`. When you pin a chip, it runs there or you get an error with the reason, so it
never runs somewhere else behind your back. To see the plan without running anything, call `plan(request)`.

It also stays off chips we've seen give wrong answers. The Snapdragon 8 Gen 2's NPU and the 8 Gen 1's GPU both
garbled replies in our tests, so those phones run text on a chip that gets it right, and `ran_on` tells you why. If
you've compared one yourself, for your model on that phone, open it with `verified_devices: ['hexagon']`.

## How fast it is

We ran Qwen3 0.6B with a 455-token prompt in the example app, on real phones, and left `device` on auto:

| Phone             | Chip auto picked | Reads your prompt     | Writes             |
| ----------------- | ---------------- | --------------------- | ------------------ |
| Galaxy S25 Ultra  | NPU (Hexagon)    | 6,240 tokens a second | 90 tokens a second |
| iPhone 17 Pro Max | GPU (Metal)      | 1,742 tokens a second | 81 tokens a second |

On the S25 Ultra the NPU reads your prompt over 8 times faster than the CPU, and auto finds it for you. You can see
every run in [our benchmark data](../../benchmarks/data/react-native.csv).

## Try it

The [example app](example) runs chat on every chip the phone has, plus vision and embeddings, and shows where each
one ran and how fast.

```bash
cd example && npm install
npx react-native run-android   # or: cd ios && pod install && cd .. && npx react-native run-ios
```

## Pictures and clips

`run()` makes pictures (`type: 'image'`) and clips (`type: 'video'`) too. They are off until an app asks for them,
because they build stable-diffusion.cpp from source:

```groovy
// android/build.gradle
ext.ogaiMedia = true

// android/app/build.gradle: Android starts the picture engine from the app's own library folder
android { packagingOptions { jniLibs { useLegacyPackaging = true } } }
```

```ruby
# ios/Podfile
$OgaiMedia = true
```

The Android picture engine answers over the phone's own address, so the app's network security config has to allow
cleartext to `127.0.0.1`. Nothing leaves the phone.

Add `ext.ogaiLocalDream = true` to draw with MNN and Qualcomm NPU picture models too: it adds
[Local Dream](https://github.com/xororz/local-dream), which has [its own licence](local-dream/NOTICE.md), CC BY-NC 4.0,
with no commercial use.

### Check the finished app

A build setting can quietly leave an engine out. This opens the built app, lists the engines inside, and fails when one
you need is missing or has lost a part, such as its NPU files:

```bash
node node_modules/@ogai/react-native/scripts/check-app-engines.mjs app-release.apk --needs stable-diffusion.cpp,local-dream
```

Add `--no-reporting` to also fail when something reports to its maker, such as Sentry or Firebase Analytics. Google's ML
Kit is fine while your Android manifest leaves its event uploader without a place to send.

It reads `.apk`, `.aab`, `.ipa` and `.xcarchive`. Run it in your release script, after the build and before the upload.

Everything else is MIT, and it's built by the team behind Off Grid AI.
