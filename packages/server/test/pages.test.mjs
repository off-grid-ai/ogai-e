// Reading a page, through the real SDK and the real server; only the engine programs are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Ogai } from '../../sdk-js/dist/index.js';
import { serve } from '../dist/index.js';
import { fakeEngines } from './fake-engines.mjs';

/** A picture whose bytes are its words, which is what the fake reader reads. */
const picture = words => `data:image/png;base64,${btoa(words)}`;

/** The program for Apple's Vision: it says what it was asked to read, or fails. */
const APPLE = `#!${process.execPath}
const fs = require('node:fs')
const [how, file, , pages] = process.argv.slice(2)
if (fs.existsSync(__dirname + '/broken')) { console.error('Vision is not here'); process.exit(1) }
if (how === '--pdf') for (const page of pages.split(',')) console.log(JSON.stringify({ page: Number(page), text: 'page ' + page }))
else {
  const block = { text: fs.readFileSync(file, 'latin1'), confidence: 1, bounds: { x: 0, y: 0, width: 5, height: 5 } }
  console.log(JSON.stringify({ width: 10, height: 20, blocks: [block, block] }))
}
`;

async function withReader({ apple, ...options }, use) {
  const engines = fakeEngines(options);
  const put = (name, text) => {
    const file = path.join(engines.dir, 'bin', name, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o755 });
    return path.dirname(file);
  };
  fs.writeFileSync(path.join(put('ort-server', ''), 'chips.json'), JSON.stringify(['cuda', 'cpu']));
  const appleDir = apple ? put('apple-ocr', APPLE) : undefined;
  const server = await serve({
    engineDir: engines.dir,
    home: engines.home,
    port: 0,
    vllm: 'off',
    chip: options.chips?.[0],
    log: () => {}
  });
  try {
    const ai = new Ogai({ baseURL: server.url });
    await ai.pull('pp-ocr-v4', { recipe: 'onnxruntime', labels: ['ocr'], checkpoint: '/models/ocr/rec.onnx' });
    await use(ai, engines, appleDir);
  } finally {
    await server.stop();
  }
}

test('a picture comes back as words, with where each stands', () =>
  withReader({}, async ai => {
    const { model, text, pages, ran_on } = await ai.ocr({ image: picture('Total 1284') });
    assert.equal(model, 'pp-ocr-v4');
    assert.equal(text, 'Total 1284');
    assert.equal(pages[0].width, 640);
    assert.deepEqual(
      pages[0].blocks.map(block => block.text),
      ['Total', '1284']
    );
    assert.equal(ran_on.runtime, 'onnxruntime');
    assert.equal(ran_on.device, 'cpu');
  }));

test('a card that will not take the reader hands the page to the processor, and the reply says why', () =>
  withReader({ chips: ['cuda', 'cpu'], refuse: { cuda: 'no room' } }, async ai => {
    const { text, ran_on } = await ai.ocr({ image: picture('Total') });
    assert.equal(text, 'Total');
    assert.equal(ran_on.device, 'cpu');
    assert.equal(ran_on.fallback_from[0].device, 'cuda');
    await assert.rejects(ai.ocr({ image: picture('Total') }, { device: 'cuda' }), /cuda/);
  }));

test('something that is no picture is refused with the reason', () =>
  withReader({}, async ai => {
    await assert.rejects(ai.ocr({ image: picture('not a picture') }), /not a PNG, JPEG or BMP/);
    await assert.rejects(ai.ocr({}), /one picture in "image"/);
    await assert.rejects(ai.ocr({ pdf: btoa('%PDF'), pages: [1] }), /Send each scanned page as a picture/);
    await assert.rejects(ai.ocr({ pdf: btoa('%PDF'), pages: [0] }), /which pages/);
  }));

test(
  "a Mac's own reader reads pictures and PDFs, unless a model is named",
  { skip: process.platform === 'win32' },
  () =>
    withReader({ apple: true }, async ai => {
      const read = await ai.ocr({ image: picture('Total') });
      assert.equal(read.model, 'apple-vision');
      assert.equal(read.text, 'Total\nTotal');
      assert.equal(read.pages[0].blocks.length, 2);
      const pdf = await ai.ocr({ pdf: btoa('%PDF'), pages: [4, 2, 9] });
      assert.deepEqual(
        pdf.pages.map(({ page, text }) => [page, text]),
        [4, 2, 9].map(page => [page, `page ${page}`])
      );
      assert.equal((await ai.ocr({ image: picture('Total') }, { model: 'pp-ocr-v4' })).model, 'pp-ocr-v4');
    })
);

test(
  "when a Mac's own reader fails, the model reads the page and the reply says why",
  { skip: process.platform === 'win32' },
  () =>
    withReader({ apple: true }, async (ai, _engines, appleDir) => {
      fs.writeFileSync(path.join(appleDir, 'broken'), '');
      const { model, text, ran_on } = await ai.ocr({ image: picture('Total') });
      assert.equal(model, 'pp-ocr-v4');
      assert.equal(text, 'Total');
      assert.equal(ran_on.fallback_from[0].runtime, 'apple-vision');
      assert.match(ran_on.fallback_from[0].reason, /Vision is not here/);
      await assert.rejects(ai.ocr({ image: picture('Total') }, { model: 'apple-vision' }), /Vision is not here/);
    })
);
