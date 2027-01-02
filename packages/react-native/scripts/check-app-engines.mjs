#!/usr/bin/env node
/**
 * Release check for a finished phone app: opens the built file and lists the engines inside it.
 *
 *   node scripts/check-app-engines.mjs app-release.apk
 *   node scripts/check-app-engines.mjs app-release.aab MyApp.ipa --needs stable-diffusion.cpp,local-dream,core-ml-pictures
 *
 * Without --needs it only lists. With it, it stops the release (exit 1) when an engine the app needs is missing, or has
 * lost a part, such as its NPU files. An engine that is not made for a platform is not asked for there.
 *
 * Add --no-reporting to stop the release too when something in it reports to its maker: Sentry, Firebase Analytics and
 * the like, or Google's event uploader with a place to send.
 *
 * Needs Node 22+ and `unzip`. It reads the finished file only, so source code or build settings can't fool it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lib = name => `lib/arm64-v8a/${name}.so`;
/** Qualcomm's libraries come with this package, or with the app (`ext.ogaiQualcommInApp`). */
const qualcomm = (name, inApp = name) => [lib(name), `assets/qnnlibs/${inApp}.so`];
const each = (values, part) => values.map(part);
/** `after('_', 'v8')` is `_v8`; with no build name it's nothing. */
const after = (mark, build) => (build ? mark + build : '');

/** llama.cpp comes once per kind of phone processor, and the app picks one as it starts. */
const LLAMA_NPU = 'v8_2_dotprod_i8mm_hexagon_opencl';
const LLAMA_BUILDS = [
  '',
  'v8',
  'v8_2',
  'v8_2_dotprod',
  'v8_2_i8mm',
  'v8_2_dotprod_i8mm',
  'v8_2_dotprod_opencl',
  'v8_2_dotprod_vulkan',
  'v8_2_dotprod_i8mm_vulkan',
  LLAMA_NPU
];

/**
 * What each engine leaves in a finished app. `file` is the end of its path in an APK or AAB, or its path inside the
 * iPhone app, and a list means any one of them. No `file` means the app's own code: its program on iPhone, every
 * classes.dex on Android. `holds` is text that must be inside that file.
 * To add an engine, add a row.
 */
export const ENGINES = [
  {
    id: 'llama.cpp',
    does: 'chat, search and reranking',
    android: [
      ...each(LLAMA_BUILDS, build => ({
        part: `engine${after(' ', build)}`,
        file: lib(`librnllama${after('_', build)}`),
        holds: 'llama_model_load'
      })),
      ...each(LLAMA_BUILDS, build => ({
        part: `bridge to the app${after(' ', build)}`,
        file: lib(`librnllama_jni${after('_', build)}`)
      })),
      { part: 'NPU', file: lib(`librnllama_${LLAMA_NPU}`), holds: 'ggml-hex: ' },
      { part: 'OpenCL GPU', file: lib(`librnllama_${LLAMA_NPU}`), holds: 'ggml_opencl: ' },
      { part: 'OpenCL GPU without an NPU', file: lib('librnllama_v8_2_dotprod_opencl'), holds: 'ggml_opencl: ' },
      { part: 'Vulkan GPU', file: lib('librnllama_v8_2_dotprod_vulkan'), holds: 'ggml_vulkan: ' },
      ...each([73, 75, 79, 81, 85], v => ({ part: `NPU v${v}`, file: `assets/ggml-hexagon/libggml-htp-v${v}.so` }))
    ],
    ios: [
      { part: 'engine', file: 'Frameworks/rnllama.framework/rnllama', holds: 'llama_model_load' },
      { part: 'Metal GPU', file: 'Frameworks/rnllama.framework/rnllama', holds: 'ggml_metal' },
      { part: 'bridge to the app', holds: 'RNLlama' }
    ]
  },
  {
    id: 'litert-lm',
    does: 'chat',
    android: [
      { part: 'engine', file: lib('liblitertlm_jni') },
      { part: 'Google Tensor NPU', file: lib('libLiteRtDispatch_GoogleTensor') }
    ],
    ios: [
      { part: 'engine', file: 'Frameworks/CLiteRTLM.framework/CLiteRTLM' },
      { part: 'bridge to the app', holds: 'OgaiLiteRt' }
    ]
  },
  {
    id: 'mlx',
    does: 'chat',
    ios: [
      { part: 'engine', holds: '11MLXLMCommon' },
      { part: 'photo reading', holds: '6MLXVLM' },
      { part: 'Metal GPU code', file: 'mlx-swift_Cmlx.bundle/default.metallib' },
      { part: 'bridge to the app', holds: 'MLXChat' }
    ]
  },
  {
    id: 'stable-diffusion.cpp',
    does: 'pictures and clips',
    android: [
      { part: 'engine', file: lib('libogai_sdcpp'), holds: 'stable-diffusion.cpp' },
      { part: 'engine for older chips', file: lib('libogai_sdcpp_compat'), holds: 'stable-diffusion.cpp' },
      { part: 'word lists', file: lib('libogai_sdcpp_data') },
      { part: 'Vulkan GPU', file: lib('libogai_sdcpp'), holds: 'ggml_vulkan: ' },
      { part: 'OpenCL GPU', file: lib('libogai_sdcpp'), holds: 'ggml_opencl: ' },
      { part: 'NPU', file: lib('libogai_sdcpp'), holds: 'ggml-hex: ' },
      ...each([73, 75, 79, 81], v => ({
        part: `NPU v${v}`,
        file: `assets/ogai-media-hexagon/liboffgrid-video-htp-v${v}.so`
      }))
    ],
    ios: [
      { part: 'engine', file: 'Frameworks/OgaiSdCpp.framework/OgaiSdCpp', holds: 'stable-diffusion.cpp' },
      { part: 'Metal GPU', file: 'Frameworks/OgaiSdCpp.framework/OgaiSdCpp', holds: 'ggml_metal' },
      { part: 'bridge to the app', holds: 'OgaiSdCppModule' }
    ]
  },
  {
    id: 'local-dream',
    does: 'pictures',
    android: [
      { part: 'engine', file: lib('libstable_diffusion_core') },
      { part: 'Qualcomm NPU', file: qualcomm('libQnnHtp') },
      { part: 'Qualcomm system', file: qualcomm('libQnnSystem') },
      ...each([68, 69, 73, 75, 79, 81], v => ({ part: `Qualcomm NPU v${v}`, file: qualcomm(`libQnnHtpV${v}Skel`) })),
      ...each([68, 69, 73, 75, 79, 81], v => ({
        part: `Qualcomm NPU v${v} link`,
        file: qualcomm(`libQnnHtpV${v}Stub`)
      }))
    ]
  },
  {
    id: 'core-ml-pictures',
    does: 'pictures',
    ios: [
      { part: "Apple's Stable Diffusion", holds: '15StableDiffusion' },
      { part: 'bridge to the app', holds: 'OgaiCoreMlModule' }
    ]
  },
  {
    id: 'whisper.cpp',
    does: 'transcription',
    android: [
      ...each(['', '_v8', '_v8fp16_va_2'], v => ({
        part: `engine${v}`,
        file: lib(`librnwhisper${v}`),
        holds: 'whisper_init_from_file'
      })),
      { part: 'bridge to the app', holds: 'com/rnwhisper/RNWhisperModule;' }
    ],
    ios: [
      { part: 'engine', file: 'Frameworks/rnwhisper.framework/rnwhisper', holds: 'whisper_init_from_file' },
      { part: 'Metal GPU', file: 'Frameworks/rnwhisper.framework/rnwhisper', holds: 'ggml_metal' },
      { part: 'Core ML', file: 'Frameworks/rnwhisper.framework/rnwhisper', holds: 'CoreML.framework' }
    ]
  },
  {
    id: 'kokoro',
    does: 'voices',
    android: [
      { part: 'voice', file: lib('libRnExecutorch'), holds: 'createPhonemizer' },
      { part: 'ExecuTorch', file: lib('libexecutorch') },
      { part: 'ExecuTorch on the processor', file: lib('libxnnpack_executorch_backend'), holds: 'XnnpackBackend' }
    ],
    ios: [
      { part: 'voice', holds: 'createPhonemizer' },
      { part: 'ExecuTorch', file: 'Frameworks/ExecutorchLib.framework/ExecutorchLib' },
      { part: 'ExecuTorch on the processor', holds: 'XnnpackBackend' }
    ]
  },
  {
    id: 'picture-labels',
    does: 'the check of a picture by a small model',
    android: [
      { part: 'reader', holds: 'ai/offgrid/ogai/label/PictureModule;' },
      { part: 'OpenCV', file: lib('libRnExecutorch'), holds: 'toChannelsFirst' },
      { part: 'ExecuTorch', file: lib('libexecutorch') },
      { part: 'ExecuTorch on the processor', file: lib('libxnnpack_executorch_backend'), holds: 'XnnpackBackend' }
    ],
    ios: [
      { part: 'reader', holds: 'OgaiPicture' },
      { part: 'OpenCV', holds: 'toChannelsFirst' },
      { part: 'ExecuTorch', file: 'Frameworks/ExecutorchLib.framework/ExecutorchLib' },
      { part: 'ExecuTorch on the processor', holds: 'XnnpackBackend' }
    ]
  },
  {
    id: 'onnxruntime',
    does: "search on a Snapdragon's AI chip",
    android: [
      { part: 'engine', file: lib('libonnxruntime'), holds: 'QNNExecutionProvider' },
      { part: 'engine for Java', file: lib('libonnxruntime4j_jni') },
      { part: 'Qualcomm NPU', file: qualcomm('libQnnHtp') },
      { part: 'Qualcomm model builder', file: qualcomm('libQnnHtpPrepare', 'libQnnHtpV73') },
      { part: 'bridge to the app', holds: 'ai/offgrid/ogai/onnx/OnnxModule;' }
    ]
  },
  {
    id: 'phone-speech',
    does: "the phone's own transcription and voices",
    android: [{ part: 'bridge to the app', holds: 'ai/offgrid/ogai/speech/SpeechModule;' }],
    ios: [{ part: 'bridge to the app', holds: 'OgaiSpeech' }]
  }
];

/**
 * Libraries that send usage, crashes or device details to a company. `android` are the packages their classes live in,
 * `files` the start of the files they leave at the top of the app, `ios` a class in the app's program or its frameworks.
 * `registered` is for one that can only send once the Android manifest names it: being inside is then fine.
 */
export const REPORTERS = [
  {
    // ML Kit and parts of Firebase carry it. An app keeps it silent by taking this entry out of its manifest.
    name: "Google's event uploader",
    registered: 'com.google.android.datatransport.cct.CctBackendFactory',
    ios: 'GDTCORTransport'
  },
  // Only the parts that send. ML Kit brings Firebase's plumbing, and Google Play Services three of its error types.
  {
    name: 'Firebase',
    android: ['analytics', 'crashlytics', 'installations', 'perf', 'sessions'].map(
      part => `com.google.firebase.${part}`
    ),
    files: ['analytics', 'crashlytics', 'installations', 'perf', 'sessions'].map(part => `firebase-${part}`),
    ios: 'FIRInstallations'
  },
  {
    name: 'Google Analytics',
    android: ['com.google.android.gms.measurement'],
    files: ['play-services-measurement'],
    ios: 'GoogleAppMeasurement'
  },
  { name: 'Google Ads', android: ['com.google.android.gms.ads'], files: ['play-services-ads'], ios: 'GADMobileAds' },
  { name: 'Sentry', android: ['io.sentry'], ios: 'SentrySDK' },
  { name: 'Bugsnag', android: ['com.bugsnag'], ios: 'BugsnagClient' },
  { name: 'Facebook', android: ['com.facebook.appevents'], ios: 'FBSDKAppEvents' },
  { name: 'AppsFlyer', android: ['com.appsflyer'], ios: 'AppsFlyerLib' },
  { name: 'Adjust', android: ['com.adjust.sdk'], ios: 'ADJActivityHandler' },
  { name: 'Amplitude', android: ['com.amplitude'], ios: 'AMPDatabaseHelper' },
  { name: 'Mixpanel', android: ['com.mixpanel'], ios: 'MixpanelInstance' },
  { name: 'App Center', android: ['com.microsoft.appcenter'], ios: 'MSACAppCenter' },
  { name: 'Datadog', android: ['com.datadog'], ios: 'DatadogCore' },
  { name: 'New Relic', android: ['com.newrelic'], ios: 'NewRelicAgent' },
  { name: "Microsoft's event uploader", anywhere: 'mobile.events.data.microsoft.com' }
];

/** What reports to its maker in one app, each with where it was seen. */
export function reportersIn(app, reporters = REPORTERS) {
  const android = app.platform === 'android';
  const code = app.find();
  const programs = [code, ...app.libraries()].filter(Boolean);
  const manifest = android ? (app.find('AndroidManifest.xml') ?? app.find('manifest/AndroidManifest.xml')) : undefined;
  // An APK's manifest is UTF-16, a bundle's is UTF-8.
  const declared = name =>
    ['utf8', 'utf16le'].some(encoding => app.read(manifest).includes(Buffer.from(name, encoding)));
  const seenIn = ({ android: packages = [], files = [], registered, ios, anywhere }) => {
    if (anywhere) return programs.find(name => app.read(name).includes(anywhere));
    // A class's name stands between two zero bytes. A model's word list can hold the same letters as a plain word.
    if (!android) return programs.find(name => app.read(name).includes(`\0${ios}\0`));
    if (registered) return manifest && declared(registered) ? 'the manifest' : undefined;
    if (code && packages.some(name => app.read(code).includes(`L${name.replaceAll('.', '/')}/`))) return code;
    if (manifest && packages.some(name => declared(`${name}.`))) return 'the manifest';
    return app.topFiles().find(name => files.some(start => name.startsWith(start)));
  };
  return reporters.flatMap(reporter => {
    const where = seenIn(reporter);
    return where ? [`${reporter.name} is inside (${where})`] : [];
  });
}

/** Which of an engine's parts the app is missing; null when the engine isn't made for that platform. */
export function missingParts(engine, app) {
  const parts = engine[app.platform];
  if (!parts) return null;
  return parts.filter(({ file, holds }) => {
    const name = [file].flat().map(app.find).find(Boolean);
    return !name || (holds && !app.read(name).includes(holds));
  });
}

/** The engines in one app, and what stops its release: `needs` are the ids it must hold whole. */
export function checkApp(app, needs = [], engines = ENGINES) {
  const unknown = needs.filter(id => !engines.some(engine => engine.id === id));
  if (unknown.length)
    throw new Error(`No such engine: ${unknown.join(', ')}. Known: ${engines.map(e => e.id).join(', ')}.`);
  const found = [];
  const problems = [];
  for (const engine of engines) {
    const missing = missingParts(engine, app);
    if (!missing) continue;
    const parts = engine[app.platform];
    if (!missing.length) found.push(`${engine.id} (${engine.does}): ${parts.map(p => p.part).join(', ')}`);
    else if (needs.includes(engine.id))
      problems.push(
        missing.length === parts.length
          ? `${engine.id} (${engine.does}) is not in the app`
          : `${engine.id} (${engine.does}) is missing: ${missing.map(p => p.part).join(', ')}`
      );
  }
  return { found, problems };
}

/** A framework's own program, or a loose library. */
const IPHONE_LIBRARY = /^Frameworks\/(?:([^/]+)\.framework\/\1|[^/]+\.dylib)$/;

/** A built .apk, .aab or .ipa, read with unzip, or the .xcarchive an .ipa is made from. */
export function openApp(file) {
  if (statSync(file).isDirectory()) return openArchive(file);
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the unzip of the machine that releases
  const unzip = (...args) => execFileSync('unzip', args, { maxBuffer: 2 ** 30, stdio: ['ignore', 'pipe', 'inherit'] });
  const names = unzip('-Z1', file).toString('utf8').split('\n');
  const main = names.map(name => /^Payload\/([^/]+)\.app\//.exec(name)?.[1]).find(Boolean);
  const platform = main ? 'ios' : names.some(name => /(^|\/)lib\/arm64-v8a\//.test(name)) ? 'android' : null;
  if (!platform) throw new Error(`${file} is not a phone app: no arm64 libraries and no iPhone app inside.`);
  const read = new Map();
  const dex = names.filter(name => /^(base\/dex\/)?classes\d*\.dex$/.test(name));
  const code = 'the compiled code';
  const onIphone = part => names.find(name => name === `Payload/${main}.app/${part ?? main}`);
  const onAndroid = part => {
    if (part) return names.find(name => name === part || name === `base/${part}`);
    return dex.length ? code : undefined;
  };
  return {
    platform,
    find: platform === 'ios' ? onIphone : onAndroid,
    libraries: () =>
      names.filter(name =>
        main
          ? IPHONE_LIBRARY.exec(name.slice(`Payload/${main}.app/`.length))
          : /(^|\/)lib\/arm64-v8a\/.+\.so$/.test(name)
      ),
    topFiles: () => names.map(name => name.replace(/^base\/root\//, '')).filter(name => name && !name.includes('/')),
    read: name => {
      if (!read.has(name)) read.set(name, unzip('-p', file, ...(name === code ? dex : [name])));
      return read.get(name);
    }
  };
}

function openArchive(folder) {
  const apps = path.join(folder, 'Products/Applications');
  const main = readdirSync(apps).find(name => name.endsWith('.app'));
  if (!main) throw new Error(`${folder} has no iPhone app inside.`);
  const inside = part => path.join(apps, main, part ?? main.slice(0, -'.app'.length));
  return {
    platform: 'ios',
    find: part => (existsSync(inside(part)) ? inside(part) : undefined),
    libraries: () => {
      const frameworks = inside('Frameworks');
      if (!existsSync(frameworks)) return [];
      const files = readdirSync(frameworks, { recursive: true }).map(name => `Frameworks/${name}`);
      return files.filter(name => IPHONE_LIBRARY.test(name)).map(inside);
    },
    topFiles: () => [],
    read: name => readFileSync(name)
  };
}

function main(given) {
  const noReporting = given.includes('--no-reporting');
  const args = given.filter(arg => arg !== '--no-reporting');
  const at = args.indexOf('--needs');
  const needs = at < 0 ? [] : (args[at + 1] ?? '').split(',').filter(Boolean);
  const files = at < 0 ? args : args.filter((_, i) => i !== at && i !== at + 1);
  if (!files.length || (at >= 0 && !needs.length)) {
    console.error('Usage: check-app-engines.mjs <app.apk|app.aab|app.ipa>... [--needs id,id] [--no-reporting]');
    return 2;
  }
  let stopped = false;
  for (const file of files) {
    const app = openApp(file);
    const { found, problems } = checkApp(app, needs);
    console.log(path.basename(file));
    for (const line of found) console.log(`  has ${line}`);
    if (!found.length) console.log('  no engine it knows');
    if (noReporting) {
      const reporters = reportersIn(app);
      problems.push(...reporters);
      if (!reporters.length) console.log('  has nothing that reports to its maker');
    }
    for (const problem of problems) console.error(`  STOP: ${problem}`);
    stopped ||= problems.length > 0;
  }
  return stopped ? 1 : 0;
}

// An app reaches this through a link in its node_modules, so the real paths are compared.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
