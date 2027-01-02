#!/usr/bin/env node
// Runs what the README promises against a server that is up, through the packages a new user installed.
//
//   node scripts/release/try-readme.mjs <folder with node_modules> [port]
//
// Exits 1 when a promise fails. A picture or a clip needs a model of several GB, so those two are asked for only
// with TRY_PICTURES=1.
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const [folder, port = '17878'] = process.argv.slice(2);
const installed = createRequire(path.join(path.resolve(folder), 'index.js'));
const { Ogai } = installed('@ogai/sdk');
const base = `http://127.0.0.1:${port}`;
const ogai = new Ogai({ baseURL: base, timeoutMs: 1_200_000 });
const page = fs.readFileSync(path.join(import.meta.dirname, 'page.png')).toString('base64');

let failed = 0;
/** One line of plain text, whatever a server answered. */
const line = text =>
  String(text)
    .replace(/[^\x20-\x7e]+/g, ' ')
    .slice(0, 300);
async function promise(name, work) {
  const start = Date.now();
  try {
    const said = await work();
    console.log(`ok    ${name} (${Date.now() - start} ms) ${line(JSON.stringify(said) ?? '')}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name} (${Date.now() - start} ms) ${line(error.message)}`);
  }
}
function need(fact, otherwise) {
  if (!fact) throw new Error(otherwise);
}
/** Waits as long as curl does. Node's fetch gives up when a slow computer needs over 5 minutes for a whole answer. */
async function post(route, body, type = 'application/json') {
  const { status, text } = await new Promise((resolve, reject) => {
    const call = http.request(base + route, { method: 'POST', headers: { 'content-type': type } }, async reply => {
      try {
        resolve({ status: reply.statusCode, text: Buffer.concat(await reply.toArray()).toString('utf8') });
      } catch (error) {
        reject(error);
      }
    });
    call.on('error', reject);
    call.end(JSON.stringify(body));
  });
  need(status >= 200 && status < 300, `${status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** A mono 16-bit WAV at 16 kHz, which the server reads with no other tool. Each value lies between its two neighbours. */
function at16k(wav) {
  const rate = wav.readUInt32LE(24);
  const start = wav.indexOf('data') + 8;
  const from = (wav.length - start) >> 1;
  const count = Math.floor((from * 16_000) / rate);
  const out = Buffer.alloc(44 + count * 2);
  wav.copy(out, 0, 0, 36);
  out.writeUInt32LE(36 + count * 2, 4);
  out.writeUInt32LE(16, 16);
  out.writeUInt32LE(16_000, 24);
  out.writeUInt32LE(32_000, 28);
  out.write('data', 36);
  out.writeUInt32LE(count * 2, 40);
  const sample = index => wav.readInt16LE(start + Math.min(index, from - 1) * 2);
  for (let i = 0; i < count; i++) {
    const at = (i * rate) / 16_000;
    const before = Math.floor(at);
    const value = sample(before) + (sample(before + 1) - sample(before)) * (at - before);
    out.writeInt16LE(Math.round(value), 44 + i * 2);
  }
  return out;
}

let speech;
await promise('the first command in the README', async () => {
  // curl's own content type, as in the README.
  const asCurl = 'application/x-www-form-urlencoded';
  const reply = await post('/v1/run', { type: 'chat', model: 'lfm3', input: 'Plan a weekend in Lisbon' }, asCurl);
  need(/lisbon/i.test(JSON.stringify(reply)), 'the answer is not about Lisbon');
  return reply.ran_on;
});
await promise("OpenAI's chat route", () =>
  post('/v1/chat/completions', { model: 'lfm3', messages: [{ role: 'user', content: 'Say hi' }], max_tokens: 20 })
);
await promise('chat, word by word', async () => {
  const stream = await ogai.stream('Count to five');
  let pieces = 0;
  for await (const words of stream.textStream()) if (words) pieces++;
  need(pieces > 2, `it came in ${pieces} pieces`);
  return pieces;
});
await promise('a voice', async () => {
  const { audio } = await ogai.speak('Your order is on its way. It should reach you on Friday morning.');
  need(audio.byteLength > 20_000, `${audio.byteLength} bytes of sound`);
  speech = at16k(Buffer.from(audio));
  return speech.length;
});
await promise('speech to text', async () => {
  const { text } = await ogai.transcribe(speech, { filename: 'speech.wav', model: 'Whisper-Base' });
  need(/order/i.test(text), `it heard: ${text}`);
  return text;
});
await promise('search by meaning', async () => {
  const { vectors } = await ogai.embed(['a red apple', 'a green pear']);
  need(vectors.length === 2, `${vectors.length} vectors`);
  return vectors[0].length;
});
await promise('best match first', async () => {
  const { results } = await ogai.rerank('best fruit for pie', ['a car', 'an apple', 'a brick']);
  need(results[0].index === 1, `it put ${results[0].index} first`);
  return results.length;
});
await promise('sorting', async () => {
  const { items } = await ogai.label('Is this about fruit?', ['yes', 'no'], { text: 'I ate an apple and a pear.' });
  // Which answer is right depends on the model, and this one is small. A score for each answer is what the API promises.
  const total = items.reduce((sum, item) => sum + item.score, 0);
  need(items.length === 2 && Math.abs(total - 1) < 0.001, `the scores add up to ${total}`);
  return items;
});
await promise('who said what', async () => {
  const { items } = await ogai.run({
    type: 'label',
    model: 'speakers',
    input: { audio: speech.toString('base64') }
  });
  need(items.length > 0, 'nobody was heard');
  return items;
});
await promise('document reading', async () => {
  const { text } = await ogai.ocr({ image: `data:image/png;base64,${page}` });
  need(text.includes('1284.50'), `it read: ${text}`);
  return text;
});
await promise('a wake word', async () => {
  const { vectors } = await ogai.run({
    type: 'embed',
    model: 'openwakeword',
    input: { audio: speech.toString('base64') }
  });
  need(vectors.length > 0, 'no numbers came back');
  return vectors.length;
});
if (process.env.TRY_PICTURES) {
  await promise('a picture', async () => {
    const { image } = await ogai.image('a red bicycle against a blue wall', { model: 'SD-Turbo-GGUF' });
    need(image.byteLength > 10_000, `${image.byteLength} bytes`);
    return image.byteLength;
  });
  await promise('a clip', async () => {
    const { video } = await ogai.video('waves on a beach at sunset', { model: 'Wan2.2-TI2V-5B-Turbo-Q4_K_S' });
    need(video.byteLength > 10_000, `${video.byteLength} bytes`);
    return video.byteLength;
  });
}
console.log(failed ? `${failed} promises failed` : 'every promise kept');
process.exitCode = failed ? 1 : 0;
