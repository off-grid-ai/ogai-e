# @ogai/sdk

Put chat, vision, embeddings, pictures, video and voice in your app in three lines. It all runs on your
user's own chip, so you pay nothing per call and nothing leaves their machine.

```ts
import { Ogai } from "@ogai/sdk";
const ogai = new Ogai();
console.log((await ogai.chat("Write a haiku about rain")).text);
```

```bash
npm install @ogai/sdk
```

It finds your server by itself, whether that is `npx ogai-e` on port 17878 or the local API in
[Off Grid AI](https://getoffgridai.co) on port 7878. It has no dependencies and uses the runtime's own `fetch`, so the same code runs in Node 18+, Deno, Bun, Electron and the browser.

Read a receipt, sort a message, tell who spoke, edit a photo or make a clip: **[see what you can build](https://github.com/off-grid-ai/ogai-e/blob/main/docs/USE-CASES.md)**.

## You always know where it ran

Every reply has `ran_on`. It names the engine and the chip that made the answer, and lists anything it
tried first with the reason it moved on.

```ts
const { text, ran_on } = await ogai.chat("Hi", { device: "npu" });
// ran_on = { runtime: "llama.cpp", device: "cuda",
//            fallback_from: [{ runtime: "llama.cpp", device: "npu", reason: "This computer has no NPU engine for chat." }] }
```

When you pin a chip with `device` or `engine`, it runs there or tells you why it can't. It never quietly
runs somewhere else.

## Every kind of AI, one client

```ts
const { text } = await ogai.chat([{ role: "user", content: "What's in this photo?" }]);  // add image_url parts for vision
const { vectors } = await ogai.embed(["a red apple", "a green pear"]);
const { results } = await ogai.rerank("best fruit for pie", ["apple", "kiwi", "pear"]);
const { items } = await ogai.label("Is this spam?", ["yes", "no"], { text: mail }); // items[0] is its pick
const { text: page } = await ogai.ocr({ image: scan });                             // a data: address or base64
const { image } = await ogai.image("a lighthouse at dusk", { size: "1024x1024" });   // bytes, ready to save
const { text: words } = await ogai.transcribe(wavBytes, { filename: "memo.wav" });
const { audio } = await ogai.speak("Your order is on its way.");                    // a WAV file
const clip = await ogai.video("waves on a beach at sunset");                         // Off Grid AI Pro
```

Words show up as the model writes them:

```ts
const stream = await ogai.stream("Tell me a short story");
for await (const words of stream.textStream()) process.stdout.write(words);
console.log(stream.ranOn);
```

## Bring your own model

Already have the file? Add it once and use it by name. Hugging Face files work the same way, with `org/repo:file.gguf`.

```ts
await ogai.pull("my-model", { recipe: "llamacpp", checkpoint: "/models/my-model.gguf" });
const { text } = await ogai.chat("Hi", { model: "my-model" });
await ogai.load("my-model", { context: 16384, kv_cache: "q8_0" });   // optional: set it up your way
await ogai.unload("my-model");   // gives the memory back; it loads again when you next use it
```

If a model won't load, `ModelLoadError` tells you why in plain words, and `err.reason` is the same thing as a code
(`model_corrupt`, `out_of_memory`, `engine_outdated`).

## The one call underneath

Every helper is a typed `run()` on `POST /v1/run`. The request and `ran_on` types come straight from
[`@ogai/router`](https://github.com/off-grid-ai/ogai-e/tree/main/packages/router), the same types the server routes with, and the reply is typed by `type`.

```ts
const reply = await ogai.run({
  type: "chat",
  model: "lfm3",
  provider: { order: ["mlx", "llama.cpp"], sort: "speed" },
  input: { messages: [{ role: "user", content: "hi" }] },
  params: { max_tokens: 64 },
});
```

The full contract is in [docs/API.md](https://github.com/off-grid-ai/ogai-e/blob/main/docs/API.md).

## Errors you can catch by name

```ts
import { ModelNotInstalledError, EnginePinNotMetError, ConnectionError } from "@ogai/sdk";

try {
  await ogai.image("a fox in the snow");
} catch (err) {
  if (err instanceof ModelNotInstalledError) console.log(`Get ${err.suggestedModel} first`);
  else if (err instanceof EnginePinNotMetError) console.log(err.message);
  else if (err instanceof ConnectionError) console.log("Run npx ogai-e, or open Off Grid AI");
  else throw err;
}
```

You also get `AuthenticationError`, `ModelLoadError`, `ProRequiredError`, `NoEngineError` and
`BadRequestError`. Each one carries `status`, `code` and the server's `body`.

## Settings

```ts
new Ogai({
  baseURL: "http://127.0.0.1:17878", // or OGAI_BASE_URL; found by itself when left out
  apiKey: "…",                      // or OGAI_API_KEY, when the app asks for a key
  timeoutMs: 600_000,
});
```

## Already using the OpenAI SDK?

Keep it. Point it at the same server and it works, with the same router picking the chip:

```ts
import OpenAI from "openai";
const openai = new OpenAI({ baseURL: "http://127.0.0.1:17878/v1", apiKey: process.env.OGAI_API_KEY ?? "local" }); // the app: port 7878
```

Use `@ogai/sdk` when you want `ran_on` typed, the typed errors, and pictures, video and voice behind one call.

MIT licensed. Python? `pip install ogai`, see [python/](https://github.com/off-grid-ai/ogai-e/tree/main/python).
