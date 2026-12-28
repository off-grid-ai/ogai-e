// Live tests: a real OGAI-E server, no mocks. Point them at one with OGAI_BASE_URL (default: found
// by itself on 17878, then 7878) and OGAI_API_KEY when it needs a key. Models come from the server's own list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ogai, ChatStream, ConnectionError, AuthenticationError, OgaiError } from '../dist/index.js';

const ogai = new Ogai();
const models = await ogai.models();
const first = kind => models.find(m => (m.kind === kind || m.type === kind) && m.downloaded !== false)?.id;
const chatModel = first('chat');
const embedModel = first('embedding') ?? first('embed');
const imageModel = process.env.OGAI_TEST_IMAGE_MODEL ?? first('image');

function assertRanOn(ran) {
  assert.ok(ran, 'every reply says where it ran');
  assert.equal(typeof ran.runtime, 'string');
  assert.ok(ran.runtime.length > 0);
  assert.equal(typeof ran.device, 'string');
  assert.ok(Array.isArray(ran.fallback_from));
}

test('health needs no key and names the server', async () => {
  const health = await new Ogai({ apiKey: '' }).health();
  assert.ok(health.openai_compatible === true || health.status === 'ok', 'the server says it is up');
});

test('chat: one call, typed text and ran_on', async () => {
  const reply = await ogai.chat('Reply with the single word: pong', { model: chatModel, params: { max_tokens: 400 } });
  assert.equal(typeof reply.text, 'string');
  const said = reply.text || reply.choices[0].message.reasoning_content || '';
  assert.ok(said.length > 0, 'the model said something');
  assert.equal(reply.choices[0].message.role, 'assistant');
  assertRanOn(reply.ran_on);
});

test('chat streams over SSE and ends with ran_on', async () => {
  const stream = await ogai.stream('Count from 1 to 5.', { model: chatModel, params: { max_tokens: 400 } });
  assert.ok(stream instanceof ChatStream);
  let frames = 0;
  for await (const chunk of stream) frames += chunk.choices.length ? 1 : 0;
  assert.ok(frames > 1, `streamed in pieces (${frames})`);
  assert.ok(stream.text.length + stream.reasoning.length > 0, 'the model said something');
  assertRanOn(stream.ranOn);
});

test('embed: one vector per text', async () => {
  const reply = await ogai.embed(['a red apple', 'a green pear'], { model: embedModel });
  assert.equal(reply.vectors.length, 2);
  assert.ok(reply.vectors[0].length > 16);
  assert.equal(typeof reply.vectors[0][0], 'number');
  assertRanOn(reply.ran_on);
});

test(
  'image: bytes of a real picture',
  { skip: process.env.OGAI_TEST_SKIP_IMAGE && 'image tests are off for this server' },
  async () => {
    const reply = await ogai.image('a lighthouse at dusk, oil painting', {
      model: imageModel,
      size: '512x512',
      steps: Number(process.env.OGAI_TEST_IMAGE_STEPS ?? 4)
    });
    assert.ok(reply.image.length > 1000, `a picture came back (${reply.image.length} bytes)`);
    const png = reply.image[0] === 0x89 && reply.image[1] === 0x50;
    const jpeg = reply.image[0] === 0xff && reply.image[1] === 0xd8;
    assert.ok(png || jpeg, 'it is a PNG or JPEG');
    assertRanOn(reply.ran_on);
  }
);

// The ogai-e server does not list a moved preference in fallback_from yet; this stays a todo until it does.
test(
  'fallback: asking for a chip this machine lacks runs elsewhere and says why',
  { todo: process.env.OGAI_TEST_FALLBACK_STRICT ? false : 'ogai-e server: moved preference not in fallback_from' },
  async () => {
    const device = process.env.OGAI_TEST_MISSING_DEVICE ?? 'npu';
    const reply = await ogai.chat('Say hi.', {
      model: chatModel,
      provider: { prefer_devices: [device] },
      params: { max_tokens: 16 }
    });
    assertRanOn(reply.ran_on);
    assert.ok(reply.ran_on.fallback_from.length > 0, 'the move is written down');
    const [moved] = reply.ran_on.fallback_from;
    assert.equal(typeof moved.reason, 'string');
    assert.ok(moved.reason.length > 0, 'with a reason');
  }
);

test("a pin the machine can't meet is refused with a typed error, never moved", async () => {
  const device = process.env.OGAI_TEST_IMPOSSIBLE_DEVICE ?? 'ane';
  await assert.rejects(
    ogai.chat('Say hi.', { model: chatModel, device, params: { max_tokens: 8 } }),
    err => err instanceof OgaiError && err.status >= 400 && err.status < 500 && err.message.length > 0
  );
});

test(
  'a wrong key is an AuthenticationError',
  { skip: !process.env.OGAI_API_KEY && 'server needs no key' },
  async () => {
    await assert.rejects(new Ogai({ apiKey: 'wrong-key' }).models(), AuthenticationError);
  }
);

test('no server is a ConnectionError that says what to do', async () => {
  const err = await new Ogai({ baseURL: 'http://127.0.0.1:9' }).chat('hi').catch(e => e);
  assert.ok(err instanceof ConnectionError);
  assert.match(err.message, /npx ogai-e/);
});
