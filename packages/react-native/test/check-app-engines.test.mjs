// A release goes out only when the finished app holds every engine it needs, whole. The apps here are real zip files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINES } from '../scripts/check-app-engines.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/check-app-engines.mjs', import.meta.url));
const NEEDS = [
  '--needs',
  'llama.cpp,litert-lm,mlx,stable-diffusion.cpp,local-dream,core-ml-pictures,whisper.cpp,kokoro,picture-labels,onnxruntime,phone-speech'
];

/** Every file the engines leave in an app, each with the text it must hold. */
function filesOf(platform, prefix, program) {
  const files = {};
  for (const engine of ENGINES)
    for (const { file, holds } of engine[platform] ?? []) {
      const name = prefix + ([file].flat()[0] ?? program);
      files[name] = `${files[name] ?? 'x'}\0${holds ?? ''}`;
    }
  return files;
}
// An app's code is in many files; the engines' part of it is in one of the later ones.
const android = { 'classes.dex': 'x', ...filesOf('android', '', 'classes12.dex') };
const iphone = filesOf('ios', 'Payload/My App.app/', 'My App');

function check(t, name, files, args = NEEDS, script = SCRIPT) {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-engines-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, 'in', file)), { recursive: true });
    writeFileSync(path.join(dir, 'in', file), text);
  }
  execFileSync('zip', ['-qr', path.join(dir, name), '.'], { cwd: path.join(dir, 'in') });
  const run = spawnSync(process.execPath, [script, path.join(dir, name), ...args], { encoding: 'utf8' });
  return { code: run.status, says: run.stdout + run.stderr };
}
const without = (files, part) => Object.fromEntries(Object.entries(files).filter(([name]) => !name.includes(part)));

test('a whole Android app passes, as an APK and as an AAB, and lists its engines', t => {
  const apk = check(t, 'app.apk', android);
  assert.equal(apk.code, 0, apk.says);
  assert.match(apk.says, /has stable-diffusion\.cpp \(pictures and clips\): .*Vulkan GPU.*NPU v81/);
  assert.match(apk.says, /has local-dream/);
  assert.match(apk.says, /has whisper\.cpp \(transcription\)/);
  assert.match(apk.says, /has kokoro \(voices\)/);
  assert.match(apk.says, /has picture-labels/);
  assert.match(apk.says, /has onnxruntime \(search on a Snapdragon's AI chip\)/);
  assert.match(apk.says, /has phone-speech/);
  assert.doesNotMatch(apk.says, /core-ml/);
  const aab = Object.fromEntries(
    Object.entries(android).map(([name, text]) => [`base/${name.endsWith('.dex') ? 'dex/' : ''}${name}`, text])
  );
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
    'no NPU file for the newest chips',
    'a.apk',
    without(android, 'ggml-htp-v85'),
    /STOP: llama\.cpp .* is missing: NPU v85$/m
  ],
  [
    'no LiteRT',
    'a.apk',
    without(without(android, 'litertlm'), 'LiteRtDispatch'),
    /STOP: litert-lm .* is not in the app$/m
  ],
  ['no graphics code for MLX', 'a.ipa', without(iphone, 'mlx-swift_Cmlx'), /STOP: mlx .* is missing: Metal GPU code$/m],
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
  ['no Whisper', 'a.apk', without(android, 'rnwhisper'), /STOP: whisper\.cpp .* is missing/],
  [
    'ExecuTorch built without its processor part',
    'a.apk',
    without(android, 'xnnpack'),
    /STOP: kokoro .* is missing: ExecuTorch on the processor$/m
  ],
  [
    'ExecuTorch built without its picture reader',
    'a.apk',
    { ...android, 'lib/arm64-v8a/libRnExecutorch.so': 'loadTextToSpeechKokoro' },
    /STOP: picture-labels .* is missing: reader$/m
  ],
  [
    'ONNX Runtime without the part that builds a model for the NPU',
    'a.apk',
    without(android, 'libQnnHtpPrepare'),
    /STOP: onnxruntime .* is missing: Qualcomm model builder$/m
  ],
  [
    "no bridge to the phone's own speech",
    'a.apk',
    { ...android, 'classes12.dex': 'com/rnwhisper/RNWhisperModule;' },
    /STOP: phone-speech .* is not in the app/
  ],
  ['no Whisper on iPhone', 'a.ipa', without(iphone, 'rnwhisper.framework'), /STOP: whisper\.cpp .* is not in the app/],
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

test('it checks when an app runs it through the link in its node_modules', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(path.dirname(path.dirname(SCRIPT)), path.join(dir, 'react-native'));
  const linked = path.join(dir, 'react-native/scripts/check-app-engines.mjs');
  assert.match(check(t, 'a.apk', android, NEEDS, linked).says, /has whisper\.cpp/);
  assert.equal(check(t, 'a.apk', without(android, 'rnwhisper'), NEEDS, linked).code, 1);
});

test('an app may bring its own Qualcomm libraries, and they have to be whole', t => {
  const own = { ...without(android, 'libQnn') };
  for (const name of [
    'Htp',
    'System',
    ...[68, 69, 73, 75, 79, 81].flatMap(v => [`HtpV${v}`, `HtpV${v}Skel`, `HtpV${v}Stub`])
  ])
    own[`assets/qnnlibs/libQnn${name}.so`] = 'x';
  const { code, says } = check(t, 'a.apk', own);
  assert.equal(code, 0, says);
  assert.match(check(t, 'a.apk', without(own, 'V79Skel')).says, /STOP: local-dream .* is missing: Qualcomm NPU v79$/m);
});

const QUIET = [...NEEDS, '--no-reporting'];
test("a reporting library's name in a model's word list is only a word", t => {
  const app = { ...iphone };
  app['Payload/My App.app/Frameworks/OgaiSdCpp.framework/OgaiSdCpp'] += '"FBSDKAppEvents":93356,';
  const { code, says } = check(t, 'a.ipa', app, QUIET);
  assert.equal(code, 0, says);
});

test('the Firebase error types inside Google Play Services are not Firebase', t => {
  const app = { ...android, 'classes.dex': 'Lcom/google/firebase/FirebaseException;' };
  assert.equal(check(t, 'a.apk', app, QUIET).code, 0);
});

test('an app where nothing reports to its maker passes, on both platforms', t => {
  for (const [name, files] of [
    ['a.apk', android],
    ['a.ipa', iphone]
  ]) {
    const { code, says } = check(t, name, files, QUIET);
    assert.equal(code, 0, says);
    assert.match(says, /has nothing that reports to its maker/);
  }
});

const more = (files, name, text) => ({ ...files, [name]: `${files[name] ?? ''}\0${text}` });
const discovery = 'com.google.android.datatransport.runtime.backends.TransportBackendDiscovery';
const manifest = `${discovery}\0backend:com.google.android.datatransport.cct.CctBackendFactory`;
// What ML Kit's barcode scanner leaves in an app.
const scanner = more(
  {
    ...android,
    'firebase-encoders.properties': 'x',
    'transport-runtime.properties': 'x',
    'barcode-scanning.properties': 'x'
  },
  'classes12.dex',
  'Lcom/google/mlkit/vision/A;Lcom/google/firebase/components/B;Lcom/google/android/datatransport/cct/CctBackendFactory;'
);

test("ML Kit may be inside while Google's uploader has nowhere to send", t => {
  const quiet = { ...scanner, 'AndroidManifest.xml': Buffer.from(discovery, 'utf16le') };
  const { code, says } = check(t, 'a.apk', quiet, QUIET);
  assert.equal(code, 0, says);
  assert.match(says, /has nothing that reports to its maker/);
});

for (const [what, name, files, says] of [
  [
    'ML Kit and its uploader registered',
    'a.apk',
    { ...scanner, 'AndroidManifest.xml': Buffer.from(manifest, 'utf16le') },
    /STOP: Google's event uploader is inside \(the manifest\)/
  ],
  [
    'Firebase in a bundle',
    'a.aab',
    { 'base/lib/arm64-v8a/a.so': 'x', 'base/dex/classes.dex': 'Lcom/google/firebase/analytics/B;' },
    /STOP: Firebase is inside/
  ],
  [
    "Google's uploader in an APK's manifest",
    'a.apk',
    { ...android, 'AndroidManifest.xml': Buffer.from(manifest, 'utf16le') },
    /STOP: Google's event uploader is inside \(the manifest\)/
  ],
  [
    "Google's uploader in a bundle's manifest",
    'a.aab',
    { 'base/lib/arm64-v8a/a.so': 'x', 'base/manifest/AndroidManifest.xml': manifest },
    /STOP: Google's event uploader is inside \(the manifest\)/
  ],
  [
    'a shrunk Firebase, known by the file it leaves',
    'a.apk',
    { ...android, 'firebase-crashlytics.properties': 'x' },
    /STOP: Firebase is inside/
  ],
  [
    "Microsoft's uploader in a native library",
    'a.apk',
    more(android, 'lib/arm64-v8a/libonnxruntime.so', 'mobile.events.data.microsoft.com'),
    /STOP: Microsoft's event uploader is inside \(lib/
  ],
  [
    'Sentry in an iPhone framework',
    'a.ipa',
    { ...iphone, 'Payload/My App.app/Frameworks/Sentry.framework/Sentry': '\0SentrySDK\0' },
    /STOP: Sentry is inside/
  ],
  [
    'Firebase in an iPhone program',
    'a.ipa',
    more(iphone, 'Payload/My App.app/My App', 'FIRInstallations\0'),
    /STOP: Firebase is inside/
  ]
])
  test(`an app with ${what} is stopped, and only when asked`, t => {
    const args = name.endsWith('.aab') ? [] : NEEDS;
    const result = check(t, name, files, [...args, '--no-reporting']);
    assert.equal(result.code, 1, result.says);
    assert.match(result.says, says);
    assert.equal(check(t, name, files, args).code, 0);
  });

test('without --needs it only lists; an engine it does not know, or a file that is no phone app, is an error', t => {
  assert.equal(check(t, 'a.apk', without(android, 'sdcpp'), []).code, 0);
  assert.match(check(t, 'a.apk', android, ['--needs', 'typo']).says, /No such engine: typo/);
  assert.notEqual(check(t, 'a.apk', { 'readme.txt': 'x' }).code, 0);
});
