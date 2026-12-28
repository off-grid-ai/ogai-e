// The Gateway wire: real request bytes in, real reply text out, as a phone's socket would see them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../dist/index.js';
const {
  parseGatewayRequest,
  routeGatewayRequest,
  gatewayBearerMatches,
  gatewayResponse,
  readGatewayChatRequest,
  gatewayChatChunk,
  gatewayChatCompletion,
  gatewayModelList,
  gatewaySseEvent,
  GATEWAY_SSE_HEAD,
  utf8Length,
  GATEWAY_MAX_BODY_BYTES
} = pkg;

const enc = s => new TextEncoder().encode(s);
const request = (body, extra = '') =>
  `POST /v1/chat/completions?x=1 HTTP/1.1\r\nHost: phone\r\nAuthorization: Bearer k1\r\n${extra}Content-Length: ${enc(body).length}\r\n\r\n${body}`;

test('a request split across packets reads once all of it has arrived', () => {
  const body = JSON.stringify({ messages: [{ role: 'user', content: 'Grüß dich 👋' }] });
  const bytes = enc(request(body));
  assert.equal(parseGatewayRequest(bytes.subarray(0, 40)).state, 'incomplete');
  assert.equal(parseGatewayRequest(bytes.subarray(0, bytes.length - 3)).state, 'incomplete');
  const parsed = parseGatewayRequest(bytes);
  assert.equal(parsed.state, 'ok');
  assert.equal(parsed.request.method, 'POST');
  assert.equal(parsed.request.path, '/v1/chat/completions');
  assert.equal(parsed.request.headers.authorization, 'Bearer k1');
  assert.equal(JSON.parse(parsed.request.body).messages[0].content, 'Grüß dich 👋');
});

test('a chunked or oversized body is refused instead of waited on', () => {
  const chunked = enc('POST /v1/chat/completions HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n');
  assert.equal(parseGatewayRequest(chunked).state, 'bad');
  const huge = enc(`POST / HTTP/1.1\r\nContent-Length: ${GATEWAY_MAX_BODY_BYTES + 1}\r\n\r\n`);
  assert.equal(parseGatewayRequest(huge).state, 'too-large');
  assert.equal(parseGatewayRequest(enc('hello there\r\n\r\n')).state, 'bad');
});

test('routes: health and preflight are open, the rest is by method and path', () => {
  assert.equal(routeGatewayRequest('GET', '/'), 'health');
  assert.equal(routeGatewayRequest('OPTIONS', '/v1/chat/completions'), 'preflight');
  assert.equal(routeGatewayRequest('GET', '/v1/models/'), 'models');
  assert.equal(routeGatewayRequest('POST', '/v1/chat/completions'), 'chat');
  assert.equal(routeGatewayRequest('GET', '/v1/chat/completions'), 'method-not-allowed');
  assert.equal(routeGatewayRequest('POST', '/v1/images/generations'), 'images');
  assert.equal(routeGatewayRequest('POST', '/v1/run'), 'run');
  assert.equal(routeGatewayRequest('GET', '/v1/run'), 'method-not-allowed');
  assert.equal(routeGatewayRequest('POST', '/v1/toString'), 'not-found');
});

test('only the exact key passes', () => {
  assert.equal(gatewayBearerMatches('Bearer ogk_abc', 'ogk_abc'), true);
  assert.equal(gatewayBearerMatches('bearer ogk_abc', 'ogk_abc'), true);
  assert.equal(gatewayBearerMatches('Bearer ogk_ab', 'ogk_abc'), false);
  assert.equal(gatewayBearerMatches('Bearer ogk_abcd', 'ogk_abc'), false);
  assert.equal(gatewayBearerMatches(undefined, 'ogk_abc'), false);
  assert.equal(gatewayBearerMatches('Bearer x', ''), false);
});

test('a reply states its length in bytes, so a client reads all of a non-ASCII answer', () => {
  const text = gatewayResponse(200, { reply: 'café ☕' });
  const [head, body] = text.split('\r\n\r\n');
  assert.match(head, /^HTTP\/1\.1 200 OK/);
  assert.match(head, /Connection: close/);
  assert.equal(Number(head.match(/Content-Length: (\d+)/)[1]), enc(body).length);
  assert.equal(utf8Length('😀'), 4);
  assert.match(GATEWAY_SSE_HEAD, /text\/event-stream[\s\S]*\r\n\r\n$/);
});

test('chat requests: a JPEG or PNG travels with its message; a web address is never fetched', () => {
  const ask = (url, role = 'user') =>
    readGatewayChatRequest(
      JSON.stringify({
        messages: [
          {
            role,
            content: [
              { type: 'text', text: 'What is this?' },
              { type: 'image_url', image_url: typeof url === 'string' ? { url } : url.bare }
            ]
          }
        ]
      })
    );
  assert.deepEqual(ask('data:image/png;base64,iVBO\nRw==').turns, [
    { role: 'user', content: 'What is this?', images: [{ mimeType: 'image/png', base64: 'iVBORw==' }] }
  ]);
  assert.equal(ask({ bare: 'data:image/jpg;base64,/9j/' }).turns[0].images[0].mimeType, 'image/jpeg');
  assert.match(ask('https://example.com/cat.png').error, /Send the picture itself/);
  assert.match(ask('data:image/webp;base64,AAAA').error, /JPEG and PNG/);
  assert.match(ask('data:image/png;base64,').error, /base64/);
  assert.match(ask('data:image/png;base64,iVBORw==', 'assistant').error, /Only a user message/);
});

test('chat requests: text parts join, what is neither text nor a picture is refused by name', () => {
  const ok = readGatewayChatRequest(
    JSON.stringify({
      model: 'phone',
      stream: true,
      max_tokens: 64,
      messages: [
        { role: 'developer', content: 'Be brief.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Hi ' },
            { type: 'text', text: 'there' }
          ]
        }
      ]
    })
  );
  assert.deepEqual(ok, {
    ok: true,
    model: 'phone',
    stream: true,
    maxTokens: 64,
    turns: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi there' }
    ]
  });
  const pic = readGatewayChatRequest(
    JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: {} }] }] })
  );
  assert.deepEqual(pic, { ok: false, error: 'This Gateway takes text and pictures only.' });
  assert.equal(
    readGatewayChatRequest(JSON.stringify({ messages: [{ role: 'user', content: 'x' }], tools: [{}] })).ok,
    false
  );
  assert.equal(readGatewayChatRequest('{nope').ok, false);
  assert.equal(readGatewayChatRequest('{"messages":[]}').ok, false);
});

test('replies have the OpenAI shapes clients parse', () => {
  const r = { id: 'chatcmpl-1', model: 'LFM3-VL-2B', created: 1 };
  const full = gatewayChatCompletion({ ...r, content: 'Hello', finishReason: 'stop' });
  assert.equal(full.object, 'chat.completion');
  assert.equal(full.choices[0].message.content, 'Hello');
  const chunk = gatewayChatChunk({ ...r, delta: { content: 'He' } });
  assert.equal(chunk.choices[0].finish_reason, null);
  assert.equal(gatewaySseEvent(chunk), `data: ${JSON.stringify(chunk)}\n\n`);
  assert.deepEqual(gatewayModelList([{ id: 'LFM3-VL-2B' }], 5).data[0], {
    id: 'LFM3-VL-2B',
    object: 'model',
    created: 5,
    owned_by: 'off-grid-ai'
  });
});
