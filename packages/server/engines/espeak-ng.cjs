#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// eSpeak NG where a native program can't be shipped (Windows, see build-speech-tools.sh): its own program, unchanged,
// compiled to WebAssembly (espeak-ng-wasm.js and espeak-ng.wasm, beside this file), run by Node.js in a process of its own.
//
//   node espeak-ng.cjs <eSpeak's options>    once, like the native program: text on stdin, sounds on stdout
//   node espeak-ng.cjs                       stays open: {"id", "args", "words"} on each line in, {"id", "status", "said",
//                                            "complained"} on each line out, until stdin ends
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const load = require('./espeak-ng-wasm.js');

const compiled = WebAssembly.compile(fs.readFileSync(path.join(__dirname, 'espeak-ng.wasm')));
compiled.catch(() => undefined); // whoever asks is told

/** One run of the program, from a clean start each time as the native one has. */
async function run(args, words) {
  const program = await compiled;
  const input = Buffer.from(words);
  const said = [];
  const complained = [];
  let at = 0;
  const espeak = await load({
    noInitialRun: true,
    stdin: () => (at < input.length ? input[at++] : null),
    print: line => said.push(line),
    printErr: line => complained.push(line),
    instantiateWasm: (imports, ready) => {
      WebAssembly.instantiate(program, imports).then(instance => ready(instance, program));
      return {};
    }
  });
  espeak.FS.mkdir('/voices');
  espeak.FS.mount(espeak.NODEFS, { root: __dirname }, '/voices');
  const status = espeak.callMain([...args.filter(arg => !arg.startsWith('--path=')), '--path=/voices']);
  return { status, said: said.map(line => `${line}\n`).join(''), complained: complained.join('\n') };
}

async function serve() {
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const { id, args, words } = JSON.parse(line);
    const answer = await run(args, words).catch(error => ({ status: 1, said: '', complained: String(error) }));
    process.stdout.write(`${JSON.stringify({ id, ...answer })}\n`);
  }
}

async function once(args) {
  const { status, said, complained } = await run(args, args.includes('--stdin') ? fs.readFileSync(0) : '');
  process.stdout.write(said);
  if (complained) process.stderr.write(`${complained}\n`);
  process.exitCode = status;
}

const args = process.argv.slice(2);
(args.length ? once(args) : serve()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
