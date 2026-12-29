# OGAI-E

**Put AI in every user's hands, with no cloud bill to pay for it.**

Chat, voice, search, pictures and video, running on the devices your users already own. They get answers in an
instant, their data stays with them, and you can grow to a million users without paying for a single message.

```bash
npx ogai-e
```

**[See it in action](https://off-grid-ai.github.io/ogai-e/)** · **[Add it to your app](#put-it-in-your-app)** · **[See the benchmarks](benchmarks/README.md)**

![A steam train at sunset, a dog running on a beach, a woman by the sea and a walk through Tokyo at night, all made with OGAI-E](docs/media/made-with-ogai-e.webp)

<p align="center"><em>All made on our own computer with OGAI-E, and the cloud bill was zero.</em></p>

## Give your users more, and keep what you earn

| Add this | Your users love it because | You win because |
|---|---|---|
| **Chat** | Answers start the moment they hit send, and they can ask about a photo too | Your most active users are now your best users, because they cost you nothing extra |
| **AI on the phone** | It works on a plane, on the subway and anywhere else the signal drops | Your app keeps going where cloud apps stop |
| **Search by meaning** | They find the right file from half a memory of it | You can say yes to customers who won't put their files in the cloud |
| **Speech to text** | An hour of talking is typed up in about 20 seconds | You can give away what others charge for by the minute |
| **A voice** | Your app talks to them, and it sounds human | You can read every screen aloud and never pay by the word |
| **Pictures** | A new idea shows up about every second | They can play all day, and you never have to sell credits |
| **Video** | One sentence turns into a clip in seconds | You can offer video for free and still make money |
| **AI for a whole team** | Everyone gets an answer at once, with no waiting in line | One graphics card does the work of nearly four |

## The fastest way to run AI on what people own

![OGAI-E reads 1.4 times faster than Qualcomm's own engine on a Galaxy S25 Ultra, and does nearly 4 times the work of llama.cpp for 64 people at once](docs/media/faster.svg)

On a Galaxy S25 Ultra, OGAI-E beats Qualcomm's own engine on Qualcomm's own chip. On an NVIDIA card it makes a
picture in under a second, and it scores twice what llamafile does on LocalScore.

You get that speed without tuning anything, because OGAI-E finds the fastest chip in each device and uses it. We put
it up against 22 other engines, and it's the only one that runs every kind of AI on Mac, Windows, Linux, iPhone and
Android. [See all of them side by side](benchmarks/README.md).

<table>
<tr>
<td width="50%"><img src="benchmarks/media/2026-12-28/linux-klein-1024.jpg" alt="A fox in the snow at sunset, made with OGAI-E"></td>
<td width="50%"><img src="benchmarks/media/2026-12-25/onecore-picture.jpg" alt="A red bicycle against a blue wall, made with OGAI-E"></td>
</tr>
</table>

## One call does all of it

```bash
curl http://127.0.0.1:17878/v1/run -d '{"type":"chat","model":"lfm3","input":"Plan a weekend in Lisbon"}'
```

Change `chat` to `image`, `video`, `tts` or `stt` and you've added a whole new feature. Already using OpenAI? Change
the base URL and keep the rest of your code. The full API is in [docs/API.md](docs/API.md).

It already powers [Off Grid AI](https://getoffgridai.co), and it's MIT, so you can build your business on it.

## Get started

```bash
npx ogai-e
```

One command and you're running on your Mac, Windows or Linux machine. It picks up your chip, downloads the engines
built for it, and serves `/v1/run` plus the OpenAI routes on `http://127.0.0.1:17878`, so any OpenAI app works
with a new base URL. Ask for a model you don't have and it downloads on first use.

No Node.js? Grab the single file for your machine from the [releases](https://github.com/off-grid-ai/ogai-e/releases).
On an Apple silicon Mac or a Linux PC, `brew install off-grid-ai/tap/ogai-e` works too. Everything else is in the
[server README](packages/server/README.md).

## Put it in your app

Pick what you build with, and you can have AI running in your app today:

| You're building with | Add it | Guide |
|---|---|---|
| JavaScript or TypeScript | `npm install @ogai/sdk` | [npm](https://www.npmjs.com/package/@ogai/sdk) · [README](packages/sdk-js/README.md) |
| Python | `pip install ogai` | [PyPI](https://pypi.org/project/ogai/) · [README](python/README.md) |
| React Native | `npm install @ogai/react-native @ogai/llama.rn @dr.pogodin/react-native-fs` | [npm](https://www.npmjs.com/package/@ogai/react-native) · [README](packages/react-native/README.md) |
| Swift, for iPhone | `.package(url: "https://github.com/off-grid-ai/ogai-e", from: "0.1.0")` | [README](swift/README.md) |
| Kotlin, for Android | `implementation("com.github.off-grid-ai:ogai-e:kotlin-0.1.3")` | [JitPack](https://jitpack.io/#off-grid-ai/ogai-e) · [README](kotlin/README.md) |

The JavaScript and Python packages talk to the server you started above. The phone ones run the AI inside your app,
so it keeps working in airplane mode.

Already have your own engines? `npm install @ogai/router` sends each request to the fastest chip your user has, and
tells you where it ran. It's on [npm](https://www.npmjs.com/package/@ogai/router), with a
[README](packages/router/README.md).

## Build the engines yourself

```bash
git clone --recurse-submodules https://github.com/off-grid-ai/ogai-e.git
```

## Licence

This repo is MIT, and each engine keeps its own licence. Chip makers' NPU SDKs never ship in here. When a chip
needs one, it loads as an optional plugin.

Thanks to the projects this is built on: [llama.cpp](https://github.com/ggml-org/llama.cpp),
[llama.rn](https://github.com/mybigday/llama.rn), [Lemonade](https://github.com/lemonade-sdk/lemonade),
[ort-server](https://github.com/lemonade-sdk/ort-server), [Anemll](https://github.com/Anemll/Anemll) and
[vLLM](https://github.com/vllm-project/vllm). Our fixes go back to them.
