# ogai

Put chat, vision, embeddings, pictures, video and voice in your Python app in three lines. It all runs on
your own chip, so you pay nothing per call and nothing leaves the machine.

```python
from ogai import Ogai

ogai = Ogai()
print(ogai.chat("Write a haiku about rain").text)
```

```bash
pip install ogai
```

It finds your server by itself, whether that is `npx ogai-e` on port 17878 or the local API in
[Off Grid AI](https://getoffgridai.co) on port 7878. Its only dependency is `httpx`, and it comes in sync and async.

Read a receipt, sort a message, tell who spoke, edit a photo or make a clip: **[see what you can build](https://github.com/off-grid-ai/ogai-e/blob/main/docs/USE-CASES.md)**.

## You always know where it ran

Every reply has `ran_on`. It names the engine and the chip that made the answer, and lists anything it
tried first with the reason it moved on.

```python
reply = ogai.chat("Hi", device="npu")
reply.ran_on.runtime  # "llama.cpp"
reply.ran_on.device  # "cuda"
reply.ran_on.fallback_from  # [FallbackStep(runtime="llama.cpp", device="npu", reason="This computer has no NPU engine for chat.")]
```

When you pin a chip with `device` or `engine`, it runs there or tells you why it can't. It never quietly
runs somewhere else.

## Every kind of AI, one client

```python
ogai.chat([{"role": "user", "content": "What's in this photo?"}]).text  # add image_url parts for vision
ogai.embed(["a red apple", "a green pear"]).vectors
ogai.rerank("best fruit for pie", ["apple", "kiwi", "pear"]).results
ogai.label("Is this spam?", ["yes", "no"], text="You won a prize").items[0]  # its pick, with a score
ogai.ocr(open("receipt.png", "rb").read()).text

open("lighthouse.png", "wb").write(ogai.image("a lighthouse at dusk", size="1024x1024").image)
ogai.transcribe(open("memo.wav", "rb").read(), filename="memo.wav").text
open("reply.wav", "wb").write(ogai.speak("Your order is on its way.").audio)
ogai.video("waves on a beach at sunset")  # Off Grid AI Pro
```

Words show up as the model writes them:

```python
stream = ogai.stream("Tell me a short story")
for words in stream.text_stream():
    print(words, end="", flush=True)
print(stream.ran_on)
```

## Async

```python
from ogai import AsyncOgai

async with AsyncOgai() as ogai:
    reply = await ogai.chat("Hi")
    stream = await ogai.stream("Tell me a short story")
    async for words in stream.text_stream():
        print(words, end="")
```

## The one call underneath

Every helper is a `run()` on `POST /v1/run`, with typed dataclasses for the request, the reply and
`ran_on`. They mirror the types in [`@ogai/router`](https://github.com/off-grid-ai/ogai-e/tree/main/packages/router) that the server routes with.

```python
from ogai import RunRequest, Provider

reply = ogai.run(
    RunRequest(
        type="chat",
        model="lfm3",
        provider=Provider(order=["mlx", "llama.cpp"], sort="speed"),
        input={"messages": [{"role": "user", "content": "hi"}]},
        params={"max_tokens": 64},
    )
)
```

The full contract is in [docs/API.md](https://github.com/off-grid-ai/ogai-e/blob/main/docs/API.md).

## Errors you can catch by name

```python
from ogai import ModelNotInstalledError, EnginePinNotMetError, ConnectionError

try:
    ogai.image("a fox in the snow")
except ModelNotInstalledError as err:
    print(f"Get {err.suggested_model} first")
except EnginePinNotMetError as err:
    print(err.message)
except ConnectionError:
    print("Run npx ogai-e, or open Off Grid AI")
```

You also get `AuthenticationError`, `ModelLoadError`, `ProRequiredError`, `NoEngineError` and
`BadRequestError`. Each one carries `status`, `code` and the server's `body`.

## Settings

```python
Ogai(
    base_url="http://127.0.0.1:17878",  # or OGAI_BASE_URL; found by itself when left out
    api_key="…",  # or OGAI_API_KEY, when the app asks for a key
    timeout=600,
)
```

## Already using the OpenAI SDK?

Keep it. Point it at the same server and it works, with the same router picking the chip:

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:17878/v1", api_key=os.environ.get("OGAI_API_KEY", "local")
)  # the app: port 7878
```

Use `ogai` when you want `ran_on` typed, the typed errors, and pictures, video and voice behind one call.

MIT licensed. JavaScript? `npm install @ogai/sdk`, see [packages/sdk-js](https://github.com/off-grid-ai/ogai-e/tree/main/packages/sdk-js).
