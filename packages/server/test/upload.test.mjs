// A form read as it arrives, however the network cuts it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { receiveForm } from '../dist/index.js';

async function form(fields, file) {
  const sent = new FormData();
  for (const [name, value] of fields) sent.append(name, value);
  if (file) sent.append('file', new Blob([file]), 'a "b".wav');
  sent.append('after', 'the file');
  const packed = new Response(sent);
  return { type: packed.headers.get('content-type'), bytes: Buffer.from(await packed.arrayBuffer()) };
}

async function* cut(bytes, size) {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

async function inFolder(use) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-form-'));
  try {
    await use(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the file and the words arrive whole, wherever the bytes are cut', () =>
  inFolder(async dir => {
    const { type, bytes } = await form([['language', 'हिन्दी']], Buffer.from('one\r\n--two\r\n\r\n----three\r\n'));
    for (let size = 1; size <= bytes.length; size += size < 80 ? 1 : 37) {
      const { fields, file } = await receiveForm(cut(bytes, size), type, dir, 1e6);
      assert.deepEqual(fields, { language: 'हिन्दी', after: 'the file' }, `cut every ${size} bytes`);
      assert.equal(fs.readFileSync(file.path, 'utf8'), 'one\r\n--two\r\n\r\n----three\r\n');
    }
  }));

test('an upload that breaks off, or is too big, is refused', () =>
  inFolder(async dir => {
    const { type, bytes } = await form([], Buffer.alloc(5000, 7));
    await assert.rejects(receiveForm(cut(bytes.subarray(0, 4000), 512), type, dir, 1e6), { status: 400 });
    await assert.rejects(receiveForm(cut(bytes, 512), type, dir, 2000), { status: 413 });
    await assert.rejects(receiveForm(cut(bytes, 512), 'text/plain', dir, 1e6), { status: 400 });
  }));
