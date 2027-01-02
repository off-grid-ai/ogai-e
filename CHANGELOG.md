# What's new in OGAI-E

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
