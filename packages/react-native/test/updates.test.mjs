// The engine-pack manifest is trusted only when its ed25519 signature verifies against the pinned key, and only packs
// this app build can load are chosen. Signed here with a real key pair.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import encoding from 'tweetnacl-util';
import { choosePack, compareEngineVersions, packId, verifyManifest } from '../src/updates/manifest.ts';

const { decodeUTF8, encodeBase64 } = encoding;
const keys = nacl.sign.keyPair();
const publicKey = encodeBase64(keys.publicKey);
const sign = (body, key = keys.secretKey) => encodeBase64(nacl.sign.detached(decodeUTF8(body), key));
const read = body => verifyManifest(body, sign(body), publicKey);

const hash = c => c.repeat(64);
const rawPack = (over = {}) => ({
  abi: 'arm64-v8a',
  url: 'https://mobile-runtime.getoffgridai.co/android/0.13.0-b12032/engine-pack-arm64-v8a.zip',
  sha256: hash('a'),
  size: 40_000_000,
  files: [
    { path: 'librnllama.so', sha256: hash('b'), size: 1 },
    { path: 'htp/libggml-htp-v73.so', sha256: hash('d'), size: 1 }
  ],
  ...over
});
const manifest = (packs, over = {}) =>
  JSON.stringify({
    schema: 1,
    package: '@offgrid/llama.rn',
    version: '0.13.0-b12032',
    llamaBuild: 12032,
    bridge: 'bridge-1',
    reactNative: '0.83.1',
    packs,
    ...over
  });
const expected = {
  engineVersion: '0.13.0-b12032',
  llamaBuild: 12032,
  reactNative: '0.83.1',
  bridge: 'bridge-1',
  abi: 'arm64-v8a',
  url: rawPack().url,
  sha256: hash('a'),
  bytes: 40_000_000,
  files: { 'librnllama.so': hash('b'), 'htp/libggml-htp-v73.so': hash('d') }
};

test('a signed manifest gives its packs, under both names the engine has had', () => {
  assert.deepEqual(read(manifest([rawPack()])), [expected]);
  assert.deepEqual(read(manifest([rawPack()], { package: '@ogai/llama.rn' })), [expected]);
});

test('a manifest changed after signing, signed with another key, or not signed is refused', () => {
  const body = manifest([rawPack()]);
  const wrong = /signature does not match/;
  assert.throws(() => verifyManifest(body.replace('12032,', '99999,'), sign(body), publicKey), wrong);
  assert.throws(() => verifyManifest(body, sign(body, nacl.sign.keyPair().secretKey), publicKey), wrong);
  assert.throws(() => verifyManifest(body, 'not a signature', publicKey), wrong);
});

for (const [what, over] of [
  ['another schema', { schema: 2 }],
  ['another package', { package: 'llama.rn' }],
  ['a version with a slash', { version: '0.13/0' }],
  ['no llama build', { llamaBuild: 0 }],
  ['no bridge', { bridge: null }],
  ['no React Native version', { reactNative: 3 }],
  ['an oldest app that is no version', { minApp: 'soon' }],
  ['no pack list', { packs: {} }]
])
  test(`a signed manifest with ${what} is refused`, () => {
    assert.throws(() => read(manifest([rawPack()], over)), /not a schema 1 llama\.rn fork manifest/);
  });

for (const [what, over] of [
  ['an http url', { url: 'http://mobile-runtime.getoffgridai.co/x.zip' }],
  ['another host', { url: 'https://example.com/x.zip' }],
  ['a broken url', { url: 'not a url' }],
  ['no abi', { abi: undefined }],
  ['a short sha256', { sha256: 'abc' }],
  ['no size', { size: 0 }],
  ['no file list', { files: undefined }],
  ['no librnllama.so', { files: [{ path: 'librnllama_jni.so', sha256: hash('c') }] }],
  [
    'a file outside the pack',
    {
      files: [
        { path: 'librnllama.so', sha256: hash('b') },
        { path: '../x.so', sha256: hash('c') }
      ]
    }
  ],
  ['a file with a bad hash', { files: [{ path: 'librnllama.so', sha256: 'x' }] }],
  ['a broken file entry', { files: [null] }]
])
  test(`a pack with ${what} is dropped and the others stay`, () => {
    assert.deepEqual(
      read(manifest([rawPack(over), null, rawPack({ abi: 'x86_64' })])).map(p => p.abi),
      ['x86_64']
    );
  });

const device = {
  reactNative: '0.83.1',
  bridge: 'bridge-1',
  appVersion: '0.0.137',
  abis: ['arm64-v8a'],
  currentVersion: '0.13.0-b11385',
  rejected: new Set()
};
const pack = (over = {}) => ({ ...expected, ...over });
const version = engineVersion => pack({ engineVersion });

test('the newest pack this app build can load is chosen, a rebuild on the same llama.cpp included', () => {
  const packs = [version('0.13.0-b12032'), version('0.15.0'), version('0.13.0-b12032.2')];
  assert.equal(choosePack(packs, device)?.engineVersion, '0.15.0');
  const running = { ...device, currentVersion: '0.13.0-b12032.1' };
  assert.equal(choosePack([version('0.13.0-b12032.2')], running)?.engineVersion, '0.13.0-b12032.2');
});

test('no pack is chosen that is not newer, was built for another app, or was rejected here before', () => {
  for (const old of ['0.13.0-b11385', '0.13.0-b11000', '0.12.9', 'not-a-version'])
    assert.equal(choosePack([version(old)], device), null);
  const others = [pack({ reactNative: '0.83.2' }), pack({ bridge: 'bridge-2' }), pack({ abi: 'x86_64' })];
  assert.equal(choosePack(others, device), null);
  assert.equal(choosePack([pack({ bridge: '' })], { ...device, bridge: '' }), null);
  assert.equal(choosePack([pack()], { ...device, rejected: new Set([packId(pack())]) }), null);
});

test('a pack for a newer app is skipped, and a list from before minApp existed still works', () => {
  const [needs] = read(manifest([rawPack()], { minApp: '0.0.138' }));
  const on = appVersion => choosePack([needs], { ...device, appVersion });
  for (const older of ['0.0.137', '0.0.99', '0.0.138-beta.1', '', undefined]) assert.equal(on(older), null);
  for (const enough of ['0.0.138', '0.0.139', '0.1.0']) assert.equal(on(enough), needs);
  assert.ok(choosePack(read(manifest([rawPack()])), device));
});

test('a pack is named by its version and the first 12 hex of its zip hash, as the native store does', () => {
  assert.equal(packId(expected), '0.13.0-b12032-aaaaaaaaaaaa');
});

test('engine versions compare as semver, with a llama.cpp tag read as its build number', () => {
  for (const [a, b, order] of [
    ['0.13.0-b12032.2', '0.13.0-b12032.1', 1],
    ['0.13.0-b12032.1', '0.13.0-b12032', 1],
    ['0.13.0-b12032', '0.13.0-b9999', 1],
    ['0.13.0', '0.13.0-b12032', 1],
    ['0.14.0-b1', '0.13.9', 1],
    ['0.13.0-b12032', '0.13.0-b12032', 0],
    ['0.13.0-rc.9', '0.13.0-b12032', 1]
  ]) {
    assert.equal(compareEngineVersions(a, b), order, `${a} against ${b}`);
    assert.equal(compareEngineVersions(b, a), order === 0 ? 0 : -order);
  }
  assert.equal(compareEngineVersions('latest', '0.13.0'), null);
});
