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
  input: { messages: [{ role: 'user', content: 'What is the capital of France?' }] },
});

reply.text;    // "The capital of France is Paris."
reply.ran_on;  // { runtime: 'llama.cpp', device: 'hexagon', fallback_from: [] }
```

The first call downloads the model once. After that it runs offline, and your user's words never leave the phone.

## Install

```bash
npm install @ogai/react-native @ogai/llama.rn @dr.pogodin/react-native-fs
```

`@ogai/llama.rn` is the engine. It's llama.cpp built for phones, with the NPU and GPU libraries already compiled in.
`@dr.pogodin/react-native-fs` downloads models. Skip it if you ship your own model files and pass their paths instead.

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

Then rebuild the app, since the package carries a small native module that reads the phone's chip.

The library leaves `android:allowBackup` and `android:usesCleartextTraffic` alone, so set both in your app's own manifest.

## What you can run

**Chat**, with streaming:

```ts
const reply = await run(
  { type: 'chat', model: 'qwen3-0.6b', input: { messages }, params: { max_tokens: 256 } },
  { onToken: token => setText(t => t + token) },
);
```

**Vision**. Send a picture the same way you would to OpenAI:

```ts
const reply = await run({
  type: 'chat',
  model: 'lfm2-vl-450m',
  input: {
    messages: [{
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'file:///path/to/photo.jpg' } },
        { type: 'text', text: 'What is in this photo?' },
      ],
    }],
  },
});
```

**Embeddings**, for search and RAG over your user's own notes and files:

```ts
const { embeddings } = await run({ type: 'embed', model: 'all-minilm-l6-v2', input: { input: ['first text', 'second text'] } });
```

`model` takes a name from the list below, an `https` link to any `.gguf` file, or a file path on the phone.

| Name | Does | Download |
|---|---|---|
| `qwen3-0.6b` | chat | 382 MB |
| `lfm2-vl-450m` | chat with pictures | 323 MB |
| `all-minilm-l6-v2` | embeddings | 25 MB |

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
garbled replies in our tests, so those phones run text on a chip that gets it right, and `ran_on` tells you why.

## How fast it is

We ran Qwen3 0.6B with a 455-token prompt in the example app, on real phones, and left `device` on auto:

| Phone | Chip auto picked | Reads your prompt | Writes |
|---|---|---|---|
| Galaxy S25 Ultra | NPU (Hexagon) | 6,240 tokens a second | 90 tokens a second |
| iPhone 17 Pro Max | GPU (Metal) | 1,742 tokens a second | 81 tokens a second |

On the S25 Ultra the NPU reads your prompt over 8 times faster than the CPU, and auto finds it for you. You can see
every run in [our benchmark data](../../benchmarks/data/react-native.csv).

## Try it

The [example app](example) runs chat on every chip the phone has, plus vision and embeddings, and shows where each
one ran and how fast.

```bash
cd example && npm install
npx react-native run-android   # or: cd ios && pod install && cd .. && npx react-native run-ios
```

## Coming next

Speech-to-text, text-to-speech and pictures are next. They already run through the same router in the
[Off Grid AI](https://getoffgridai.co) app, and they're moving into this package so `run()` covers them too.

It's MIT, and it's built by the team behind Off Grid AI.
