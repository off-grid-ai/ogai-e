#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { GATEWAY_DEFAULT_PORT } from '@ogai/router';
import { serve } from './server.js';
import type { PackChip } from './machine.js';

const HELP = `ogai-e: every kind of local AI behind one API, on the fastest chip you have.

Usage:
  ogai-e [serve]                 start OGAI-E on http://127.0.0.1:${GATEWAY_DEFAULT_PORT}
  ogai-e pull <model>            download a model into a running OGAI-E
  ogai-e models [--all]          list the models you have (--all: every model you can pull)

Options:
  --port <n>          port to listen on (default ${GATEWAY_DEFAULT_PORT})
  --host <address>    address to listen on (default 127.0.0.1; 0.0.0.0 for your network)
  --api-key <key>     require "Authorization: Bearer <key>" (or set OGAI_E_API_KEY)
  --home <dir>        where engines and models live (default ~/.ogai-e, or OGAI_E_HOME)
  --pack <chip>       pick the engine pack: cuda, vulkan or metal (default: the fastest for this machine)
  --chip <chip>       run on cuda, vulkan, metal or cpu instead of the pack's own chip
  --engine-dir <dir>  use an engine folder already on disk instead of downloading a pack
  --checkpoint <c>    with pull: a Hugging Face file to pull as <model>, like org/repo:file.gguf
  --recipe <r>        with pull: the engine for that file: llamacpp, sd-cpp, whispercpp...
  -v, --version       print the version
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string' },
    host: { type: 'string' },
    'api-key': { type: 'string' },
    home: { type: 'string' },
    pack: { type: 'string' },
    chip: { type: 'string' },
    'engine-dir': { type: 'string' },
    manifest: { type: 'string' },
    'max-loaded': { type: 'string' },
    checkpoint: { type: 'string' },
    recipe: { type: 'string' },
    all: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  },
});

const command = positionals[0] ?? 'serve';
const port = Number(values.port ?? process.env.OGAI_E_PORT ?? GATEWAY_DEFAULT_PORT);
const apiKey = values['api-key'] ?? process.env.OGAI_E_API_KEY;
const base = `http://127.0.0.1:${port}`;
const auth: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {};

async function main(): Promise<void> {
  if (values.help) return void process.stdout.write(HELP);
  if (values.version) {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    return void console.log(pkg.version);
  }
  if (command === 'pull') {
    const model = positionals[1];
    if (!model) throw new Error('Name the model: ogai-e pull <model>');
    console.error(`Pulling ${model} into ${base}...`);
    const res = await fetch(`${base}/v1/models/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify({ model, ...(values.checkpoint ? { checkpoint: values.checkpoint } : {}), ...(values.recipe ? { recipe: values.recipe } : {}) }),
    });
    console.log(await res.text());
    process.exitCode = res.ok ? 0 : 1;
    return;
  }
  if (command === 'models') {
    const res = await fetch(`${base}/v1/models${values.all ? '?all=true' : ''}`, { headers: auth });
    const { data = [] } = (await res.json()) as { data?: { id: string; types: string[]; downloaded: boolean }[] };
    for (const m of data) console.log(`${m.downloaded ? '*' : ' '} ${m.id.padEnd(48)} ${m.types.join(', ')}`);
    return;
  }
  if (command !== 'serve') throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  const running = await serve({
    port,
    hostname: values.host ?? process.env.OGAI_E_HOST,
    home: values.home,
    pack: values.pack as PackChip | undefined,
    chip: values.chip,
    engineDir: values['engine-dir'],
    manifest: values.manifest,
    apiKey,
    maxLoaded: values['max-loaded'] ? Number(values['max-loaded']) : undefined,
  });
  console.error(`\nOGAI-E is ready on ${running.url}  (chip: ${running.lemonade.chip})`);
  console.error(`  curl ${running.url}/v1/run -d '{"type":"chat","model":"lfm3","input":{"messages":[{"role":"user","content":"hi"}]}}'\n`);
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    console.error('Stopping OGAI-E...');
    running.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((error: Error) => {
  console.error(`ogai-e: ${error.message}`);
  process.exit(1);
});
