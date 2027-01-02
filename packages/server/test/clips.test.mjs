// Clips through the real SDK and the real server; only the engine program is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve, SMALL_PULLS, SUGGESTED } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const PHOTO = 'data:image/png;base64,aGVsbG8=';
const WAN = {
  main: '/models/Wan2_2-TI2V-5B-Turbo-Q4_K_S.gguf',
  t5xxl: '/models/umt5-xxl-encoder-Q4_K_M.gguf',
  vae: '/models/wan2.2_vae.safetensors',
  tiny_decoder: '/models/taew2_2.safetensors'
};
const LINGBOT = {
  main: '/models/LingBot-Video-Dense-1.3B-Q4_K_S.gguf',
  text_encoder: '/models/Qwen3VL-4B-Instruct-Q4_K_M.gguf',
  vae: '/models/wan_2.1_vae.safetensors'
};
const LTX_HD = {
  main: '/models/ltx-2.5-22b-distilled-Q8_0.gguf',
  text_encoder: '/models/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors',
  vae: '/models/ltx-2.5-video-vae-conv-bf16.safetensors',
  audio_vae: '/models/ltx-2.5-audio-vae-bf16.safetensors',
  upscaler: '/models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors'
};

async function withCamera(setup, checkpoints, use) {
  const engines = fakeEngines({ draws: { vulkan: 'picture', cpu: 'picture' }, ...setup });
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('camera', { recipe: 'sd-cpp', labels: ['video'], checkpoints });
    await use(ai, engines, server);
  } finally {
    await server.stop();
  }
}
const sent = engines => engines.calls('/sdcpp/v1/vid_gen');
const flags = engines => engines.calls('/api/v1/load').map(load => load.sdcpp_args);

test('a small clip model downloads by its name alone', async () => {
  SMALL_PULLS['Small-Camera'] = { recipe: 'sd-cpp', labels: ['video'], checkpoints: WAN };
  try {
    await withCamera({}, WAN, async (ai, engines) => {
      await ai.pull('Small-Camera');
      const { model_name, checkpoints } = engines.calls('/api/v1/pull').at(-1);
      assert.deepEqual([model_name, checkpoints], ['user.Small-Camera', WAN]);
      assert.equal((await ai.video('a boat at sea', { model: 'Small-Camera' })).mime_type, 'video/x-msvideo');
    });
  } finally {
    delete SMALL_PULLS['Small-Camera'];
  }
});

test('a clip comes back whole, with the settings it was made with', () =>
  withCamera({}, WAN, async (ai, engines) => {
    const clip = await ai.video('a boat at sea', { model: 'camera', seed: 7 });
    assert.equal(Buffer.from(clip.video).toString(), 'RIFF a clip');
    assert.equal(clip.mime_type, 'video/x-msvideo');
    assert.deepEqual([clip.size, clip.frames, clip.fps, clip.steps, clip.seed], ['960x544', 17, 24, 4, 7]);
    assert.deepEqual([clip.ran_on.runtime, clip.ran_on.device], ['sd.cpp', 'vulkan']);
    const [{ sample_params, video_frames }] = sent(engines);
    assert.equal(video_frames, 17);
    assert.deepEqual(sample_params, {
      sample_steps: 4,
      sample_method: 'lcm',
      flow_shift: 8,
      guidance: { txt_cfg: 1 }
    });
  }));

test('the full Wan 2.2 draws at the size it was made for', () =>
  withCamera({}, { ...WAN, main: '/models/Wan2.2-TI2V-5B-Q4_K_S.gguf' }, async ai => {
    const clip = await ai.video('a boat at sea', { model: 'camera' });
    assert.deepEqual([clip.size, clip.steps, clip.guidance], ['1280x704', 50, 5]);
  }));

test('the clip model suggested to a new user downloads by its name, and draws in 4 steps', () =>
  withCamera({}, WAN, async (ai, engines) => {
    await ai.pull(SUGGESTED.video);
    const { model_name, checkpoints } = engines.calls('/api/v1/pull').at(-1);
    assert.deepEqual([model_name, checkpoints], [`user.${SUGGESTED.video}`, SMALL_PULLS[SUGGESTED.video].checkpoints]);
    assert.equal((await ai.video('a boat at sea', { model: SUGGESTED.video })).steps, 4);
  }));

test('the link in the reply serves the clip, and its page says it is done', () =>
  withCamera({}, WAN, async ai => {
    const { url } = await ai.video('a boat', { model: 'camera' });
    assert.equal(await (await fetch(url)).text(), 'RIFF a clip');
    assert.equal((await (await fetch(url.replace('/content', ''))).json()).status, 'completed');
    assert.equal((await fetch(url.replace(/video_[\w-]+/, 'video_none'))).status, 404);
  }));

test('the small decoder is used whenever the model has one, in tiles, unless the full one is asked for', () =>
  withCamera({}, WAN, async (ai, engines) => {
    await ai.video('a boat', { model: 'camera' });
    await ai.video('a boat', { model: 'camera', fast_decoder: false });
    const [small, full] = flags(engines);
    assert.match(small, /--taesd "\/models\/taew2_2.safetensors"/);
    assert.match(small, /--vae-tiling/);
    assert.doesNotMatch(full, /--taesd/);
  }));

test('each step of both passes is told, with a look at the clip', () =>
  withCamera({}, LTX_HD, async (ai, engines) => {
    const seen = [];
    await ai.video('a boat', { model: 'camera', onProgress: step => seen.push(step) });
    assert.deepEqual(
      seen.map(step => step.phase),
      ['loading', 'reading', 'drawing', 'decoding']
    );
    assert.deepEqual(seen[2], { phase: 'drawing', step: 9, total: 11, preview: 'data:image/png;base64,bG9vaw==' });
    const [{ width, height, hires, sample_params }] = sent(engines);
    assert.deepEqual([width, height], [640, 352], 'the first pass is drawn at half size');
    assert.deepEqual([hires.upscaler, hires.steps], ['ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0', 3]);
    assert.equal(sample_params.custom_sigmas.length, 9);
    const [started] = flags(engines);
    assert.match(started, /--params-backend disk/, '50 GB comes off the disk');
    assert.match(started, /--audio-vae "\/models\/ltx-2.5-audio-vae-bf16.safetensors"/);
    assert.match(started, /--hires-upscalers-dir "\/models"/);
  }));

test('a clip starts from a picture where the model can, and says so where it can not', async () => {
  await withCamera({}, WAN, async (ai, engines) => {
    await ai.video('it starts to snow', { model: 'camera', image: PHOTO });
    assert.equal(sent(engines)[0].init_image, 'aGVsbG8=');
  });
  await withCamera({}, LINGBOT, ai =>
    assert.rejects(ai.video('snow', { model: 'camera', image: PHOTO }), /from words only/)
  );
});

test('a model that reads captions gets plain words as one, and a caption as it is', () =>
  withCamera({}, LINGBOT, async (ai, engines) => {
    const caption = JSON.stringify({ caption: { comprehensive_description: 'a red boat', camera: 'still' } });
    await ai.video('a boat', { model: 'camera' });
    await ai.video(caption, { model: 'camera' });
    const [plain, own] = sent(engines).map(({ prompt }) => prompt);
    assert.deepEqual(JSON.parse(plain), { caption: { comprehensive_description: 'a boat' } });
    assert.equal(own, caption);
  }));

test('a size or length the model can not draw becomes the nearest one, and the reply says which', () =>
  withCamera({}, WAN, async ai => {
    const small = await ai.video('a boat', { model: 'camera', width: 192, height: 320, seconds: 2 });
    assert.deepEqual([small.size, small.frames], ['480x832', 49]);
    const odd = await ai.video('a boat', { model: 'camera', size: '1283x700', frames: 500 });
    assert.deepEqual([odd.size, odd.frames], ['1280x704', 121]);
  }));

test('a chip that fails hands the clip to the next', () =>
  withCamera({ draws: { vulkan: 'out of memory', cpu: 'picture' } }, WAN, async (ai, engines) => {
    const { ran_on } = await ai.video('a boat', { model: 'camera' });
    assert.equal(ran_on.device, 'cpu');
    assert.match(ran_on.fallback_from[0].reason, /ran out of memory/);
    assert.match(flags(engines).at(-1), /--backend cpu/, 'one build serves both chips of a Mac');
  }));

test('with the computer itself out of memory, no other chip is tried', () =>
  withCamera({ draws: { vulkan: 'RAM graph capacity exceeded', cpu: 'picture' } }, WAN, async (ai, engines) => {
    const refused = await ai.video('a boat', { model: 'camera' }).catch(error => error);
    assert.match(refused.message, /computer ran out of memory/);
    assert.equal(refused.body.error.code, 'out_of_memory');
    assert.equal(sent(engines).length, 1);
  }));

test('a model that does not load says why as a code', () => {
  const broken = 'tensor data is not within the file bounds, model is corrupted or incomplete';
  return withCamera({ refuse: { vulkan: broken, cpu: broken } }, WAN, async ai => {
    const refused = await ai.video('a boat', { model: 'camera' }).catch(error => error);
    assert.equal(refused.body.error.code, 'model_corrupt');
  });
});

test('an engine the system ended for memory is not tried again on another chip', () =>
  withCamera({ draws: { vulkan: 'killed', cpu: 'picture' } }, WAN, async (ai, engines) => {
    const refused = await ai.video('a boat', { model: 'camera' }).catch(error => error);
    assert.match(refused.message, /computer ran out of memory/);
    assert.equal(sent(engines).length, 1);
  }));

test('stopping ends the work on the chip', () =>
  withCamera({ draws: { vulkan: 'stuck', cpu: 'picture' } }, WAN, async (ai, engines) => {
    const stop = new AbortController();
    const clip = ai.video('a boat', {
      model: 'camera',
      signal: stop.signal,
      onProgress: ({ phase }) => phase === 'drawing' && stop.abort()
    });
    await assert.rejects(clip);
    assert.ok((await ai.video('a boat', { model: 'camera', device: 'cpu' })).video.length);
    assert.equal(engines.calls('/sdcpp/v1/jobs/job_0/cancel').length, 1);
  }));

test('a picture is made larger by an upscaler, on the next chip when one can not', async () => {
  const engines = fakeEngines({ draws: { vulkan: 'picture', cpu: 'picture' } });
  const model = path.join(engines.dir, 'x2.pth');
  fs.writeFileSync(model, 'an upscaler');
  const put = (folder, script) => {
    const dir = path.join(engines.dir, 'bin', folder);
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['sd-server', 'sd-cli'])
      fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  };
  put('sd', 'echo "[E] no device" >&2; exit 1');
  // -M upscale --upscale-model MODEL -i FROM -o TO
  put('sd-cpu', '(printf larger-; cat "$6") > "$8"');
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    const larger = await ai.upscale(Buffer.from('a frame'), model);
    assert.equal(Buffer.from(larger).toString(), 'larger-a frame');
    await assert.rejects(ai.upscale(Buffer.from('a frame'), '/nowhere.pth'), /upscaler file/);
    // stable-diffusion.cpp's own words for a file it can't read. It saves the picture unchanged and exits with 0.
    put('sd-cpu', `echo "[E] unsupported image upscaler weights: '$4' --- image_upscale.cpp:62"; cp "$6" "$8"`);
    await assert.rejects(ai.upscale(Buffer.from('a frame'), model), /unsupported image upscaler weights/);
  } finally {
    await server.stop();
  }
});
