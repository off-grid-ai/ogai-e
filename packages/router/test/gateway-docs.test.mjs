// The docs a Gateway serves: every example is a request the Gateway really accepts, and the page needs no internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  GATEWAY_EXAMPLE_TYPES,
  gatewayDocsPage,
  gatewayExamples,
  parseGatewayRequest,
  readAudioInput,
  readEmbedInput,
  readGatewayChat,
  readGatewayRun,
  readImageInput,
  readRerankInput,
  readSpeechInput,
  readVideoInput,
  routeGatewayRequest
} from '../dist/index.mjs';

const BASE = 'http://192.168.1.9:17878/v1';
const READERS = {
  image: readImageInput,
  video: readVideoInput,
  stt: readAudioInput,
  tts: readSpeechInput,
  embed: readEmbedInput,
  rerank: readRerankInput
};

/** The words a shell hands curl, up to the pipe. */
const words = curl =>
  execFileSync('sh', ['-c', `curl() { printf '%s\\0' "$@"; }; ${curl.split(' | jq')[0]}`], { encoding: 'utf8' })
    .split('\0')
    .slice(0, -1);

/** The example as the bytes curl would send. */
function sent(curl) {
  const args = words(curl);
  const after = flag => args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));
  const form = after('-F');
  const edge = 'edge';
  const body = form.length
    ? `${form
        .map(part => {
          const [name, value] = [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)];
          return value.startsWith('@')
            ? `--${edge}\r\nContent-Disposition: form-data; name="${name}"; filename="${value.slice(1)}"\r\n\r\nsound\r\n`
            : `--${edge}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
        })
        .join('')}--${edge}--\r\n`
    : after('-d')[0];
  const type = form.length ? [`Content-Type: multipart/form-data; boundary=${edge}`] : [];
  const head = [
    `POST ${new URL(args[0]).pathname} HTTP/1.1`,
    ...after('-H'),
    ...type,
    `Content-Length: ${body.length}`
  ];
  return parseGatewayRequest(new TextEncoder().encode(`${head.join('\r\n')}\r\n\r\n${body}`));
}

for (const { type, curl } of gatewayExamples(BASE, 'ogk_test')) {
  test(`the ${type} example is a request the Gateway runs`, () => {
    const parsed = sent(curl);
    assert.equal(parsed.state, 'ok');
    const { request } = parsed;
    assert.equal(request.headers.authorization, 'Bearer ogk_test');
    const route = routeGatewayRequest(request.method, request.path);
    assert.equal(route, 'run');
    const run = readGatewayRun(route, request);
    assert.equal(run.ok, true, run.error);
    assert.equal(run.value.type, type);
    const read = type === 'chat' ? readGatewayChat(run.value.input) : READERS[type](run.value.input);
    assert.equal(read.ok, true, read.error);
  });
}

test('the page explains every kind, loads nothing from the internet and holds no key', () => {
  const page = gatewayDocsPage(BASE);
  for (const { title } of gatewayExamples(BASE)) assert.ok(page.includes(`<h3>${title}</h3>`), title);
  assert.equal(GATEWAY_EXAMPLE_TYPES.length, 7);
  assert.doesNotMatch(page, /(?:src|href)=/);
  assert.match(page, /Bearer YOUR_KEY/);
});

test('an address cannot put markup in the page', () => {
  assert.ok(!gatewayDocsPage('http://<script>alert(1)</script>/v1').includes('<script>alert'));
});

test('docs are read with GET, and need no key to find', () => {
  assert.equal(routeGatewayRequest('GET', '/docs'), 'docs');
  assert.equal(routeGatewayRequest('GET', '/docs/'), 'docs');
  assert.equal(routeGatewayRequest('POST', '/docs'), 'method-not-allowed');
});
