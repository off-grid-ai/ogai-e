#!/usr/bin/env node
// `ogai` is `ogai-e` under a shorter name. A leading `-e` is dropped, so `npx ogai -e` works like `npx ogai-e`.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const pkgPath = require.resolve('ogai-e/package.json');
const cli = join(dirname(pkgPath), require(pkgPath).bin['ogai-e']);
const args = process.argv.slice(2);
if (args[0] === '-e') args.shift();
process.argv = [process.argv[0], cli, ...args];
await import(pathToFileURL(cli).href);
