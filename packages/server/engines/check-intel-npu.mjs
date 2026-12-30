#!/usr/bin/env node
// A Windows pack for ordinary (x64) computers runs chat on the Intel NPU. That takes two parts: llama.cpp built with
// OpenVINO, and an engine service new enough to know the intel-npu chip. With only one of them the NPU is never used,
// and nothing says so.
//
//   node packages/server/engines/check-intel-npu.mjs <engine folder>
//
// It reads the files, so it runs on any system. It does not show that a model runs on a real NPU.
import fs from 'node:fs';
import path from 'node:path';

const [engine] = process.argv.slice(2);
if (!engine) {
  console.error('usage: check-intel-npu.mjs <engine folder>');
  process.exit(2);
}
const read = file => (fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0));

const missing = [];
if (!read(path.join(engine, 'bin', 'llama-openvino', 'llama-server.exe')).length)
  missing.push('NO INTEL NPU: bin/llama-openvino/llama-server.exe is missing');
if (!read(path.join(engine, 'lemond.exe')).includes('intel-npu'))
  missing.push('NO INTEL NPU: this lemond.exe does not know the intel-npu chip');
for (const line of missing) console.error(line);
process.exit(missing.length ? 1 : 0);
