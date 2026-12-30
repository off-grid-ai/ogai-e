// A release goes out only when the finished app holds every engine it needs, whole. The apps here are real zip files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINES } from '../scripts/check-app-engines.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/check-app-engines.mjs', import.meta.url));
const NEEDS = ['--needs', 'stable-diffusion.cpp,local-dream,core-ml-pictures'];

/** Every file the engines leave in an app, each with the text it must hold. */
function filesOf(platform, prefix, program) {
  const files = {};
  for (const engine of ENGINES)
    for (const { file, holds } of engine[platform] ?? []) {
      const name = prefix + (file ?? program);
      files[name] = `${files[name] ?? 'x'}\0${holds ?? ''}`;
    }
  return files;
}
const android = filesOf('android', '');
const iphone = filesOf('ios', 'Payload/My App.app/', 'My App');

function check(t, name, files, args = NEEDS) {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-engines-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, 'in', file)), { recursive: true });
    writeFileSync(path.join(dir, 'in', file), text);
  }
  execFileSync('zip', ['-qr', path.join(dir, name), '.'], { cwd: path.join(dir, 'in') });
  const run = spawnSync(process.execPath, [SCRIPT, path.join(dir, name), ...args], { encoding: 'utf8' });
  return { code: run.status, says: run.stdout + run.stderr };
}
const without = (files, part) => Object.fromEntries(Object.entries(files).filter(([name]) => !name.includes(part)));

test('a whole Android app passes, as an APK and as an AAB, and lists its engines', t => {
  const apk = check(t, 'app.apk', android);
  assert.equal(apk.code, 0, apk.says);
  assert.match(apk.says, /has stable-diffusion\.cpp \(pictures and clips\): .*Vulkan GPU.*NPU v81/);
  assert.match(apk.says, /has local-dream/);
  assert.doesNotMatch(apk.says, /core-ml/);
  const aab = Object.fromEntries(Object.entries(android).map(([name, text]) => [`base/${name}`, text]));
  assert.equal(check(t, 'app.aab', aab).code, 0);
});

test('a whole iPhone app passes, and is not asked for Local Dream', t => {
  const { code, says } = check(t, 'app.ipa', iphone);
  assert.equal(code, 0, says);
  assert.match(says, /has stable-diffusion\.cpp .*Metal GPU/);
  assert.match(says, /has core-ml-pictures/);
});

test('the archive an iPhone release is made from is checked the same way', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-archive-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(iphone)) {
    const to = path.join(dir, file.replace('Payload', 'Products/Applications'));
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
  const archive = () => spawnSync(process.execPath, [SCRIPT, dir, ...NEEDS], { encoding: 'utf8' });
  assert.equal(archive().status, 0);
  rmSync(path.join(dir, 'Products/Applications/My App.app/Frameworks'), { recursive: true });
  assert.equal(archive().status, 1);
});

for (const [what, name, files, says] of [
  [
    'no stable-diffusion.cpp',
    'a.apk',
    without(without(android, 'sdcpp'), 'ogai-media'),
    /STOP: stable-diffusion\.cpp .* is not in the app/
  ],
  [
    'one NPU file lost',
    'a.apk',
    without(android, 'video-htp-v79'),
    /STOP: stable-diffusion\.cpp .* is missing: NPU v79$/m
  ],
  [
    'its GPU part built out',
    'a.apk',
    { ...android, 'lib/arm64-v8a/libogai_sdcpp.so': 'stable-diffusion.cpp ggml-hex: ggml_opencl: ' },
    /missing: Vulkan GPU$/m
  ],
  [
    'no Local Dream engine',
    'a.apk',
    without(android, 'libstable_diffusion_core'),
    /STOP: local-dream .* is missing: engine$/m
  ],
  ['no stable-diffusion.cpp on iPhone', 'a.ipa', without(iphone, 'OgaiSdCpp.framework'), /STOP: stable-diffusion\.cpp/],
  [
    'no Core ML pictures',
    'a.ipa',
    { ...iphone, 'Payload/My App.app/My App': 'OgaiSdCppModule' },
    /STOP: core-ml-pictures .* is not in the app/
  ]
])
  test(`a release with ${what} is stopped`, t => {
    const result = check(t, name, files);
    assert.equal(result.code, 1, result.says);
    assert.match(result.says, says);
  });

test('without --needs it only lists; an engine it does not know, or a file that is no phone app, is an error', t => {
  assert.equal(check(t, 'a.apk', without(android, 'sdcpp'), []).code, 0);
  assert.match(check(t, 'a.apk', android, ['--needs', 'typo']).says, /No such engine: typo/);
  assert.notEqual(check(t, 'a.apk', { 'readme.txt': 'x' }).code, 0);
});
