// What the code loads while an app runs, looked up in the packages that are really installed. The other tests put their
// own stand-ins there, so a path that an update took away would pass them all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = new URL('..', import.meta.url);
const { dependencies } = require('../package.json');
const packageOf = id => Object.keys(dependencies).find(name => id === name || id.startsWith(`${name}/`));

/** Where an app's bundler finds it: what the package exports under that name, or else the file at that place. */
function find(id) {
  try {
    return require.resolve(id);
  } catch {
    const name = packageOf(id);
    const folder = require.resolve.paths(name).map(at => path.join(at, name));
    return require.resolve(path.join(folder.find(existsSync), id.slice(name.length)));
  }
}

const loaded = new Map();
for (const file of globSync('src/**/*.ts', { cwd: ROOT }))
  for (const [, id] of readFileSync(new URL(file, ROOT), 'utf8').matchAll(/\brequire\(\s*['"`]([^'"`]+)['"`]/g))
    if (packageOf(id)) loaded.set(id, file);

test('the ExecuTorch and Whisper libraries are among them', () => {
  const ids = [...loaded.keys()];
  for (const name of ['react-native-executorch', 'whisper.rn'])
    assert.ok(
      ids.some(id => id.startsWith(name)),
      `${name} is not in ${ids}`
    );
});

for (const [id, file] of loaded)
  test(`${id}, which ${file} loads, is in the installed version`, () => {
    assert.ok(existsSync(find(id)));
  });

test('a path that is not there is noticed', () => {
  assert.throws(() => find('react-native-executorch/legacy'), { code: 'MODULE_NOT_FOUND' });
});
