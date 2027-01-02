# What's new in OGAI-E

## 0.6.1

- A Wan 2.2 clip's card memory is known, and the films show the example as written
- fix: a picture that fails because the person left the app is cut off on every iPhone engine, not wrong
- fix: the repeat penalty reaches LiteRT and MLX, so a small model does not write in circles
- fix: a clip a little short of memory waits a few seconds for what is on its way back, also with nothing left to unload
- fix: an engine pack an app may no longer use is deleted, and the rejected ones stay known
- The clip example draws at the model's own size, and suggests the 4-step model
- fix: the rest of a LiteRT answer is asked for on the engine's own actor, and a stop then ends it
- fix: an answer on an iPhone goes on from its last word when the person is back
- test: an answer cut off when the app leaves goes on from its last word
- test: the native method list is read without a slow pattern
- wip: a reply the person leaves on iPhone goes on when they are back
- fix: the tiny decoder keeps its memory from part to part, so a clip in parts is the clip in one piece
- The first engine download waits out a dropped connection and carries on
- fix: a clip no longer flashes where the tiny decoder starts its second part
- fix: an iPhone picture stops before iOS takes the graphics chip away
- fix: a picture an iPhone cuts off in the background says so, and no slower chip is tried
- feat: an app can say that this install takes engines only with the app, as on Google Play
- test: the 32-at-a-time rule is read under its new name
- feat: an Android clip's start says its free memory, its GPU budget and where each part runs, in the phone's own log
- fix: Cancel ends a clip within seconds on a slow phone, not after a minute
- fix: a clip's step goes to the iPhone's GPU as 33 short jobs, not one long one
- fix: an iPhone app that was closed in the middle of a clip opens its card again
- fix: after a GPU reset the next picture is made on the GPU again
- fix: a video whose GPU is reset fails with the reason, never saved as noise

## 0.6.0

You can add pictures, video, speech and voices to your phone app now, and your server reads documents and sorts anything
you send it. Every package has the same version number from here on, so you always know which ones go together.

**On computers (`npx ogai-e`)**

- You can read the words in a receipt, a scan or a screenshot with `type: "ocr"`.
- You can sort messages, tickets and files with `type: "label"`, and the model `speakers` tells you who spoke when.
- Your app can listen for its own wake word with `openwakeword`, and fix grammar with a small T5 model.
- You can make a clip from words or a picture, edit a photo, and watch a picture as it's drawn.
- Intel Macs get their own engines, and so do NVIDIA cards on Windows.
- Code written for Anthropic's API, or for OpenAI's Responses API, runs on your machine too once the model is loaded.
- A voice starts with the first sentence, so your users don't wait for a long text.
- You can add a model file you already have, and if it won't load you get the reason in plain words.
- Open `/docs` on your server for examples you can paste.
- See five things you can build, with the code for each, in `docs/USE-CASES.md`.

**On phones with React Native (`@ogai/react-native`)**

- Your app can make pictures and clips, write down speech, talk back and sort things, all in airplane mode.
- You can bring LiteRT-LM models to Android and iPhone, and MLX models to iPhone.
- OGAI-E checks that a model fits in memory before it loads, and frees another one when that helps.
- When your user presses Stop, they keep the words they already have.

**JavaScript (`@ogai/sdk`) and Python (`ogai`)**

- `label()` and `ocr()` are here.
- You can load and unload models yourself, and in JavaScript you can show a picture as it's drawn.
- Errors tell you what happened and what to do next, with a code your app can read.
- `pull()` waits for a big model for as long as the download takes.

**Kotlin and Swift**

- You get a newer llama.cpp engine, and Google's Tensor G6 is on the list of chips it knows.

**Router (`@ogai/router`)**

- One reader finds the tool calls in any model's answer, and it never runs the examples or code in that answer.
