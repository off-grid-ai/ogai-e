import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  requestFailure,
  gpuStopped,
  LOAD_FAILURE_CODES,
  loadFailure,
  saysTooLong,
  statedContextLimit
} from '../dist/index.mjs';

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
  assert.equal(loadFailure(`std::bad_alloc${generic}`).code, 'out_of_memory');
  assert.equal(loadFailure(`tensor has invalid ggml type 142${generic}`).code, 'model_unsupported');
});

test('a whole file this engine cannot run is never called damaged', () => {
  const codes = {
    "missing tensor 'blk.0.attn_q.weight'": 'model_unsupported',
    'done_getting_tensors: wrong number of tensors; expected 310, got 291': 'model_unsupported',
    "unknown pre-tokenizer type: 'new'": 'model_unsupported',
    'Failed to load model: unsupported architecture': 'model_unsupported',
    'CLIP cannot be used as main model, use it with --mmproj instead': 'not_a_chat_model',
    'llama_init_from_model: failed to initialize the context: backend': 'engine_start_failed',
    "invalid magic characters: '<htm', expected 'GGUF'": 'model_corrupt',
    "tensor 'blk.0' data is not within the file bounds, model is corrupted or incomplete": 'model_corrupt'
  };
  for (const [said, code] of Object.entries(codes))
    assert.equal(loadFailure(`${said}\nfailed to load model`)?.code, code, said);
});

test('a log that gives no reason says so, and nothing is downloaded again for it', () => {
  const bare = loadFailure('llama_model_load_from_file_impl: failed to load model');
  assert.equal(bare.code, 'model_load_unexplained');
  assert.doesNotMatch(bare.reason, /damaged|download/i);
  assert.equal(loadFailure('slot release: stop processing: n_tokens = 52, truncated = 0'), undefined);
});

test('a setting that was refused does not blame the model’s file', () => {
  const refused =
    'Failed to load model: Invalid custom llama-server arguments:\nArgument --port is managed by Lemonade';
  assert.equal(loadFailure(refused), undefined);
});

test('a healthy log names no cause', () => {
  assert.equal(loadFailure('srv load_model: loading model /home/zoom/room.gguf\nserver is listening'), undefined);
});

test('what the engine named comes beside the code, for an app’s own sentence', () => {
  assert.deepEqual(loadFailure("unknown model architecture: 'gemma9'").facts, { architecture: 'gemma9' });
  assert.deepEqual(loadFailure('unknown model architecture').facts, {});
  assert.deepEqual(
    loadFailure('Device extension VK_KHR_shader_bfloat16: failed to validate extensions in list').facts,
    {
      extension: 'VK_KHR_shader_bfloat16'
    }
  );
  assert.deepEqual(loadFailure('dyld: Library not loaded: @rpath/libomp.dylib').facts, {});
});

test('a taken port is another program, and is named, never a line number of a stack trace', () => {
  const taken = loadFailure('error: listen tcp 127.0.0.1:8439: address already in use');
  assert.deepEqual([taken.code, taken.facts], ['port_in_use', { port: 8439 }]);
  const stack = '\n    at Server.setupListenHandle [as _listen2] (node:net:1997:21)';
  const said = `Error: listen EADDRINUSE: address already in use 127.0.0.1:41234${stack}`;
  assert.equal(loadFailure(said).facts.port, 41234);
  for (const noise of [stack, 'at start (/app/out/main/index.js:8812:14)', '[12:34:56] starting'])
    assert.deepEqual(loadFailure(`${noise}\nError: listen EADDRINUSE: address already in use`).facts, {});
});

test('every code an app can be given is in the list it can check its own words against', () => {
  assert.equal(new Set(LOAD_FAILURE_CODES).size, LOAD_FAILURE_CODES.length);
  for (const said of ['invalid magic', 'EADDRINUSE', 'device lost', 'no such file or directory'])
    assert.ok(LOAD_FAILURE_CODES.includes(loadFailure(said).code));
});

test('a graphics chip that let go while answering is told from an ordinary refusal', () => {
  for (const said of ['Compute error.', 'vk::DeviceLostError', 'ggml_vulkan: failed to allocate buffer'])
    assert.equal(gpuStopped(said), true);
  assert.equal(gpuStopped('request (22825 tokens) exceeds the available context size'), false);
});

test('an error while answering says what was wrong with the request, or that the chip stopped', () => {
  const cases = {
    'request (22825 tokens) exceeds the available context size (16384 tokens), try increasing it': 'too_long',
    'Failed to initialize grammar: unexpected token': 'tool_schema',
    '[json.exception.parse_error.101] parse error at line 1': 'unreadable',
    'Failed to tokenize prompt': 'unreadable',
    'vk::Queue::submit: ErrorDeviceLost': 'gpu_fault',
    'decode() failed: vk::Device::allocateMemory: ErrorOutOfDeviceMemory': 'gpu_fault',
    'decode() failed: vk::Device::allocateMemory: ErrorOutOfHostMemory': 'gpu_fault',
    'CUDA out of memory': 'gpu_fault',
    'Loading model': undefined
  };
  for (const [said, code] of Object.entries(cases)) assert.equal(requestFailure(said), code, said);
});

test('a chat that does not fit is known in the words of every engine and server, with the size it names', () => {
  const said = {
    'Context is full': undefined,
    'Not enough context space': undefined,
    'context size exceeded': undefined,
    'request (5000 tokens) exceeds the available context size (4096 tokens), try increasing it': 4096,
    "This model's maximum context length is 8192 tokens": 8192,
    'The number of tokens to keep is greater than the context length. Loaded with context length of only 2048 tokens': 2048,
    'Input token ids are too long. Exceeding the maximum number of tokens allowed: 1300 >= 1280': undefined,
    'not enough space left in the context window': undefined,
    'INVALID_ARGUMENT: reached maximum number of tokens': undefined
  };
  for (const [words, limit] of Object.entries(said)) {
    assert.equal(saysTooLong(words), true, words);
    assert.equal(statedContextLimit(words), limit, words);
    assert.equal(requestFailure(words), 'too_long', words);
  }
  assert.equal(saysTooLong('Not enough free memory'), false);
});
