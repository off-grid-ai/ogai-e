// What a Gateway is asked to run: /v1/run and the OpenAI paths become one request, a pin is never moved quietly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINE_TYPES,
  base64FromBytes,
  gatewayBytesHead,
  gatewayChatChunk,
  gatewayEmbeddings,
  gatewayMedia,
  gatewayModelList,
  gatewayPlacement,
  gatewayRanHeaders,
  gatewayRanOn,
  gatewayRerank,
  parseGatewayRequest,
  readAudioInput,
  readEmbedInput,
  readGatewayChat,
  readGatewayRun,
  readImageInput,
  readRerankInput,
  readSpeechInput,
  readVideoInput,
  wavFromSamples
} from '../dist/index.mjs';

const json = (path, body) =>
  parseGatewayRequest(
    new TextEncoder().encode(
      `POST ${path} HTTP/1.1\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(JSON.stringify(body))}\r\n\r\n${JSON.stringify(body)}`
    )
  ).request;
const run = body => readGatewayRun('run', json('/v1/run', body));

test('/v1/run takes every type, with its pin and preferences', () => {
  for (const type of ENGINE_TYPES) assert.equal(run({ type, input: { a: 1 } }).value.type, type);
  assert.deepEqual(
    run({
      type: 'image',
      model: 'm',
      engine: 'mnn',
      device: 'cpu',
      provider: { sort: 'speed' },
      params: { steps: 4 },
      input: { prompt: 'a fox' }
    }).value,
    {
      type: 'image',
      model: 'm',
      engine: 'mnn',
      device: 'cpu',
      provider: { sort: 'speed' },
      input: { steps: 4, prompt: 'a fox' }
    }
  );
  assert.match(run({ type: 'smell', input: {} }).error, /chat, embed, rerank/);
  assert.equal(run({ type: 'chat' }).ok, false);
  assert.equal(readGatewayRun('run', { headers: {}, body: '{nope', bytes: new Uint8Array() }).ok, false);
});

test('an OpenAI path is the same request in other words', () => {
  assert.deepEqual(readGatewayRun('embeddings', json('/v1/embeddings', { model: 'minilm', input: 'hi' })).value, {
    type: 'embed',
    model: 'minilm',
    input: { model: 'minilm', input: 'hi' }
  });
  assert.equal(readGatewayRun('chat', json('/v1/chat/completions', { stream: true, messages: [] })).value.stream, true);
  assert.equal(readGatewayRun('speech', json('/v1/audio/speech', { input: 'hi' })).value.type, 'tts');
});

test('a recording sent as a form arrives byte for byte, beside its fields', () => {
  const audio = Uint8Array.from([82, 73, 70, 70, 0, 255, 13, 10, 45, 45, 128, 13, 10]);
  const head =
    '--XyZ\r\nContent-Disposition: form-data; name="language"\r\n\r\nfr\r\n--XyZ\r\nContent-Disposition: form-data; name="file"; filename="note.MP3"\r\nContent-Type: audio/mpeg\r\n\r\n';
  const body = Buffer.concat([Buffer.from(head), audio, Buffer.from('\r\n--XyZ--\r\n')]);
  const parsed = parseGatewayRequest(
    new Uint8Array(
      Buffer.concat([
        Buffer.from(
          `POST /v1/audio/transcriptions HTTP/1.1\r\nContent-Type: multipart/form-data; boundary=XyZ\r\nContent-Length: ${body.length}\r\n\r\n`
        ),
        body
      ])
    )
  );
  const request = readGatewayRun('transcriptions', parsed.request);
  const input = readAudioInput(request.value.input).value;
  assert.deepEqual([...Buffer.from(input.audio, 'base64')], [...audio]);
  assert.deepEqual([input.language, input.extension, input.plainText], ['fr', 'mp3', false]);
});

test('base64 matches the platform at every remainder', () => {
  for (const n of [0, 1, 2, 3, 4, 255]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37) & 255);
    assert.equal(base64FromBytes(bytes), Buffer.from(bytes).toString('base64'));
  }
});

test('each type says what is missing', () => {
  assert.deepEqual(readEmbedInput({ input: 'a' }).value, ['a']);
  assert.equal(readEmbedInput({ input: ['a', ''] }).ok, false);
  assert.equal(readEmbedInput({ input: Array(257).fill('a') }).ok, false);
  assert.deepEqual(readRerankInput({ query: 'q', documents: ['a', { text: 'b' }], top_n: 1 }).value, {
    query: 'q',
    documents: ['a', 'b'],
    topN: 1
  });
  assert.equal(readRerankInput({ query: 'q', documents: [] }).ok, false);
  assert.deepEqual(readImageInput({ prompt: 'fox', size: '512x384' }).value.size, { width: 512, height: 384 });
  assert.equal(readImageInput({ prompt: 'fox', n: 2 }).ok, false);
  assert.equal(readImageInput({ prompt: 'fox', size: 'big' }).ok, false);
  assert.equal(readVideoInput({ prompt: 'fox', size: '480x320', frames: 17 }).value.width, 480);
  assert.equal(readVideoInput({ prompt: 'fox', image: 'x' }).ok, false);
  assert.equal(readAudioInput({ audio: 'data:audio/x-wav;base64,UklG' }).value.extension, 'wav');
  assert.equal(readAudioInput({ audio: '***' }).ok, false);
  assert.deepEqual(readSpeechInput({ input: 'Hi', voice: 'af_heart' }).value, { text: 'Hi', voice: 'af_heart' });
  assert.equal(readSpeechInput({ input: 'Hi', response_format: 'mp3' }).ok, false);
  assert.equal(readGatewayChat({ messages: [{ role: 'user', content: 'Hi' }] }).ok, true);
});

test('a pin this device cannot keep is refused; a preference it cannot keep is named', () => {
  const place = { runtime: 'whisper.cpp', device: 'cpu' };
  const ask = extra => gatewayPlacement({ type: 'stt', model: '', input: {}, ...extra }, place);
  assert.deepEqual(ask({}), { ok: true, moved: [] });
  assert.deepEqual(ask({ engine: 'whisper.cpp', device: 'cpu' }), { ok: true, moved: [] });
  assert.match(ask({ device: 'hexagon' }).reason, /pinned to hexagon\. This device runs it with whisper\.cpp on cpu/);
  assert.equal(ask({ provider: { only: ['coreml'] } }).ok, false);
  assert.equal(ask({ provider: { ignore: ['whisper.cpp'] } }).ok, false);
  const { moved } = ask({ device: 'hexagon', provider: { allow_fallbacks: true } });
  assert.equal(moved[0].device, 'hexagon');
  const ran = gatewayRanOn(place, moved);
  assert.deepEqual([ran.device, ran.planned.device, ran.fallback_from.length], ['cpu', 'hexagon', 1]);
  assert.equal(gatewayRanHeaders(ran)['x-ogai-fallback-from'], 'whisper.cpp/hexagon');
  assert.equal(gatewayRanHeaders(ran)['x-ogai-fallback-reason'], moved[0].reason);
  assert.equal(gatewayRanOn(place, [], 'unknown').device, 'unknown');
  assert.deepEqual(gatewayRanOn(place, [], 'unknown').fallback_from, []);
  // The engine itself moved the work: said as a move, never a plan and a chip that disagree in silence.
  const engineMoved = gatewayRanOn({ runtime: 'sd.cpp', device: 'vulkan' }, [], 'cpu');
  assert.deepEqual(
    [engineMoved.device, engineMoved.planned.device, engineMoved.fallback_from[0].device],
    ['cpu', 'vulkan', 'vulkan']
  );
});

test('replies have the OpenAI shapes, plus where the work ran', () => {
  const ran = gatewayRanOn({ runtime: 'llama.cpp', device: 'cpu' }, []);
  assert.deepEqual(gatewayEmbeddings('m', [[1, 2]], ran).data[0], { object: 'embedding', index: 0, embedding: [1, 2] });
  assert.deepEqual(gatewayRerank('m', [{ index: 1, score: 0.9 }], ran).results, [{ index: 1, relevance_score: 0.9 }]);
  const picture = gatewayMedia({
    model: 'm',
    created: 1,
    base64: 'AA==',
    mimeType: 'image/png',
    width: 512,
    height: 512,
    seed: 7,
    ranOn: ran
  });
  assert.deepEqual([picture.size, picture.data[0].b64_json, picture.ran_on.device], ['512x512', 'AA==', 'cpu']);
  assert.equal(
    gatewayChatChunk({ id: '1', model: 'm', created: 1, delta: {}, finishReason: 'stop', ranOn: ran }).ran_on.runtime,
    'llama.cpp'
  );
  assert.match(
    gatewayBytesHead('audio/wav', 44, { 'x-ogai-ran-device': 'cpu' }),
    /Content-Length: 44\r\nx-ogai-ran-device: cpu\r\n[\s\S]*\r\n\r\n$/
  );
});

test('a model list names each type, in the word the apps already read', () => {
  const { data } = gatewayModelList(
    [
      { id: 'LFM3', type: 'chat', loaded: true },
      { id: 'tiny.en', type: 'stt', loaded: false }
    ],
    5
  );
  assert.deepEqual(
    data.map(m => [m.type, m.kind, m.loaded]),
    [
      ['chat', 'chat', true],
      ['stt', 'transcription', false]
    ]
  );
});

test('samples become a WAV a transcriber reads: length, rate and clipped values', () => {
  const wav = Buffer.from(wavFromSamples(Float32Array.from([0, 1, -1, 2]), 24000));
  assert.deepEqual(
    [wav.toString('latin1', 0, 4), wav.toString('latin1', 8, 16), wav.readUInt32LE(24), wav.readUInt32LE(40)],
    ['RIFF', 'WAVEfmt ', 24000, 8]
  );
  assert.deepEqual(
    [wav.readInt16LE(44), wav.readInt16LE(46), wav.readInt16LE(48), wav.readInt16LE(50)],
    [0, 32767, -32768, 32767]
  );
});

test('a scheduled reply says how long it queued and which slot ran it, in ran_on and its headers', () => {
  const ran = { ...gatewayRanOn({ runtime: 'llama.cpp', device: 'cuda' }, []), queued_ms: 41.6, slot: 2 };
  assert.equal(gatewayRanHeaders(ran)['x-ogai-queued-ms'], '42');
  assert.equal(gatewayRanHeaders(ran)['x-ogai-slot'], '2');
  assert.equal(gatewayRanHeaders(gatewayRanOn({ runtime: 'llama.cpp', device: 'cuda' }, []))['x-ogai-slot'], undefined);
});
