#!/usr/bin/env node
// Sets up a brand new React Native app the way packages/react-native/README.md says, and builds it for Android.
//
//   node scripts/release/try-react-native.mjs <empty folder> <React Native version> <package> [more packages]
//
// <package> is what people would get from npm (@ogai/react-native@0.6.1), or a file from `npm pack`. A release that is
// not out yet needs the packed router beside it, as another package. The commands and the build settings are read from
// the README, so a step that is missing or wrong there fails here. Needs Java 17 and the Android SDK.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [folder, reactNative, ours, ...more] = process.argv.slice(2);
if (!ours) throw new Error('Say the folder, the React Native version and the package.');
const readme = fs.readFileSync(path.join(import.meta.dirname, '../../packages/react-native/README.md'), 'utf8');
const app = path.join(path.resolve(folder), 'NewUser');

/** The code in the README's first block of a language that has `text` in it. */
function block(language, text) {
  const blocks = [...readme.matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)];
  const found = blocks.find(([, name, code]) => name === language && code.includes(text));
  if (!found) throw new Error(`The README has no ${language} block with "${text}".`);
  return found[2].trim();
}
function run(command, args, cwd) {
  console.log(`\n$ ${[command, ...args].join(' ')}`);
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, CI: 'true' } });
}
function edit(name, change) {
  const file = path.join(app, name);
  const before = fs.readFileSync(file, 'utf8');
  const after = change(before);
  if (after === before) throw new Error(`The README's step does not fit a new app's ${name}.`);
  fs.writeFileSync(file, after);
}

fs.mkdirSync(folder, { recursive: true });
const init = ['init', 'NewUser', '--version', reactNative, '--pm', 'npm', '--skip-git-init', '--install-pods', 'false'];
run('npx', ['--yes', '@react-native-community/cli@latest', ...init], path.resolve(folder));

const packages = [ours, ...more].map(name => (fs.existsSync(name) ? path.resolve(name) : name));
const [npm, ...words] = block('bash', 'npm install').split('\n')[0].split(' ');
run(
  npm,
  words.flatMap(word => (word === '@ogai/react-native' ? packages : [word])),
  app
);

const [, major, minor] = fs
  .readFileSync(path.join(app, 'android/build.gradle'), 'utf8')
  .match(/kotlinVersion = "(\d+)\.(\d+)/);
if (Number(major) * 100 + Number(minor) < 203) {
  const [version, classpath] = block('gradle', 'kotlinVersion')
    .split('\n')
    .map(line => line.split(' // ')[0]);
  edit('android/build.gradle', text => text.replace(/kotlinVersion = .*/, () => version));
  edit('android/build.gradle', text => text.replace(/classpath\("org\.jetbrains\.kotlin:.*/, () => classpath));
}
edit('android/app/build.gradle', text =>
  text.replace(/^android \{$/m, start => `${start}\n${block('gradle', 'packaging')}`)
);

// The README's first example, so the app's JavaScript has the package in it too.
const [use, ...example] = block('ts', 'run({').split('\n');
edit('App.tsx', text => `${use}\n${text}\nexport async function ask() {\n${example.join('\n')}\n}\n`);

const gradle = ['--no-daemon', '--max-workers=4', '-PreactNativeArchitectures=arm64-v8a', 'assembleRelease'];
run('./gradlew', gradle, path.join(app, 'android'));
const apk = 'android/app/build/outputs/apk/release/app-release.apk';
run(
  'node',
  ['node_modules/@ogai/react-native/scripts/check-app-engines.mjs', apk, '--needs', 'llama.cpp,litert-lm'],
  app
);
console.log(`\nA new React Native ${reactNative} app builds with the README's steps.`);
