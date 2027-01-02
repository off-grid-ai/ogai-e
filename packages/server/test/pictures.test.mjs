// Pictures through the real SDK and the real server; only the engine program is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

const PHOTO = 'data:image/png;base64,aGVsbG8=';
const SDXL = { main: '/models/dreamshaper-xl-v2-turbo-Q8_0.gguf' };
const KLEIN = {
  main: '/models/flux-2-klein-4b-Q8_0.gguf',
  text_encoder: '/models/Qwen3-4B-Q4_K_M.gguf',
  vae: '/models/flux2-vae.safetensors'
};

async function withPainter(setup, checkpoints, use) {
  const engines = fakeEngines({ draws: { vulkan: 'picture', cpu: 'picture' }, ...setup });
  const server = await serve({ engineDir: engines.dir, home: engines.home, port: 0, vllm: 'off', log: () => {} });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('painter', { recipe: 'sd-cpp', labels: ['image'], checkpoints });
    await use(ai, engines);
  } finally {
    await server.stop();
  }
}
const sent = engines => engines.calls('/sdcpp/v1/img_gen');
const loads = engines => engines.calls('/api/v1/load').map(load => load.sdcpp_args);

test('a picture comes back with the seed, size and steps it was made with', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    const reply = await ai.image('a red lighthouse', { model: 'painter', seed: 42 });
    assert.equal(Buffer.from(reply.image).toString('latin1', 1, 4), 'PNG');
    assert.equal(reply.data[0].seed, 42);
    assert.deepEqual([reply.size, reply.steps, reply.guidance], ['512x512', 10, 2]);
    assert.equal(reply.ran_on.device, 'vulkan');
    assert.equal(reply.ran_on.runtime, 'sd.cpp');
    const [{ sample_params, negative_prompt }] = sent(engines);
    assert.deepEqual(sample_params, {
      sample_steps: 10,
      sample_method: 'dpm++2m',
      scheduler: 'karras',
      guidance: { txt_cfg: 2 }
    });
    assert.match(negative_prompt, /blurry/);
  }));

test('without a seed the reply names the one it used', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    const { data } = await ai.image('a boat', { model: 'painter', n: 2 });
    const [{ seed }] = sent(engines);
    assert.deepEqual(
      data.map(picture => picture.seed),
      [seed, seed + 1]
    );
  }));

test('each step is told as it happens, with a look at the picture', () =>
  withPainter({}, SDXL, async ai => {
    const seen = [];
    const reply = await ai.image('a boat', { model: 'painter', steps: 4, onProgress: step => seen.push(step) });
    assert.ok(reply.image.length);
    assert.deepEqual(
      seen.map(step => step.phase),
      ['loading', 'reading', 'drawing', 'decoding']
    );
    assert.deepEqual(seen[2], { phase: 'drawing', step: 1, total: 4, preview: 'data:image/png;base64,bG9vaw==' });
  }));

test('the model stays loaded between pictures, and is free to leave after them', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    await ai.image('one', { model: 'painter' });
    await ai.image('two', { model: 'painter' });
    assert.equal(loads(engines).length, 1);
    assert.equal((await ai.loaded())[0].keep_loaded, false);
  }));

test('a chip that draws nothing hands the picture to the next, which then keeps the work', () =>
  withPainter({ draws: { vulkan: 'blank', cpu: 'picture' } }, SDXL, async (ai, engines) => {
    const first = await ai.image('a boat', { model: 'painter' });
    assert.equal(first.ran_on.device, 'cpu');
    assert.match(first.ran_on.fallback_from[0].reason, /blank/);
    const second = await ai.image('a boat', { model: 'painter' });
    assert.deepEqual(second.ran_on.fallback_from, []);
    assert.equal(sent(engines).length, 3, 'the chip that failed is not asked again');
  }));

test('an engine that dies or runs out of memory is left for the next chip', async () => {
  for (const [does, reason] of [
    ['dies', /stopped in the middle/],
    ['line 47, column 21: prompt encoding failed', /ran out of memory/]
  ])
    await withPainter({ draws: { vulkan: does, cpu: 'picture' } }, SDXL, async ai => {
      const { ran_on } = await ai.image('a boat', { model: 'painter' });
      assert.equal(ran_on.device, 'cpu');
      assert.match(ran_on.fallback_from[0].reason, reason);
    });
});

test('a chip asked for by name is the only one tried', () =>
  withPainter({ draws: { vulkan: 'out of memory', cpu: 'picture' } }, SDXL, async (ai, engines) => {
    await assert.rejects(ai.image('a boat', { model: 'painter', device: 'vulkan' }), /ran out of memory/);
    assert.equal(sent(engines).length, 1);
  }));

test('stopping ends the work on the chip', () =>
  withPainter({ draws: { vulkan: 'stuck', cpu: 'picture' } }, SDXL, async (ai, engines) => {
    const stop = new AbortController();
    const picture = ai.image('a boat', {
      model: 'painter',
      signal: stop.signal,
      onProgress: ({ phase }) => phase === 'drawing' && stop.abort()
    });
    await assert.rejects(picture);
    const next = await ai.image('a boat', { model: 'painter', device: 'cpu' });
    assert.ok(next.image.length, 'the queue moves on');
    assert.equal(engines.calls('/sdcpp/v1/jobs/job_0/cancel').length, 1);
    assert.equal(sent(engines).length, 2, 'the stopped picture is not tried on the next chip');
  }));

test('a photo is a start for most models and a reference for those that read several', async () => {
  await withPainter({}, SDXL, async (ai, engines) => {
    await ai.image('make it snow', { model: 'painter', input_references: [PHOTO], strength: 0.4 });
    const [{ init_image, strength, ref_images }] = sent(engines);
    assert.deepEqual([init_image, strength, ref_images], ['aGVsbG8=', 0.4, undefined]);
    await assert.rejects(ai.image('x', { model: 'painter', input_references: [PHOTO, PHOTO] }), /uses one picture/);
  });
  await withPainter({}, KLEIN, async (ai, engines) => {
    await ai.image('both on a beach', { model: 'painter', input_references: [PHOTO, PHOTO] });
    assert.deepEqual(sent(engines)[0].ref_images, ['aGVsbG8=', 'aGVsbG8=']);
  });
});

test('a model in parts moves in and out of the card, and keeps no words to avoid', () =>
  withPainter({}, KLEIN, async (ai, engines) => {
    const { size, steps } = await ai.image('a boat', { model: 'painter' });
    assert.deepEqual([size, steps], ['1024x1024', 4]);
    assert.match(loads(engines)[0], /--offload-to-cpu/);
    assert.equal(sent(engines)[0].negative_prompt, '');
  }));

test('a LoRA is used from its own folder, spaces and all', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    const folder = path.join(engines.dir, 'my styles');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'ink.safetensors'), '');
    const loras = [{ path: path.join(folder, 'ink.safetensors'), weight: 0.8 }];
    await ai.image('a boat', { model: 'painter', loras });
    await ai.image('a boat', { model: 'painter' });
    assert.equal(loads(engines).length, 1, 'a picture without it needs no other engine');
    assert.ok(loads(engines)[0].includes(`--lora-model-dir "${folder}"`));
    assert.deepEqual(sent(engines)[0].lora, [{ path: 'ink.safetensors', multiplier: 0.8 }]);
    await assert.rejects(ai.image('x', { model: 'painter', loras: [{ path: '/nowhere/x.gguf' }] }), /no LoRA at/);
  }));

test('the reply and the loading step name the card, and never a program that draws on the processor', async () => {
  const lists = (engines, lines) => {
    const program = path.join(engines.dir, 'bin', 'sd', 'sd-server');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, `#!/bin/sh\nprintf '${lines}'\n`, { mode: 0o755 });
  };
  for (const [lines, name] of [
    [
      'Vulkan0\\tllvmpipe (LLVM 20)\\nVulkan1\\tAMD Radeon RX 7900 XTX\\nCPU\\tRyzen\\n',
      'Vulkan (AMD Radeon RX 7900 XTX)'
    ],
    ['CPU\\tRyzen\\n', undefined]
  ])
    await withPainter({}, SDXL, async (ai, engines) => {
      lists(engines, lines);
      const seen = [];
      const reply = await ai.image('a boat', { model: 'painter', onProgress: step => seen.push(step) });
      assert.equal(seen.find(({ phase }) => phase === 'loading').backend_reported, name);
      if (name) assert.equal(reply.ran_on.backend_reported, name);
      else assert.doesNotMatch(reply.ran_on.backend_reported ?? '', /\(/);
      assert.equal(reply.ran_on.device, 'vulkan');
    });
});

test('only a big SDXL picture is decoded in tiles', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    await ai.image('a boat', { model: 'painter', size: '1024x1024' });
    await ai.image('a boat', { model: 'painter', size: '768x768' });
    assert.deepEqual(
      sent(engines).map(({ vae_tiling_params }) => vae_tiling_params),
      [{ enabled: true }, { enabled: false }]
    );
  }));

test('a request the engine refuses is said once, not tried on every chip', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    await assert.rejects(ai.image('a boat', { model: 'painter', sampler: 'nonsense' }), /unknown sample method/);
    assert.equal(sent(engines).length, 1);
  }));

test('a model too big for this computer is refused, unless you say go on', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    const huge = path.join(engines.dir, 'huge-sdxl.safetensors');
    fs.writeFileSync(huge, '');
    fs.truncateSync(huge, 4e12);
    await ai.pull('huge', { recipe: 'sd-cpp', labels: ['image'], checkpoints: { main: huge } });
    await assert.rejects(ai.image('a boat', { model: 'huge' }), error => {
      assert.equal(error.code, 'not_enough_memory');
      return /too much for a computer/.test(error.message);
    });
    assert.ok((await ai.image('a boat', { model: 'huge', allow_low_memory: true })).image.length);
  }));

test('one file that holds two parts of a model is counted once', () =>
  withPainter({}, SDXL, async (ai, engines) => {
    const both = path.join(engines.dir, 'model-and-words.safetensors');
    fs.writeFileSync(both, '');
    // Once it fits this computer, twice it would not.
    fs.truncateSync(both, Math.floor(os.totalmem() * 0.4));
    const checkpoints = { main: both, text_encoder: both };
    await ai.pull('both', { recipe: 'sd-cpp', labels: ['image'], checkpoints });
    assert.ok((await ai.image('a boat', { model: 'both' })).image.length);
  }));

test('a new picture model takes the place of the last one, unless that one is to be kept', () =>
  withPainter({}, SDXL, async ai => {
    const held = async () => (await ai.loaded()).map(({ model }) => model).sort();
    await ai.pull('sketcher', { recipe: 'sd-cpp', labels: ['image'], checkpoints: { main: '/models/sketch-xl.gguf' } });
    await ai.image('a boat', { model: 'painter' });
    await ai.image('a boat', { model: 'sketcher' });
    assert.deepEqual(await held(), ['sketcher']);
    await ai.load('sketcher', { keep_loaded: true });
    await ai.image('a boat', { model: 'painter' });
    assert.deepEqual(await held(), ['painter', 'sketcher']);
  }));
