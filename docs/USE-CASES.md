# What you can build with OGAI-E

Your app can do all of this on your user's own computer. It costs you nothing each time they use it, and their files stay
with them.

Start the server once, add the package, and every example here runs as it is:

```bash
npx ogai-e
```

```bash
npm install @ogai/sdk
```

## Read any receipt, scan or screenshot

Your users snap a picture, and your app has every word and price.

![A receipt goes in, and every word and price comes out as text](media/build/read-a-receipt.webp)

**You could build** an expenses app, an invoice inbox, or a search box for old screenshots.

```js
import fs from "node:fs";
import { Ogai } from "@ogai/sdk";
const ogai = new Ogai();

const { text } = await ogai.ocr({ image: fs.readFileSync("receipt.png", "base64") });
console.log(text);
```

The model that reads is small, so it runs on any computer. You also get the place of each line on the page, so you can
highlight it. [Every option](API.md#reading-pages)

## Send every message to the right place

You write the list, and it picks the best match for each message.

![A customer asks for their money back, and OGAI-E picks refunds](media/build/sort-a-message.webp)

**You could build** a support inbox, a lead sorter, or a folder that files itself.

```js
import fs from "node:fs";
import { Ogai } from "@ogai/sdk";
const ogai = new Ogai();

await ogai.pull("Qwen3-4B-Instruct-2507-GGUF"); // the first time only
const { items } = await ogai.label("Where should this go?", ["refunds", "sales", "spam"], {
  text: "My order never came and I want my money back.",
  model: "Qwen3-4B-Instruct-2507-GGUF",
});
console.log(items[0].label); // refunds
```

You get a score for each answer, so you can send the unsure ones to a person. Pick a chat model of 4B or more, because
small ones guess wrong more often. [Every option](API.md#labels)

## Know who said what

Give it a recording, and you see each person and the moment they spoke.

![A recording of two people, split into who spoke and when](media/build/who-spoke.webp)

**You could build** meeting notes, podcast transcripts, or call reviews for a sales team.

```js
import fs from "node:fs";
import { Ogai } from "@ogai/sdk";
const ogai = new Ogai();

const { items } = await ogai.run({
  type: "label",
  model: "speakers",
  input: { audio: fs.readFileSync("meeting.wav", "base64") },
});
for (const turn of items) {
  console.log(turn.label, turn.start.toFixed(1), "to", turn.end.toFixed(1), "seconds");
};
```

Each person gets a name like `S1`, and you get the second they started and stopped. Add `transcribe()` for the words, and
you have meeting notes. [Every option](API.md#who-speaks-when)

## Change a photo by asking

Say what you want different, and the rest of the photo stays the same.

![A red bicycle turns green, and the blue wall behind it stays the same](media/build/edit-a-photo.webp)

**You could build** a photo editor, product shots in every colour, or a room planner.

```js
import fs from "node:fs";
import { Ogai } from "@ogai/sdk";
const ogai = new Ogai();

await ogai.pull("Flux-2-Klein-4B"); // the first time only
const photo = "data:image/png;base64," + fs.readFileSync("bike.png", "base64");
const { image } = await ogai.run({
  type: "image",
  model: "Flux-2-Klein-4B",
  input: { prompt: "make the bicycle green", input_references: [photo] },
});
fs.writeFileSync("green-bike.png", image);
```

FLUX.2 klein is a 16 GB download, and it runs best on a graphics card. You can give it up to 4 pictures to work from.
[Every option](API.md#pictures)

## Turn one line into a clip

Your users describe it, and they get a video they can post.

![One line of text becomes a clip of waves on a beach at sunset](media/build/make-a-clip.webp)

**You could build** a social post maker, story videos for kids, or ads for a small shop.

```js
import fs from "node:fs";
import { Ogai } from "@ogai/sdk";
const ogai = new Ogai();

await ogai.pull("Wan2.2-TI2V-5B-Turbo-Q4_K_S"); // the first time only
const { video } = await ogai.video("waves on a beach at sunset", { model: "Wan2.2-TI2V-5B-Turbo-Q4_K_S" });
fs.writeFileSync("waves.mp4", video);
```

Wan 2.2 runs best on a graphics card. [Every option](API.md)

## Put two together, and you have a product

| You build | Use these |
| --- | --- |
| **Meeting notes** | `speakers` for who spoke, `stt` for the words, `chat` for the summary |
| **A support inbox** | `label` to sort each message, `rerank` to find the right help page, `chat` to draft the reply |
| **An expenses app** | `ocr` to read the receipt, `label` to pick the category |
| **A product studio** | `image` to make the photo in every colour, `video` to bring it to life |
| **A voice assistant** | a wake word, `stt` to listen, `chat` to think, `tts` to talk back |
| **Search for a company's files** | `ocr` for the scans, `embed` to find them, `rerank` to put the best one first |

Building for phones? [React Native](../packages/react-native/README.md) does chat, search, speech, voices, pictures and
clips inside your app.

We filmed these on a Linux computer with an NVIDIA card, and cut the waits while a model loads or a picture is being
made. Both voices in the recording were made with OGAI-E, and the receipt is made up.
