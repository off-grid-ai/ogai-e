// Speech over the built package: transcription and voice through run(), with only the native engines faked.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { beforeEach, test } from 'node:test';

const require = createRequire(import.meta.url);
const MB = 1024 * 1024;
const tick = () => new Promise(resolve => setImmediate(resolve));
const later = () => {
  let settle;
  const promise = new Promise((resolve, reject) => (settle = { resolve, reject }));
  return { promise, ...settle };
};

let phone;
const did = name => phone.calls.filter(([call]) => call === name).map(([, ...rest]) => rest);
const note = (...call) => phone.calls.push(call);

const files = {
  DocumentDirectoryPath: '/docs',
  CachesDirectoryPath: '/cache',
  exists: async path => path in phone.files,
  stat: async path => {
    if (!(path in phone.files)) throw new Error('ENOENT');
    return { size: phone.files[path] };
  },
  writeFile: async (path, contents) => {
    phone.files[path] = contents.length;
    note('write', path, contents);
  },
  unlink: async path => {
    delete phone.files[path];
    note('unlink', path);
  },
  mkdir: async () => {},
  moveFile: async (from, to) => {
    phone.files[to] = phone.files[from];
    delete phone.files[from];
  },
  readDir: async folder => {
    const paths = Object.keys(phone.files).filter(path => path.startsWith(`${folder}/`));
    if (!paths.length) throw new Error('ENOENT');
    return paths.map(path => ({ name: path.slice(folder.length + 1), path }));
  },
  downloadFile: ({ fromUrl, toFile, progress }) => {
    note('download', fromUrl);
    if (phone.offline) return { promise: Promise.reject(new Error('no internet')) };
    phone.files[toFile] = 100;
    progress({ bytesWritten: 50, contentLength: 100 });
    return { promise: Promise.resolve({ statusCode: 200, bytesWritten: 100 }) };
  }
};

const whisper = {
  initWhisper: async options => {
    note('initWhisper', options);
    if (phone.refuses?.(options)) throw new Error('no memory left');
    return {
      transcribe: (path, decode) => {
        note('transcribe', path, decode);
        return { stop: () => note('stopWhisper'), promise: phone.hears(path, decode) };
      },
      release: async () => note('releaseWhisper')
    };
  }
};
class RealtimeTranscriber {
  constructor({ audioStream }, options, callbacks) {
    Object.assign(this, { audioStream, callbacks });
    note('live', options);
    audioStream.onData(sound => phone.liveHears?.(sound, callbacks.onTranscribe));
    audioStream.onStatusChange(() => {});
  }
  start = async () => this.audioStream.start();
  stop = async () => this.audioStream.stop();
  release = async () => note('releaseLive');
}

const llama = {
  getBackendDevicesInfo: async () => [{ backend: 'CPU', type: 'cpu', deviceName: 'CPU' }],
  toggleNativeLog: async () => {},
  addNativeLogListener: () => ({ remove() {} }),
  initLlama: async params => {
    note('initLlama', params);
    return {
      initMultimodal: async options => (note('initMultimodal', options), true),
      getFormattedChat: async messages => ({ prompt: '<user>', media_paths: [messages[0].content[0].input_audio.url] }),
      completion: async (params, onToken) => (note('completion', params), phone.writes(params, onToken)),
      stopCompletion: () => note('stopCompletion'),
      initVocoder: async options => (note('initVocoder', options), true),
      isVocoderEnabled: async () => phone.vocoder !== false,
      releaseVocoder: async () => note('releaseVocoder'),
      getTTSCapabilities: async () => ({ builtinVoices: [{ name: 'one' }, { name: 'two', isDefault: true }] }),
      getFormattedAudioCompletion: async ({ prompt, speaker }) => ({
        completionParams: { prompt: `${speaker}:${prompt}` }
      }),
      decodeAudioTokens: async tokens => tokens.map(token => token / 10),
      release: async () => note('releaseLlama')
    };
  }
};

const X = 'https://x/kokoro';
const language = (lang, ...voices) => ({
  XNNPACK_FP32: {
    name: 'kokoro',
    modelPaths: { durationPredictor: `${X}/duration.pte`, synthesizer: `${X}/synth.pte` },
    phonemizer: { lang, lexiconSource: `${X}/words.json` },
    voices: Object.fromEntries(voices.map(voice => [voice, `${X}/${voice}.bin`]))
  }
});
const KEPT = '/docs/react-native-executorch';
const kept = name => `${KEPT}/x_kokoro_${name}`;
/** One job at a time on a thread, as on the phone: behind one that hangs, every other waits. */
const inLine = (thread, job) => {
  const turn = thread.last.then(job);
  thread.last = turn.catch(() => {});
  return turn;
};
const sharedThread = { last: Promise.resolve() };
const worklets = { createWorkletRuntime: ({ name }) => (note('thread', name), { last: Promise.resolve() }) };
const executorch = {
  models: {
    textToSpeech: { KOKORO: { EN_US: language('en-us', 'af_heart', 'am_adam'), ES: language('es', 'ef_dora') } }
  },
  createKokoroTextToSpeech: async (model, thread = sharedThread) => {
    await inLine(thread, async () => {});
    note('loadKokoro', model);
    const [voice] = Object.keys(model.voices);
    let run;
    let working = false;
    return {
      synthesize: async function* (text, options) {
        if (run) throw new Error('Synthesis is already in progress.');
        const mine = (run = {});
        note('synthesize', text, options);
        try {
          for (const audio of phone.sounds) {
            if (run !== mine) break;
            working = true;
            await inLine(thread, async () => phone.between?.());
            working = false;
            yield { audio, sampleRate: 24000 };
          }
        } finally {
          if (run === mine) run = undefined;
        }
      },
      synthesizeStop: () => {
        run = undefined;
        note('stopKokoro');
      },
      dispose: () => note('freeKokoro', voice, working)
    };
  }
};

const native = {
  NativeModules: {
    OgaiDevice: { identity: async () => phone.identity, getIdentity: async () => phone.identity },
    get OgaiSpeech() {
      return phone.speech;
    }
  },
  NativeEventEmitter: class {
    addListener() {
      return { remove() {} };
    }
  },
  Platform: {
    get OS() {
      return phone.identity.os;
    }
  }
};

const load = Module._load;
const BOUNDARY = {
  'react-native': native,
  '@ogai/llama.rn': llama,
  '@dr.pogodin/react-native-fs': files,
  'whisper.rn': whisper,
  'whisper.rn/realtime-transcription/RealtimeTranscriber': { RealtimeTranscriber },
  'react-native-executorch': executorch,
  'react-native-worklets': worklets
};
Module._load = function (id, ...rest) {
  return BOUNDARY[id] ?? load.call(this, id, ...rest);
};

const WHISPER = '/models/ggml-small.bin';
const HELLO = '/rec/hello.wav';
const pcm = (...values) => Buffer.from(new Int16Array(values).buffer).toString('base64');

let sdk;
beforeEach(() => {
  phone = {
    identity: { os: 'android', socModel: 'SM8750', socManufacturer: 'QTI', hardware: 'qcom', totalMemoryBytes: 12e9 },
    calls: [],
    files: { [WHISPER]: 400 * MB },
    hears: async () => ({
      result: ' Hello there.',
      language: 'en',
      segments: [{ t0: 0, t1: 150, text: ' Hello there.' }]
    }),
    writes: async () => ({ text: 'language English<asr_text>Good morning.' }),
    sounds: [new Float32Array([0.5, -0.5]), new Float32Array([0.25])]
  };
  delete require.cache[require.resolve('../lib/index.js')];
  sdk = require('../lib/index.js');
});

const listen = (extra = {}, options) =>
  sdk.run({ type: 'stt', model: WHISPER, ...extra, input: { audio: HELLO, ...extra.input } }, options);
const speak = (extra = {}, options) =>
  sdk.run({ type: 'tts', model: 'kokoro', ...extra, input: { input: 'Hi there', ...extra.input } }, options);

/** A microphone the test speaks into. */
function microphone() {
  const recording = later();
  const mic = {
    open: false,
    recording: recording.promise,
    listen: onSamples => {
      mic.open = true;
      mic.say = onSamples;
      return () => (mic.open = false);
    },
    finish: recording.resolve
  };
  return mic;
}

test('Whisper turns a recording into text, with its language, times and chip', async () => {
  const reply = await listen({ input: { audio: `file://${HELLO}`, timestamps: true } });
  assert.equal(reply.text, 'Hello there.');
  assert.equal(reply.language, 'en');
  assert.deepEqual(reply.segments, [{ start: 0, end: 1.5, text: 'Hello there.' }]);
  assert.equal(reply.ran_on.runtime, 'whisper.cpp');
  assert.equal(reply.ran_on.device, 'cpu');
  assert.deepEqual(did('transcribe'), [[HELLO, { language: 'auto', translate: false, temperature: 0 }]]);
});

test('a second recording uses the model already in memory, and unload frees it', async () => {
  await listen();
  await listen();
  assert.equal(did('initWhisper').length, 1);
  assert.equal(sdk.loadedModel('stt').model, WHISPER);
  await sdk.unload('stt');
  assert.equal(did('releaseWhisper').length, 1);
});

test('a chosen language is searched wider, and your own words are passed on', async () => {
  const reply = await listen({ input: { language: 'hi', prompt: 'Anaya' } });
  assert.equal(reply.language, 'hi');
  const [[, decode]] = did('transcribe');
  assert.deepEqual(decode, { language: 'hi', translate: false, temperature: 0, beamSize: 5, prompt: 'Anaya' });
});

test('silence comes back as no words', async () => {
  phone.hears = async () => ({ result: ' [BLANK_AUDIO] (wind)' });
  assert.equal((await listen()).text, '');
});

test('a base64 recording is read from a file that is gone afterwards', async () => {
  await listen({ input: { audio: 'UklGRg==', filename: 'memo.m4a' } });
  const [[path]] = did('transcribe');
  assert.match(path, /^\/cache\/.*\.m4a$/);
  assert.ok(!(path in phone.files));
});

test('a Whisper file cut off by a bad download never reaches the engine', async () => {
  phone.files[WHISPER] = MB;
  await assert.rejects(listen(), { code: 'model_corrupt' });
  assert.equal(did('initWhisper').length, 0);
  assert.equal(await sdk.isWhisperFile(WHISPER), false);
});

test('an iPhone GPU that refuses Whisper hands it to the CPU, in the open', async () => {
  phone.identity = { os: 'ios', machine: 'iPhone17,1', totalMemoryBytes: 8e9 };
  phone.refuses = options => options.useGpu !== false;
  const reply = await listen();
  assert.equal(reply.ran_on.device, 'cpu');
  assert.equal(reply.ran_on.fallback_from[0].device, 'metal');
});

test('live words arrive while the person speaks, and the recording has the last say', async () => {
  const mic = microphone();
  phone.liveHears = ({ data }, heard) =>
    heard({
      type: 'transcribe',
      sliceIndex: data.length > 4 ? 1 : 0,
      data: { result: data.length > 4 ? ' there' : ' Hello' }
    });
  phone.hears = async () => ({ result: 'Hello there, friend.' });
  const live = [];
  const ready = later();
  const reply = listen(
    { input: { audio: mic } },
    { onTranscript: pieces => live.push(pieces), onListening: ready.resolve }
  );
  await ready.promise;
  mic.say(new Float32Array(2));
  mic.say(new Float32Array(8));
  mic.finish(HELLO);
  assert.equal((await reply).text, 'Hello there, friend.');
  assert.deepEqual(live, [
    [{ id: 0, text: 'Hello', final: false }],
    [
      { id: 0, text: 'Hello', final: true },
      { id: 1, text: 'there', final: false }
    ]
  ]);
  assert.equal(mic.open, false);
});

test('the live words stand in when the recording cannot be read', async () => {
  const mic = microphone();
  phone.liveHears = (_sound, heard) => heard({ type: 'transcribe', sliceIndex: 0, data: { result: 'Buy milk' } });
  phone.hears = async () => {
    throw new Error('bad file');
  };
  const ready = later();
  const reply = listen({ input: { audio: mic } }, { onListening: ready.resolve });
  await ready.promise;
  mic.say(new Float32Array(2));
  mic.finish(HELLO);
  assert.equal((await reply).text, 'Buy milk');
});

test('stopping while listening closes the microphone and says it was stopped', async () => {
  const mic = microphone();
  const stop = new AbortController();
  const ready = later();
  const reply = listen({ input: { audio: mic } }, { signal: stop.signal, onListening: ready.resolve });
  await ready.promise;
  stop.abort();
  await assert.rejects(reply, { code: 'stopped' });
  assert.equal(mic.open, false);
});

test('stopping a transcription stops the engine, and waits for it before the next one', async () => {
  const work = later();
  phone.hears = () => work.promise;
  const stop = new AbortController();
  const reply = listen({}, { signal: stop.signal });
  while (!did('transcribe').length) await tick();
  stop.abort();
  await tick();
  assert.equal(did('stopWhisper').length, 1);
  work.resolve({ result: 'half a' });
  await assert.rejects(reply, { code: 'stopped' });
});

const QWEN = { model: '/models/qwen-asr.gguf', params: { mmproj: '/models/qwen-asr-sound.gguf' } };
test('Qwen3-ASR hears with its two files, on the CPU of an Android phone', async () => {
  const reply = await listen(QWEN);
  assert.equal(reply.text, 'Good morning.');
  const [[params]] = did('initLlama');
  assert.deepEqual([params.n_gpu_layers, params.devices, params.n_ctx], [0, ['CPU'], 4096]);
  assert.deepEqual(did('initMultimodal'), [[{ path: QWEN.params.mmproj, use_gpu: false }]]);
});

test('Qwen3-ASR is started off in the language asked for', async () => {
  phone.writes = async () => ({ text: 'सुप्रभात' });
  const reply = await listen({ ...QWEN, input: { language: 'hi' } });
  assert.equal(reply.text, 'सुप्रभात');
  assert.equal(did('completion')[0][0].prompt, '<user>language Hindi<asr_text>');
  assert.deepEqual(did('completion')[0][0].media_paths, [HELLO]);
});

test('Kokoro speaks as it goes, and the reply is the whole WAV', async () => {
  const heard = [];
  const reply = await speak({}, { onAudio: audio => heard.push(audio) });
  assert.deepEqual(
    heard.map(({ samples, sampleRate }) => [samples.length, sampleRate]),
    [
      [2, 24000],
      [1, 24000]
    ]
  );
  assert.equal(Buffer.from(reply.audio.slice(0, 4)).toString(), 'RIFF');
  assert.equal(reply.audio.length, 44 + 6);
  assert.equal(reply.contentType, 'audio/wav');
  assert.equal(reply.ran_on.runtime, 'executorch');
  assert.deepEqual(did('synthesize'), [['Hi there.', { voice: 'af_heart' }]]);
});

test('another Kokoro voice replaces the one in memory', async () => {
  await speak();
  await speak({ input: { voice: 'am_adam' } });
  assert.deepEqual(
    did('loadKokoro').map(([{ voices }]) => voices),
    [{ af_heart: kept('af_heart.bin') }, { am_adam: kept('am_adam.bin') }]
  );
  assert.deepEqual(did('freeKokoro'), [['af_heart', false]]);
  await assert.rejects(speak({ input: { voice: 'nobody' } }), { code: 'voice_unknown' });
  assert.equal(did('freeKokoro').length, 1);
});

test('Kokoro gets files on the phone, never an address', async () => {
  await speak();
  assert.deepEqual(did('loadKokoro'), [
    [
      {
        name: 'kokoro',
        modelPaths: { durationPredictor: kept('duration.pte'), synthesizer: kept('synth.pte') },
        phonemizer: { lang: 'en-us', lexiconSource: kept('words.json') },
        voices: { af_heart: kept('af_heart.bin') }
      }
    ]
  ]);
});

test('a voice that is not here yet is downloaded, and nobody else is told', async t => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async url => {
    asked.push(new URL(url).host);
    return new Response(null, { headers: { 'content-length': '100' } });
  });
  await speak({ input: { voice: 'af_heart' } });
  await speak({ input: { voice: 'am_adam' } });
  assert.ok(kept('af_heart.bin') in phone.files && kept('am_adam.bin') in phone.files);
  assert.deepEqual(new Set(asked), new Set(['x']));
  // What the two voices share came once.
  assert.equal(did('download').length, 5);

  // Both are here now: speaking with them asks the internet nothing.
  asked.length = 0;
  phone.offline = true;
  await sdk.unload('tts');
  await speak({ input: { voice: 'af_heart' } });
  await speak({ input: { voice: 'am_adam' } });
  assert.deepEqual(asked, []);
});

test('stopping Kokoro answers at once, and it can speak again', async () => {
  const stop = new AbortController();
  const heard = [];
  const piece = later();
  phone.between = () => {
    if (!heard.length) return;
    stop.abort();
    return piece.promise;
  };
  const reply = speak({}, { signal: stop.signal, onAudio: audio => heard.push(audio) });
  // The engine is still busy with the second piece.
  await assert.rejects(reply, { code: 'stopped' });
  assert.equal(heard.length, 1);
  assert.equal(did('stopKokoro').length, 1);
  // It is freed only once that piece is done.
  const freed = sdk.unload('tts');
  await tick();
  assert.equal(did('freeKokoro').length, 0);
  piece.resolve();
  await freed;
  assert.deepEqual(did('freeKokoro'), [['af_heart', false]]);
  await speak();
});

/** A voice stuck on a piece, already stopped. `back` is the piece coming back after all. */
async function stuckVoice() {
  const stop = new AbortController();
  const piece = later();
  phone.between = () => {
    stop.abort();
    return piece.promise;
  };
  await assert.rejects(speak({}, { signal: stop.signal }), { code: 'stopped' });
  phone.between = undefined;
  return { back: piece.resolve };
}

for (const unloads of [true, false])
  test(`a Kokoro voice that hangs is let go, and the next one speaks${unloads ? ' after an unload' : ''}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { back } = await stuckVoice();
    const unloaded = unloads ? sdk.unload('tts') : undefined;
    const spoken = speak();
    await tick();
    assert.equal(did('loadKokoro').length, 1);
    t.mock.timers.tick(5000);
    await unloaded;
    await spoken;
    // A fresh voice on a thread of its own. The stuck one is not freed under its own feet.
    assert.equal(did('loadKokoro').length, 2);
    assert.equal(did('thread').length, 2);
    assert.equal(did('freeKokoro').length, 0);
    // Once it does come back, its memory goes.
    back();
    await tick();
    assert.deepEqual(did('freeKokoro'), [['af_heart', false]]);
  });

test('a stopped Kokoro voice that is only slow stays, and speaks next', async () => {
  const { back } = await stuckVoice();
  const spoken = speak();
  await tick();
  assert.equal(did('synthesize').length, 1);
  back();
  await spoken;
  assert.equal(did('loadKokoro').length, 1);
  assert.equal(did('thread').length, 1);
});

test("Kokoro's voices, downloads and files", async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const size = url.endsWith('synth.pte') ? '700' : '100';
    return new Response(null, { headers: { 'content-length': size } });
  });
  assert.deepEqual(sdk.kokoro.voices(), [
    { id: 'af_heart', language: 'en-US', gender: 'Female', isDefault: true },
    { id: 'am_adam', language: 'en-US', gender: 'Male' },
    { id: 'ef_dora', language: 'es', gender: 'Female' }
  ]);
  assert.equal(await sdk.kokoro.isHere('af_heart'), false);
  // Files only the version before could read.
  const old = `${KEPT}/huggingface.co_software-mansion_react-native-executorch-kokoro_resolve_v0.9.0_voices_af_heart.bin`;
  const others = `${KEPT}/another_model.pte`;
  Object.assign(phone.files, { [old]: 1, [others]: 1 });
  const progress = [];
  await sdk.kokoro.download('af_heart', part => progress.push(part));
  assert.deepEqual(did('download').flat(), [
    `${X}/duration.pte`,
    `${X}/synth.pte`,
    `${X}/words.json`,
    `${X}/af_heart.bin`
  ]);
  assert.deepEqual(progress, [0.05, 0.1, 0.45, 0.8, 0.85, 0.9, 0.95, 1]);
  assert.ok(!(old in phone.files) && others in phone.files);
  assert.equal(await sdk.kokoro.isHere('af_heart'), true);
  assert.equal(await sdk.kokoro.isHere('am_adam'), false);
  await sdk.kokoro.remove();
  assert.equal(await sdk.kokoro.isHere('af_heart'), false);
  assert.deepEqual(Object.keys(phone.files), [WHISPER, others]);
});

const OUTE = { model: '/models/oute.gguf', params: { mmproj: '/models/decoder.gguf' } };
test('OuteTTS speaks a long text in passes, the first one short, with its own default voice', async () => {
  phone.writes = async () => ({ text: '', audio_tokens: [1, 2] });
  const words = 'A first sentence. ' + 'And then another one that goes on. '.repeat(12);
  const heard = [];
  const reply = await speak({ ...OUTE, input: { input: words } }, { onAudio: audio => heard.push(audio) });
  const prompts = did('completion').map(([{ prompt }]) => prompt);
  assert.ok(prompts.length > 2);
  assert.equal(prompts[0], 'two:A first sentence.');
  assert.equal(prompts.map(prompt => prompt.slice(4)).join(' '), words.trim());
  assert.equal(heard.length, prompts.length);
  assert.equal(reply.audio.length, 44 + prompts.length * 4);
  assert.deepEqual(did('initVocoder'), [[{ path: OUTE.params.mmproj, n_batch: 4096, use_gpu: false }]]);
});

test('a voice whose second file fails is freed, and one that breaks midway never starts over', async () => {
  phone.vocoder = false;
  await assert.rejects(speak(OUTE), /second file did not load/);
  assert.equal(did('releaseLlama').length, 1);
  phone.vocoder = true;
  phone.identity = { os: 'ios', machine: 'iPhone17,1', totalMemoryBytes: 8e9 };
  let passes = 0;
  phone.writes = async () => {
    if ((passes += 1) > 1) throw new Error('lost the GPU');
    return { audio_tokens: [1] };
  };
  const heard = [];
  const two = 'One. Two is a longer sentence that comes after it.';
  await assert.rejects(
    speak({ ...OUTE, input: { input: two } }, { onAudio: audio => heard.push(audio) }),
    /lost the GPU/
  );
  assert.equal(heard.length, 1);
});

const phoneOwn = () => ({
  voices: async () => [{ id: 'en-us-x', language: 'en-US', isDefault: true }],
  canRecognize: async () => true,
  transcribe: async (path, language) => (note('phoneTranscribe', path, language), 'Call mum'),
  synthesize: async (text, voice, speed) => (
    note('synthesize', text, voice, speed),
    { audio: pcm(16384, -32768), sampleRate: 22050 }
  ),
  stop: () => note('stopPhone')
});
test("the phone's own speech needs no model", async () => {
  phone.speech = phoneOwn();
  const heard = await listen({ model: 'system', input: { language: 'en' } });
  assert.equal(heard.text, 'Call mum');
  assert.deepEqual(did('phoneTranscribe'), [[HELLO, 'en']]);
  const sounds = [];
  await speak({ model: 'system', input: { voice: 'en-us-x', speed: 1.5 } }, { onAudio: audio => sounds.push(audio) });
  assert.deepEqual([...sounds[0].samples], [0.5, -1]);
  assert.equal(sounds[0].sampleRate, 22050);
  assert.deepEqual(did('synthesize'), [['Hi there', 'en-us-x', 1.5]]);
});

test('a phone that cannot, or will not, says why', async () => {
  phone.speech = { ...phoneOwn(), canRecognize: async () => false };
  await assert.rejects(listen({ model: 'system' }), { code: 'unavailable' });
  const missing = Object.assign(new Error('Hindi is not installed.'), { code: 'language-not-installed' });
  phone.speech = { ...phoneOwn(), transcribe: async () => Promise.reject(missing) };
  await assert.rejects(listen({ model: 'system', input: { language: 'hi' } }), { code: 'language_not_installed' });
});

test('speech runs beside the other models, and bad input is refused before anything loads', async () => {
  await listen();
  await speak();
  assert.ok(sdk.loadedModel('stt') && sdk.loadedModel('tts'));
  await assert.rejects(sdk.run({ type: 'stt', model: WHISPER, input: {} }), { status: 400 });
  await assert.rejects(sdk.run({ type: 'tts', model: 'kokoro', input: {} }), { status: 400 });
});
