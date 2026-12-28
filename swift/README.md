# OGAI-E for iOS

Run AI on the iPhone itself with one Swift call. It picks the fastest chip, and every answer tells you where it ran.

```swift
import OGAIE

let reply = try await OGAIE.shared.chat(model: modelURL, messages: [.user("Hi")])
print(reply.text)            // the answer
print(reply.ranOn.device)    // "metal"
```

Your users' words never leave the phone, and you don't pay for a single server.

## What you get on an iPhone 17 Pro Max

We ran the example app on a real iPhone 17 Pro Max, with Qwen2.5 0.5B (Q4_0). Same question, same answer, three ways:

| How you call it | Where it ran (`ran_on`) | Answer speed | Prompt reading |
|---|---|---|---|
| `chat(...)`, no chip named | llama.cpp on metal | 157 tokens/s | 648 tokens/s |
| `device: "metal"` | llama.cpp on metal | 163 tokens/s | 1,029 tokens/s |
| `device: "cpu"` | llama.cpp on cpu | 118 tokens/s | 198 tokens/s |

You don't have to pick a chip. Leave it out and you get the GPU, which reads a prompt about 5 times faster than the
CPU. The first call also loads the model, which is why it comes in a little under the pinned Metal run.

## Add it

In Xcode, go to File > Add Package Dependencies and paste `https://github.com/off-grid-ai/ogai-e`. Then add the `OGAIE` product to your app.

Or in `Package.swift`:

```swift
.package(url: "https://github.com/off-grid-ai/ogai-e", from: "0.1.0")
```

It runs on iOS 16 and up. You bring a GGUF model file, from Hugging Face or your own server.

## Every answer says where it ran

```swift
let reply = try await OGAIE.shared.chat(model: url, messages: messages, maxTokens: 256)
reply.ranOn.runtime          // "llama.cpp"
reply.ranOn.device           // "metal"
reply.ranOn.backendReported  // "MTL0", llama.cpp's own name for the chip
reply.ranOn.fallbackFrom     // [] when the first choice ran
reply.usage.tokensPerSecond  // 163.1
```

If a chip can't load the model, OGAI-E moves to the next one and tells you why in `fallbackFrom`. It never switches
chips halfway through an answer. If you pin a chip and it can't run there, you get an error with the reason, so it
never quietly runs somewhere else.

## Stream the answer

```swift
for try await event in OGAIE.shared.stream(model: url, messages: messages) {
  switch event {
  case .token(let text): label.text += text
  case .done(let reply): print(reply.ranOn.device)
  }
}
```

## Choose the chip, or let it choose

```swift
let engine = OGAIE.shared
try await engine.chat(model: url, messages: m, device: "cpu")       // only the CPU
try await engine.chat(model: url, messages: m, device: "gpu")       // the GPU if it can, and it tells you if not
try await engine.chat(model: url, messages: m,
                      provider: ProviderPrefs(order: ["llama.cpp"], sort: "memory"))
let plan = try await engine.plan(RouteRequest(type: "chat", model: "qwen"))   // see the order before you run
```

Embeddings work the same way: `try await engine.embed(model: url, text: "...")`.

## The same rules everywhere

The rules that pick the chip are the same TypeScript the rest of OGAI-E uses (`packages/router`). OGAI-E runs them
inside JavaScriptCore, which is built into iOS, so the router adds about 20 KB to your app. Your iPhone app, your Android
app and your desktop app all pick chips the same way. When we update the speed rankings, your app gets them in
the next version.

The engine is llama.cpp's Metal build from [`@ogai/llama.rn`](https://www.npmjs.com/package/@ogai/llama.rn).

## Try the example

```bash
swift/scripts/fetch-llama.sh
```

```bash
cd swift/Example && OGAIE_TEAM=<your team id> xcodegen generate && open OGAIEExample.xcodeproj
```

Run it on your iPhone and tap "Ask on every chip". It downloads the model once, about 350 MB.

MIT licensed.
