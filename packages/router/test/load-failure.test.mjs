import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFailure } from '../dist/index.mjs';

// Captured from llama-server b13747 on a GGUF cut to its first 3 MB.
const CUT_SHORT = `0.00.074.207 E read: string length 30 exceeds remaining file size 27 bytes
0.00.075.160 E gguf_init_from_reader: failed to read key-value pairs
0.00.075.266 E llama_model_load: error loading model: llama_model_loader: failed to load model from /models/broken.gguf
0.00.075.303 E common_fit_params: encountered an error while trying to fit params to free device memory: failed to load model
0.00.083.346 E srv  server_run_i: exiting due to model loading error`;

test('a download that stopped halfway is named as a damaged file', () => {
  assert.equal(loadFailure(CUT_SHORT).code, 'model_corrupt');
});

test('a more specific cause wins over the generic line llama.cpp always ends on', () => {
  const generic = '\nfailed to load model';
  const outdated = loadFailure(`error loading model architecture: unknown model architecture: 'dory2'${generic}`);
  assert.equal(outdated.code, 'engine_outdated');
  assert.match(outdated.reason, /dory2/);
  const driver = loadFailure(
    `loader_validate_device_extensions: Device extension VK_KHR_shader_bfloat16 not supported${generic}`
  );
  assert.equal(driver.code, 'gpu_unsupported');
  assert.match(driver.reason, /VK_KHR_shader_bfloat16/);
  assert.equal(loadFailure(`ggml_vulkan: failed to allocate buffer${generic}`).code, 'out_of_memory');
  assert.equal(loadFailure(`tensor has invalid ggml type 142${generic}`).code, 'model_unsupported');
});

test('a setting that was refused does not blame the model’s file', () => {
  const refused =
    'Failed to load model: Invalid custom llama-server arguments:\nArgument --port is managed by Lemonade';
  assert.equal(loadFailure(refused), undefined);
});

test('a healthy log names no cause', () => {
  assert.equal(loadFailure('srv load_model: loading model /home/zoom/room.gguf\nserver is listening'), undefined);
});
