#!/usr/bin/env node
// Signs every program and library in a Windows engine pack that has no signature yet. Files their own makers signed
// (Microsoft's, NVIDIA's, Intel's) stay as they are.
//
//   node packages/server/engines/sign-windows.mjs <engine folder>
//
// It uses Azure Trusted Signing through jsign, so it runs on any system with Java, and takes the same settings as the
// desktop app's scripts/windows-signing.sh: secrets AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET; variables
// WIN_SIGNING_ENDPOINT, WIN_SIGNING_ACCOUNT and WIN_SIGNING_PROFILE. With none of the secrets the pack stays unsigned
// and it says so. With some settings missing, or a file it could not sign, it fails.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const JSIGN = 'https://github.com/ebourg/jsign/releases/download/7.7/jsign-7.7.jar';
const JSIGN_SHA256 = '61045bff112a523422fc0a8aa90b45c3606666608ad07b180809adc25dea4db1';

/** Whether a Windows file carries a signature, or null when it isn't a Windows program or library. */
function signed(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = bytes.readUInt32LE(0x3c);
  if (pe + 176 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550) return null;
  const directories = pe + 24 + (bytes.readUInt16LE(pe + 24) === 0x20b ? 112 : 96);
  return bytes.readUInt32LE(directories + 4 * 8 + 4) > 0;
}

const root = process.argv[2];
if (!root || !fs.existsSync(root)) {
  console.error('node sign-windows.mjs <engine folder>');
  process.exit(2);
}
const unsigned = () =>
  fs
    .readdirSync(root, { recursive: true })
    .filter(name => /\.(exe|dll)$/i.test(name))
    .map(name => path.join(root, name))
    .filter(file => signed(file) === false)
    .sort();

const { AZURE_CLIENT_SECRET, JSIGN_JAR } = process.env;
const files = unsigned();
if (!AZURE_CLIENT_SECRET) {
  console.error(`NOT SIGNED: ${files.length} Windows files, because no signing certificate is set up`);
  process.exit(0);
}
const setting = name => {
  if (process.env[name]) return process.env[name];
  console.error(`signing is half set up: ${name} is empty`);
  process.exit(1);
};
const tenant = setting('AZURE_TENANT_ID');
const client = setting('AZURE_CLIENT_ID');
// With or without https:// in front, as in the desktop app's settings.
const endpoint = new URL(setting('WIN_SIGNING_ENDPOINT').replace(/^(?!https:)/, 'https://')).host;
const alias = `${setting('WIN_SIGNING_ACCOUNT')}/${setting('WIN_SIGNING_PROFILE')}`;
if (!files.length) process.exit(0);

let jar = JSIGN_JAR;
if (!jar) {
  const reply = await fetch(JSIGN);
  if (!reply.ok) throw new Error(`${JSIGN}: ${reply.status}`);
  const bytes = Buffer.from(await reply.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== JSIGN_SHA256) throw new Error(`WRONG FILE ${JSIGN}`);
  jar = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jsign-')), 'jsign.jar');
  fs.writeFileSync(jar, bytes);
}
// One call for all of them. The password goes by environment: other programs can read a command line.
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
execFileSync(
  java,
  ['-jar', jar, '--storetype', 'TRUSTEDSIGNING', '--keystore', endpoint, '--storepass', 'env:SIGNING_PASSWORD']
    .concat(['--alias', alias, '--alg', 'SHA-256', '--name', 'OGAI-E', '--url', 'https://github.com/off-grid-ai/ogai-e'])
    .concat(files),
  { stdio: ['ignore', 2, 2], env: { ...process.env, SIGNING_PASSWORD: [tenant, client, AZURE_CLIENT_SECRET].join('|') } }
);
const left = unsigned();
for (const file of left) console.error(`NOT SIGNED ${path.relative(root, file)}`);
if (left.length) process.exit(1);
console.error(`signed ${files.length} Windows files`);
