// Signing the Windows packs, with a fake Java in place of the one that asks Azure for a signature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.join(import.meta.dirname, '..', 'engines', 'sign-windows.mjs');
const SETTINGS = {
  AZURE_TENANT_ID: 'tenant',
  AZURE_CLIENT_ID: 'client',
  AZURE_CLIENT_SECRET: 'not-a-real-one',
  WIN_SIGNING_ENDPOINT: 'https://weu.codesigning.azure.net/',
  WIN_SIGNING_ACCOUNT: 'account',
  WIN_SIGNING_PROFILE: 'profile'
};
const PE = 0x40;
const SIGNATURE_SIZE = PE + 24 + 112 + 4 * 8 + 4;

/** As little of a Windows program as says whether it is signed. */
function program(size) {
  const bytes = Buffer.alloc(512);
  bytes.writeUInt16LE(0x5a4d, 0);
  bytes.writeUInt32LE(PE, 0x3c);
  bytes.writeUInt32LE(0x4550, PE);
  bytes.writeUInt16LE(0x20b, PE + 24);
  bytes.writeUInt32LE(size, SIGNATURE_SIZE);
  return bytes;
}

function sign(t, settings, skips = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-sign-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = path.join(dir, 'engine');
  fs.mkdirSync(path.join(engine, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'java', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(engine, 'lemond.exe'), program(0));
  fs.writeFileSync(path.join(engine, 'bin', 'ggml.dll'), program(0));
  fs.writeFileSync(path.join(engine, 'bin', 'MSVCP140.dll'), program(9000));
  fs.writeFileSync(path.join(engine, 'bin', 'espeak-ng.cjs'), 'script');
  const java = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(path.join(dir, 'asked.json'))}, JSON.stringify({ args, password: process.env.SIGNING_PASSWORD }));
for (const file of args.filter(arg => /\\.(exe|dll)$/.test(arg) && !arg.endsWith(${JSON.stringify(skips || 'none')}))) {
  const bytes = fs.readFileSync(file);
  bytes.writeUInt32LE(7000, ${SIGNATURE_SIZE});
  fs.writeFileSync(file, bytes);
}
`;
  fs.writeFileSync(path.join(dir, 'java', 'bin', 'java'), java, { mode: 0o755 });
  const env = { PATH: process.env.PATH, JAVA_HOME: path.join(dir, 'java'), JSIGN_JAR: 'jsign.jar', ...settings };
  const { status, stderr } = spawnSync(process.execPath, [script, engine], { env, encoding: 'utf8' });
  const asked = path.join(dir, 'asked.json');
  return {
    status,
    stderr,
    engine,
    asked: fs.existsSync(asked) ? JSON.parse(fs.readFileSync(asked, 'utf8')) : undefined
  };
}

test('every unsigned Windows file is signed, and one its maker signed is left alone', t => {
  const { status, stderr, engine, asked } = sign(t, SETTINGS);
  assert.equal(status, 0, stderr);
  assert.deepEqual(asked.args.slice(-2), [path.join(engine, 'bin', 'ggml.dll'), path.join(engine, 'lemond.exe')]);
  assert.equal(asked.args[asked.args.indexOf('--keystore') + 1], 'weu.codesigning.azure.net');
  assert.equal(asked.args[asked.args.indexOf('--alias') + 1], 'account/profile');
  assert.equal(fs.readFileSync(path.join(engine, 'bin', 'MSVCP140.dll')).readUInt32LE(SIGNATURE_SIZE), 9000);
});

test('the signing password is never on a command line, where other programs could read it', t => {
  const { asked } = sign(t, SETTINGS);
  assert.equal(asked.password, 'tenant|client|not-a-real-one');
  assert.ok(!asked.args.join(' ').includes(SETTINGS.AZURE_CLIENT_SECRET));
});

test('a file that could not be signed stops the pack', t => {
  const { status, stderr } = sign(t, SETTINGS, 'lemond.exe');
  assert.equal(status, 1);
  assert.match(stderr, /NOT SIGNED lemond\.exe/);
});

test('without a certificate the pack stays unsigned and says so; with half the settings it stops', t => {
  const none = sign(t, {});
  assert.deepEqual([none.status, none.asked], [0, undefined]);
  assert.match(none.stderr, /NOT SIGNED: 2 Windows files/);
  const half = sign(t, { ...SETTINGS, WIN_SIGNING_PROFILE: '' });
  assert.deepEqual([half.status, half.asked], [1, undefined]);
  assert.match(half.stderr, /WIN_SIGNING_PROFILE is empty/);
});
