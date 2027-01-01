import test from 'node:test';
import assert from 'node:assert/strict';
import { cannotRun, lemonadeEngines, planRoute, whyNotOn } from '../dist/index.js';

const withCuda = backend => lemonadeEngines({ recipes: { llamacpp: { backends: { cuda: backend } } } }, 'llamacpp');
const none = { rejected: [] };

test("an old NVIDIA driver is named, with NVIDIA's page, from what the engine said", () => {
  const { unavailable } = withCuda({
    state: 'action_required',
    message: 'NVIDIA driver 470.1 is too old; 525.60.13 or newer is required. Restart Lemonade after updating'
  });
  assert.deepEqual(unavailable[0].reason, { code: 'driver-too-old', have: '470.1', need: '525.60.13' });
  const said = cannotRun({ type: 'chat' }, none, unavailable);
  assert.equal(
    said,
    "This computer can't answer this chat. Needs NVIDIA driver 525.60.13 or newer (you have 470.1). " +
      'Get the driver at www.nvidia.com/drivers, then restart your computer.'
  );
});

test('a card without a driver is sent to the same page', () => {
  const { unavailable } = withCuda({
    state: 'unsupported',
    message:
      'NVIDIA GPU found, but the NVIDIA driver is not installed or not loaded; restart Lemonade after installing it'
  });
  const why = whyNotOn('cuda', unavailable);
  assert.match(why, /driver is not installed or not loaded\. Get the driver at www\.nvidia\.com\/drivers/);
  assert.doesNotMatch(why, /Lemonade/);
});

test('without a reason from the engine, none is made up', () => {
  assert.equal(
    cannotRun({ type: 'image' }, none, []),
    "This computer can't make this picture. Pick another model, then try again."
  );
  assert.equal(whyNotOn('vulkan', []), undefined);
  const { unavailable } = withCuda({ state: 'unsupported', message: 'Requires Windows' });
  assert.equal(
    cannotRun({ type: 'chat', device: 'cuda' }, none, unavailable),
    "This computer can't answer this chat on cuda. Requires Windows. Ask for another chip, or none, then try again."
  );
});

test('a model of another kind, and one too big, each say so', () => {
  const model = { id: 'a', types: ['tts'], files: [{ format: 'gguf', bytes: 9 }] };
  const host = {
    inventory: { deviceClass: 'x86-cpu', devices: [{ device: 'cpu', usable: true, memoryBytes: 5 }] },
    capabilities: [{ runtime: 'llama.cpp', types: ['chat', 'tts'], formats: ['gguf'], devices: ['cpu'] }]
  };
  const ask = type => {
    const request = { type, model: 'a', input: {} };
    return cannotRun(request, planRoute(request, { ...host, model }), []);
  };
  assert.match(ask('chat'), /^This model can't answer this chat\. Pick another model/);
  assert.match(ask('tts'), /needs more memory than there is\. Pick a smaller one/);
});

test('a request that names an engine hears only that engine', () => {
  const nvidia = { runtime: 'vllm', device: 'cuda', types: ['chat'], reason: { code: 'needs-pack', pack: 'cuda' } };
  assert.equal(
    cannotRun({ type: 'chat', engine: 'mlx' }, none, [nvidia]),
    "This computer can't answer this chat with mlx. Ask for another engine, or none, then try again."
  );
  const apple = { runtime: 'mlx', device: 'metal', types: ['chat'], reason: { code: 'x', detail: 'Requires macOS' } };
  assert.equal(
    cannotRun({ type: 'chat', engine: 'mlx' }, none, [nvidia, apple]),
    "This computer can't answer this chat with mlx. Requires macOS. Ask for another engine, or none, then try again."
  );
  const big = { rejected: [{ runtime: 'llama.cpp', code: 'too-big' }] };
  assert.doesNotMatch(cannotRun({ type: 'chat', engine: 'mlx' }, big, []), /memory/);
  assert.match(cannotRun({ type: 'chat', engine: 'llama.cpp' }, big, []), /needs more memory than there is/);
  assert.match(cannotRun({ type: 'chat', engine: 'vllm' }, none, [nvidia, apple]), /Get it, then try again\.$/);
});
