<h1 align="center">Give your users AI, and keep every dollar you earn</h1>

<p align="center">
OGAI-E runs AI on the phones and computers your users already own.<br>
They get answers in an instant, and you can grow to a million users without a cloud bill.
</p>

<p align="center">
<a href="#start-with-one-command"><b>Start with one command</b></a> &nbsp;·&nbsp;
<a href="#see-what-you-can-build">See what you can build</a> &nbsp;·&nbsp;
<a href="#put-it-in-your-app">Add it to your app</a> &nbsp;·&nbsp;
<a href="https://github.com/off-grid-ai/ogai-e/blob/main/benchmarks/README.md">Check the speed</a>
</p>

![A steam train at sunset, a dog running on a beach, a woman by the sea and a walk through Tokyo at night, all made with OGAI-E](https://raw.githubusercontent.com/off-grid-ai/ogai-e/main/docs/media/made-with-ogai-e.webp)

<p align="center"><em>We made all of these on our own computer, and the cloud bill was zero.</em></p>

## See what you can build

We filmed these on our own computer, and each one is a few lines of code.

### Read any receipt, scan or screenshot

Your users snap a picture, and your app has every word and price.

![A receipt goes in, and every word and price comes out as text](https://raw.githubusercontent.com/off-grid-ai/ogai-e/main/docs/media/build/read-a-receipt.webp)

**You could build** an expenses app, an invoice inbox, or a search box for old screenshots. **[Get the code](docs/USE-CASES.md#read-any-receipt-scan-or-screenshot)**

### Send every message to the right place

You write the list, and it picks the best match for each message.

![A customer asks for their money back, and OGAI-E picks refunds](https://raw.githubusercontent.com/off-grid-ai/ogai-e/main/docs/media/build/sort-a-message.webp)

**You could build** a support inbox, a lead sorter, or a folder that files itself. **[Get the code](docs/USE-CASES.md#send-every-message-to-the-right-place)**

### Know who said what

Give it a recording, and you see each person and the moment they spoke.

![A recording of two people, split into who spoke and when](https://raw.githubusercontent.com/off-grid-ai/ogai-e/main/docs/media/build/who-spoke.webp)

**You could build** meeting notes, podcast transcripts, or call reviews for a sales team. **[Get the code](docs/USE-CASES.md#know-who-said-what)**

### Change a photo by asking

Say what you want different, and the rest of the photo stays the same.

![A red bicycle turns green, and the blue wall behind it stays the same](https://raw.githubusercontent.com/off-grid-ai/ogai-e/main/docs/media/build/edit-a-photo.webp)

**You could build** a photo editor, product shots in every colour, or a room planner. **[Get the code](docs/USE-CASES.md#change-a-photo-by-asking)**

### Turn one line into a clip

Your users describe it, and they get a video they can post.

![One line of text becomes a clip of waves on a beach at sunset](https://raw.githubusercontent.com/off-grid-ai/ogai-e/main/docs/media/build/make-a-clip.webp)

**You could build** a social post maker, story videos for kids, or ads for a small shop. **[Get the code](docs/USE-CASES.md#turn-one-line-into-a-clip)**

We cut the waits while a model loads or a picture is being made. **[See more ideas and all the code](docs/USE-CASES.md)**

## Start with one command

```bash
npx ogai-e
```

That sets up your own AI server on your Mac, Windows or Linux machine, with the engines built for your chip. Then ask it
something:

```bash
curl http://127.0.0.1:17878/v1/run \
  -d '{"type":"chat","model":"lfm3","input":"Plan a weekend in Lisbon"}'
```

Already using OpenAI? Change the base URL to `http://127.0.0.1:17878/v1` and your app runs on your own machine.

## What you can give your users

### Help them talk, write and listen

<table>
<tr><th width="230" align="left">You add</th><th width="620" align="left">They get</th></tr>
<tr><td><b>Chat</b></td><td>Answers that start the moment they hit send, and they can ask about a photo too</td></tr>
<tr><td><b>Speech to text</b></td><td>An hour of talking, typed up in about 20 seconds</td></tr>
<tr><td><b>Who said what</b></td><td>Meeting notes that show who was speaking, and when</td></tr>
<tr><td><b>A voice</b></td><td>An app that talks to them and sounds human</td></tr>
<tr><td><b>A wake word</b></td><td>An app that answers when they call it by name</td></tr>
<tr><td><b>Grammar fixes</b></td><td>Clean writing, and their words stay with them</td></tr>
</table>

### Help them find and sort anything

<table>
<tr><th width="230" align="left">You add</th><th width="620" align="left">They get</th></tr>
<tr><td><b>Search by meaning</b></td><td>The right file, even when they only half remember it</td></tr>
<tr><td><b>Best match first</b></td><td>The answer they wanted at the top of the list</td></tr>
<tr><td><b>Document reading</b></td><td>The words from any receipt, scan or screenshot</td></tr>
<tr><td><b>Sorting</b></td><td>Every message, ticket and file in the right place</td></tr>
</table>

### Help them make things

<table>
<tr><th width="230" align="left">You add</th><th width="620" align="left">They get</th></tr>
<tr><td><b>Pictures</b></td><td>A new idea on screen about every second</td></tr>
<tr><td><b>Picture editing</b></td><td>A new version of a photo they already love</td></tr>
<tr><td><b>Video</b></td><td>A clip from one sentence, in seconds</td></tr>
</table>

## Why builders pick it

**You keep what you earn.** Your busiest users cost you the same as your quietest ones, so you can give away what
others charge for by the minute, by the page or by the picture.

**You can sell to careful customers.** Their files stay on their own devices, so law firms and clinics can say yes.

**Your app works anywhere.** It keeps going on a plane, on the subway and everywhere else the signal drops.

**One graphics card looks after a whole team.** With 64 people asking at once, it does nearly four times the work
llama.cpp does on the same card, so nobody waits in line.

**[Try it on your own machine](#start-with-one-command)**

## Your users will feel the speed

![OGAI-E reads 1.4 times faster than Qualcomm's own engine on a Galaxy S25 Ultra, and does nearly 4 times the work of llama.cpp for 64 people at once](https://raw.githubusercontent.com/off-grid-ai/ogai-e/main/docs/media/faster.svg)

On a Galaxy S25 Ultra, OGAI-E beats Qualcomm's own engine on Qualcomm's own chip. On an NVIDIA card, it makes a
picture in under a second. You don't have to tune a thing, because it finds the fastest chip in each device and uses it.

We put it next to 22 other engines, and it's the only one that runs every kind of AI on Mac, Windows, Linux, iPhone
and Android. **[See all of them side by side](benchmarks/README.md)**

<table>
<tr>
<td width="50%"><img src="benchmarks/media/2026-12-28/linux-klein-1024.jpg" alt="A fox in the snow at sunset, made with OGAI-E"></td>
<td width="50%"><img src="benchmarks/media/2026-12-25/onecore-picture.jpg" alt="A red bicycle against a blue wall, made with OGAI-E"></td>
</tr>
</table>

## Learn one call, and you can ship all of it

Change `type`, and you've added a new feature.

| `type` | You send | You get back |
|---|---|---|
| `chat` | messages and photos | a reply, word by word if you like |
| `stt` | a recording | the words |
| `tts` | words | a voice |
| `embed` | text | what you need for search by meaning |
| `rerank` | a question and some documents | the best match first |
| `label` | a text and your list of answers | a score for each answer |
| `label`, with the model `speakers` | a recording | who spoke, and when |
| `ocr` | a scan, a photo or a screenshot | the words, and where each one sits |
| `image` | an idea, or a picture to work from | a picture |
| `video` | an idea | a clip |

You can bring the models you like from Hugging Face or your own disk. Every reply tells you which chip did the work, so
you always know what your users are getting. **[Read the full API](docs/API.md)**

## Put it in your app

Pick what you build with, and you can have AI running in your app today.

| You're building with | Add this | You can ship |
|---|---|---|
| **JavaScript or TypeScript** | `npm install @ogai/sdk` | [Everything above, on computers](packages/sdk-js/README.md) |
| **Python** | `pip install ogai` | [Everything above, on computers](python/README.md) |
| **React Native** | `npm install --save-exact @ogai/react-native @ogai/llama.rn@0.13.0-b13705.16 @dr.pogodin/react-native-fs` | [Chat, search, sorting, speech, pictures and video, on phones](packages/react-native/README.md) |
| **Swift** | `.package(url: "https://github.com/off-grid-ai/ogai-e", from: "0.6.1")` | [Chat on iPhone](swift/README.md) |
| **Kotlin** | `implementation("com.github.off-grid-ai:ogai-e:kotlin-0.6.1")` | [Chat on Android](kotlin/README.md) |
| **Your own engines** | `npm install @ogai/router` | [Each request on the fastest chip](packages/router/README.md) |

On a phone, the AI runs inside your app, so your users can switch on airplane mode and carry on.

## It's already in people's hands

OGAI-E powers [Off Grid AI](https://getoffgridai.co), on phones and on computers. It's free and MIT licensed, so you can
build your whole business on it.

```bash
npx ogai-e
```

<details>
<summary><b>No Node.js, or want to build it yourself?</b></summary>
<p>Grab the single file for your machine from the <a href="https://github.com/off-grid-ai/ogai-e/releases">releases</a>. On an Apple silicon Mac or a Linux PC,
you can also run <code>brew install off-grid-ai/tap/ogai-e</code>. The
<a href="https://github.com/off-grid-ai/ogai-e/blob/main/packages/server/README.md">server guide</a> has every option.</p>
<p>To build the engines yourself, start here:</p>
<pre><code>git clone --recurse-submodules https://github.com/off-grid-ai/ogai-e.git</code></pre>
</details>

## Thank you

OGAI-E stands on [llama.cpp](https://github.com/ggml-org/llama.cpp), [llama.rn](https://github.com/mybigday/llama.rn),
[Lemonade](https://github.com/lemonade-sdk/lemonade), [ort-server](https://github.com/lemonade-sdk/ort-server),
[Anemll](https://github.com/Anemll/Anemll) and [vLLM](https://github.com/vllm-project/vllm), and our fixes go back to
them. This repo is MIT, and each engine keeps its own licence. Chip makers' own kits never ship in here, so when a chip
needs one, you add it as an optional plugin.
