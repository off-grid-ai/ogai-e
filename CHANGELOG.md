# What's new in OGAI-E

## 0.6.2

- Lint
- ExecuTorch and its threads stay optional for Metro, with a test that asks Metro
- Kokoro: a thread of its own, and a stuck voice is replaced with or without an unload
- Kokoro: a voice that hangs is let go after five seconds, so the next one can speak
- Format
- LiteRT-LM files: say whether a model takes pictures, from its header
- Windows computers get engine pack b13705-ogai20, with the DirectX compiler beside LiteRT
- Windows packs: the DirectX compiler goes beside LiteRT, and a pack without it is refused
- LiteRT: a model the graphics card can't start moves to the processor, and its chats stay there
- Speaker engine: speakrs 0.7.0, which no longer brings in the zip crate
- React Native: the README installs the engine, and a new app built from it is checked before a release
- react-native: one owner for the memory models take, measured at every load and unload
- fix(react-native): a LiteRT model gets a tool's result after its own call
- React Native: say which Kotlin Android needs, and stop early with the two lines to change
- fix: a small phone model calls its tools, asked in the words it was trained on
- Kokoro and picture labels run on ExecuTorch 1.0.0
- fix: a phone chat model whose format leaves the tools out gets them as words
- fix: a graphics card that fills up during an answer is told from an ordinary error on the Vulkan engine too
- Pictures: Qwen-Image can use its maker's guidance step

## 0.6.1

Clips come out right the first time, a big download keeps going when your connection drops, and phones hold on to work
when someone leaves the app.

**On computers (`npx ogai-e`)**

- You can get a fast clip model by its name, `Wan2.2-TI2V-5B-Turbo-Q4_K_S`. It draws in 4 steps, and it's the one
  OGAI-E suggests when you have none.
- If your connection drops during the first engine download, OGAI-E waits and carries on from where it was.
- OGAI-E knows how much memory a Wan 2.2 clip needs on an NVIDIA card, so a smaller card saves memory from the start.

**On phones with React Native (`@ogai/react-native`)**

- On iPhone, an answer goes on from its last word when your user comes back to the app.
- An iPhone picture stops safely when your user leaves the app, and you're told that's why it stopped.
- Long clips keep the same look from part to part, without a flash where the next part starts.
- When your user cancels a clip on a slow phone, it ends within seconds.
- Small LiteRT and MLX models no longer get stuck repeating themselves.
- If the graphics chip resets, you get the reason instead of a video full of noise, and the next picture still uses it.
- Your app can say it only takes new engines with an app update, as Google Play asks.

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
