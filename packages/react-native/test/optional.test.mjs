// An app installs only the engines it uses. Metro builds an app without the others only when each `require` of them
// stands directly in a try block, so this asks Metro itself how it reads the package people get.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const fromMetro = createRequire(require.resolve('metro/package.json'));
const { parseSync } = fromMetro('@babel/core');
const { default: collectDependencies } = fromMetro('metro/private/ModuleGraph/worker/collectDependencies');

test('an app builds without the engines it does not install', () => {
  const code = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
  const ast = parseSync(code, { babelrc: false, configFile: false, sourceType: 'unambiguous' });
  const { dependencies } = collectDependencies(ast, {
    asyncRequireModulePath: 'async',
    dependencyMapName: null,
    dynamicRequires: 'reject',
    inlineableCalls: [],
    keepRequireNames: true,
    allowOptionalDependencies: true,
    unstable_allowRequireContext: false
  });
  const optional = new Map(dependencies.map(({ name, data }) => [name, data.isOptional === true]));
  for (const name of ['react-native-executorch', 'react-native-worklets', 'whisper.rn', '@dr.pogodin/react-native-fs'])
    assert.equal(optional.get(name), true, `${name} is not optional for Metro`);
});
