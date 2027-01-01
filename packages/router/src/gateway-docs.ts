/**
 * How to use a Gateway, told by the Gateway itself: `GET /docs` is this page, and an app can show the same
 * examples on its own screen. One file, nothing loaded from the internet, so it reads the same offline.
 * Every example is one `POST /v1/run` request, and the tests send each through `readGatewayRun`.
 */
import type { EngineType } from './engine/contract';

/** Stands where the key goes. A docs page is open to read, so it never holds the real one. */
export const GATEWAY_KEY_PLACEHOLDER = 'YOUR_KEY';

export interface GatewayExample {
  type: EngineType;
  title: string;
  /** What comes back, in a sentence. */
  reply: string;
  /** Ready to paste in a terminal. */
  curl: string;
}

interface Sample {
  title: string;
  reply: string;
  input: Record<string, unknown>;
  /** A file sent with the request, as a form. */
  file?: string;
  /** What to do with the reply, after the request. */
  then?: string;
}

const savePicture = (name: string): string => ` | jq -r '.data[0].b64_json' | base64 -d > ${name}`;

const SAMPLES = {
  chat: {
    title: 'Chat',
    reply: 'The answer is in choices[0].message.content. Add "stream": true to get it word by word.',
    input: { messages: [{ role: 'user', content: 'Give me three names for a cat.' }] }
  },
  image: {
    title: 'Make a picture',
    reply: 'The picture comes back as base64 in data[0].b64_json. This saves it as picture.png.',
    input: { prompt: 'A lighthouse at sunset, watercolour' },
    then: savePicture('picture.png')
  },
  video: {
    title: 'Make a video',
    reply: 'The clip comes back as base64 in data[0].b64_json. This saves it as clip.mp4. It can take several minutes.',
    input: { prompt: 'Waves rolling onto a beach' },
    then: savePicture('clip.mp4')
  },
  stt: {
    title: 'Turn a recording into text',
    reply: 'The words are in text. Send WAV, MP3 or M4A.',
    input: {},
    file: 'recording.wav'
  },
  tts: {
    title: 'Read text aloud',
    reply: 'The reply is the sound itself. This saves it as speech.wav.',
    input: { input: 'Good morning. Your train leaves at nine.' },
    then: ' -o speech.wav'
  },
  embed: {
    title: 'Search by meaning',
    reply: 'One list of numbers for each text, in data[].embedding. Texts that mean the same are close together.',
    input: { input: ['How do I reset my password?', 'I forgot my login'] }
  },
  rerank: {
    title: 'Put results in order',
    reply: 'The best match comes first in results, each with its place in your list (index).',
    input: { query: 'How do I get a refund?', documents: ['Our opening hours', 'Refunds take five days'] }
  }
} satisfies Partial<Record<EngineType, Sample>>;

/** The kinds of AI a Gateway explains, in the order it explains them. */
export const GATEWAY_EXAMPLE_TYPES = Object.keys(SAMPLES) as (keyof typeof SAMPLES)[];

/** In single quotes for a shell, whatever is inside. */
const quoted = (value: string): string => "'" + value.replace(/'/g, "'\\''") + "'";

/** One ready request for each kind of AI. `baseUrl` ends in /v1. */
export function gatewayExamples(baseUrl: string, key = GATEWAY_KEY_PLACEHOLDER): GatewayExample[] {
  return GATEWAY_EXAMPLE_TYPES.map(type => {
    const { title, reply, input, file, then = '' }: Sample = SAMPLES[type];
    const request = JSON.stringify({ type, input });
    const body = file
      ? ['-F ' + quoted(`request=${request}`), `-F file=@${file}`]
      : [`-H 'Content-Type: application/json'`, `-d ${quoted(request)}`];
    const lines = [`curl ${baseUrl}/run`, `-H 'Authorization: Bearer ${key}'`, ...body];
    return { type, title, reply, curl: lines.join(' \\\n  ') + then };
  });
}

/** For code that already talks to OpenAI: only the address and the key change. */
export function gatewayOpenAiExample(baseUrl: string, key = GATEWAY_KEY_PLACEHOLDER): string {
  return `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="${key}")
reply = client.chat.completions.create(
    model="local",
    messages=[{"role": "user", "content": "Hello"}],
)
print(reply.choices[0].message.content)`;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const html = (value: string): string => value.replace(/[&<>"']/g, ch => ESCAPES[ch]);

const OPENAI_PATHS: readonly (readonly [path: string, what: string])[] = [
  ['/chat/completions', 'Chat'],
  ['/images/generations', 'Pictures'],
  ['/audio/transcriptions', 'A recording into text'],
  ['/audio/speech', 'Text read aloud, as WAV: send "response_format": "wav"'],
  ['/embeddings', 'Search by meaning'],
  ['/rerank', 'Put results in order'],
  ['/models', 'The models it can run now (GET)']
];

const ERRORS: readonly (readonly [status: string, what: string])[] = [
  ['400', 'Something in the request is missing or wrong. The message says what.'],
  ['401', 'The key is missing or wrong.'],
  ['402', 'That kind of AI needs Off Grid AI Pro.'],
  ['409', 'No model is ready for that, or you named one that is not chosen. The message says what to do.'],
  ['503', 'It is busy with something else. Try again in a moment.']
];

const code = (value: string): string =>
  `<div class="code"><button type="button">Copy</button><pre><code>${html(value)}</code></pre></div>`;
const row = ([name, what]: readonly [string, string], prefix: string): string =>
  `<tr><td><code>${html(prefix + name)}</code></td><td>${html(what)}</td></tr>`;
const rows = (list: readonly (readonly [string, string])[], prefix = ''): string =>
  `<table>${list.map(line => row(line, prefix)).join('')}</table>`;

const STYLE = `:root{color-scheme:light dark;--bg:#fff;--card:#f5f5f5;--text:#171717;--soft:#5c5c5c;--line:#e5e5e5;--go:#047857}
@media(prefers-color-scheme:dark){:root{--bg:#0a0a0a;--card:#161616;--text:#ededed;--soft:#a3a3a3;--line:#262626;--go:#34d399}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:48px 24px 96px}h1{font-size:28px;line-height:1.15;font-weight:400;margin:0 0 8px}
h2{font-size:20px;font-weight:500;margin:48px 0 8px}h3{font-size:16px;font-weight:500;margin:32px 0 4px}p{margin:0 0 12px;color:var(--soft)}
code,pre,input{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px}
.code{position:relative;background:var(--card);border-radius:12px}pre{margin:0;padding:16px 80px 16px 16px;white-space:pre-wrap}code{overflow-wrap:anywhere}
button{position:absolute;top:8px;right:8px;min-height:32px;padding:0 12px;border:0;border-radius:8px;background:var(--bg);color:var(--go);font:500 14px system-ui,sans-serif;cursor:pointer}
label{display:block;margin:24px 0 8px}input{width:100%;min-height:44px;padding:0 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text)}
table{width:100%;border-collapse:collapse}td{padding:12px 16px 12px 0;border-top:1px solid var(--line);vertical-align:top}td+td{color:var(--soft);padding-right:0}td code{display:inline-block;min-width:3ch}`;

/** Copies an example, and writes a pasted key into all of them. The key stays in the page. */
const SCRIPT = `const blocks=[...document.querySelectorAll('pre code')].map(el=>({el,text:el.textContent}));
document.getElementById('key').addEventListener('input',e=>{const key=e.target.value.trim()||'${GATEWAY_KEY_PLACEHOLDER}';
for(const b of blocks)b.el.textContent=b.text.split('${GATEWAY_KEY_PLACEHOLDER}').join(key)});
for(const button of document.querySelectorAll('button'))button.addEventListener('click',()=>{const range=document.createRange();
range.selectNodeContents(button.parentElement.querySelector('code'));const picked=getSelection();picked.removeAllRanges();picked.addRange(range);
button.textContent=document.execCommand('copy')?'Copied':'Press copy';setTimeout(()=>{button.textContent='Copy'},1500)});`;

/** The whole page a Gateway answers `GET /docs` with. `baseUrl` ends in /v1. */
export function gatewayDocsPage(baseUrl: string): string {
  const examples = gatewayExamples(baseUrl)
    .map(({ title, reply, curl }) => `<h3>${html(title)}</h3><p>${html(reply)}</p>${code(curl)}`)
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';base-uri 'none';form-action 'none'">
<title>Off Grid AI Gateway</title><style>${STYLE}</style></head><body><main>
<h1>Use this device's AI from your own apps</h1>
<p>Send a request from anything on the same Wi-Fi, and the models on this device answer it.</p>
<h2>Connect an app</h2><p>Any app that lets you set an OpenAI address works. Give it these two things, and any model name.</p>
${rows([
  [baseUrl, 'Base URL'],
  [GATEWAY_KEY_PLACEHOLDER, 'The key, from the Gateway screen in Off Grid AI']
])}
<label for="key">Paste your key to fill in the examples below. It stays on this page.</label>
<input id="key" autocomplete="off" spellcheck="false" placeholder="ogk_...">
<h2>One address for every kind of AI</h2>
<p>Send everything to <code>POST /v1/run</code>. "type" says what you want, "input" holds what to work on. Leave "model" out to use the one chosen on the device.</p>
${examples}
<h2>Already using OpenAI?</h2><p>Keep your code. Change the address and the key.</p>${code(gatewayOpenAiExample(baseUrl))}
<p></p>${rows(OPENAI_PATHS, '/v1')}
<h2>Where it ran</h2><p>Replies say which chip did the work in "ran_on". For sound and plain text it's in the x-ogai-ran-device header.</p>
<h2>When something goes wrong</h2>${rows(ERRORS)}
</main><script>${SCRIPT}</script></body></html>`;
}
