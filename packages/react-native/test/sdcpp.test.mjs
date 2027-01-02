// The picture and clip engine's own parts: the C++ helpers compiled for real, and the scripts that build it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const NATIVE = fileURLToPath(new URL('../native/sdcpp', import.meta.url));
const BUILD = join(NATIVE, 'build');
const inFolder = run => t => {
  const folder = mkdtempSync(join(tmpdir(), 'ogai-sdcpp-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return run(folder);
};

for (const file of readdirSync(join(NATIVE, 'tests'))) {
  test(
    `C++: ${file}`,
    inFolder(folder => {
      const program = join(folder, 'test');
      execFileSync('c++', ['-std=c++17', '-Wall', '-Werror', '-o', program, join(NATIVE, 'tests', file)], {
        stdio: 'pipe'
      });
      execFileSync(program, { stdio: 'pipe' });
    })
  );
}

const patches = readFileSync(join(BUILD, 'patches.txt'), 'utf8')
  .split('\n')
  .map(line => line.trim())
  .filter(line => line && !line.startsWith('#'))
  .map(line => {
    const [tree, patch, platforms, ...rest] = line.split(/\s+/);
    return { tree, patch, platforms: platforms.split(','), rest };
  });

test('both phones have every method the engine is called with, or the call says it may be missing', () => {
  const at = path => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
  const [, rest] = at('src/media/native.ts').split('interface NativeSdCpp ');
  const [body] = rest.split('\n}');
  const needed = [...body.matchAll(/^ {2}(\w+)\(/gm)].map(([, name]) => name);
  assert.ok(needed.includes('generate') && needed.includes('cancel'));
  const has = (source, pattern) => new Set([...source.matchAll(pattern)].map(([, name]) => name));
  const ios = has(at('ios/pictures/SdCppModule.mm'), /RCT_(?:EXPORT|REMAP)_METHOD\((\w+)/g);
  const android = has(at('android/src/main/java/ai/offgrid/ogai/media/SdCppModule.kt'), /@ReactMethod\s+fun (\w+)/g);
  assert.deepEqual(
    needed.filter(name => !ios.has(name) || !android.has(name)),
    []
  );
});

test('every patch is listed once, with the tree and the platforms it is for', () => {
  assert.deepEqual(
    patches.map(p => p.patch).sort(),
    readdirSync(BUILD)
      .filter(file => file.endsWith('.patch'))
      .sort()
  );
  for (const { tree, platforms, rest } of patches) {
    assert.ok(['.', 'ggml'].includes(tree));
    assert.ok(platforms.length && platforms.every(platform => ['android', 'ios'].includes(platform)));
    assert.deepEqual(rest, []);
  }
});

test('a platform gets its own patches, in the order they are listed', () => {
  for (const platform of ['android', 'ios']) {
    const listed = execFileSync('bash', [join(BUILD, 'apply-patches.sh'), '--list', platform], { encoding: 'utf8' });
    assert.deepEqual(
      listed
        .trim()
        .split('\n')
        .map(file => basename(file)),
      patches.filter(p => p.platforms.includes(platform)).map(p => p.patch)
    );
  }
  assert.throws(() => execFileSync('bash', [join(BUILD, 'apply-patches.sh'), 'windows', '/tmp'], { stdio: 'pipe' }));
});

// A build prepares the source, then Gradle runs the same step again: the second run changes nothing, even when a later
// patch rewrote what an earlier one added, or the other platform's build used the checkout in between.
test(
  'patches apply again over a patched checkout, whichever platform patched it',
  inFolder(folder => {
    const source = join(folder, 'source');
    const file = join(source, 'a.cpp');
    const git = (at, ...args) =>
      execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        encoding: 'utf8'
      });
    const patch = (name, text) => {
      writeFileSync(file, text);
      writeFileSync(join(folder, name), git(source, 'diff'));
      git(source, 'commit', '-qam', name);
    };
    mkdirSync(join(source, 'ggml'), { recursive: true });
    git(source, 'init', '-q');
    git(join(source, 'ggml'), 'init', '-q');
    git(join(source, 'ggml'), 'commit', '-q', '--allow-empty', '-m', 'g');
    writeFileSync(file, 'one\ntwo\nthree\n');
    git(source, 'add', 'a.cpp');
    git(source, 'commit', '-qm', 'base');
    const base = git(source, 'rev-parse', 'HEAD').trim();
    patch('both.patch', 'one\nTWO\nthree\n');
    patch('phone.patch', 'one\nTWO, then more\nthree\n');
    git(source, 'reset', '-q', '--hard', base);
    writeFileSync(join(folder, 'patches.txt'), '. both.patch android,ios\n. phone.patch android\n');
    copyFileSync(join(BUILD, 'apply-patches.sh'), join(folder, 'apply-patches.sh'));
    const apply = platform =>
      execFileSync('bash', [join(folder, 'apply-patches.sh'), platform, source], { stdio: 'pipe' });

    apply('ios');
    assert.equal(readFileSync(file, 'utf8'), 'one\nTWO\nthree\n');
    apply('android');
    assert.equal(readFileSync(file, 'utf8'), 'one\nTWO, then more\nthree\n');
    const before = statSync(file).mtimeMs;
    apply('android');
    assert.equal(statSync(file).mtimeMs, before);
  })
);

// In shaderc's CMake, the target `glslc` is only the library; the compiler is `glslc_exe`. The real script runs here;
// git, python3 and cmake are stand-ins that leave what the real ones leave.
test(
  'the shader compiler is built and put where the engine build looks for it',
  inFolder(folder => {
    const tools = join(folder, 'tools');
    mkdirSync(tools);
    const tool = (name, body) => writeFileSync(join(tools, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    tool('git', 'for a in "$@"; do last="$a"; done; [ "$1" = clone ] && mkdir -p "$last/.git"; exit 0');
    tool('python3', 'exit 0');
    tool(
      'cmake',
      `[ "$1" = --build ] || exit 0
build="$2"; while [ $# -gt 0 ]; do [ "$1" = --target ] && target="$2"; shift; done
mkdir -p "$build/glslc"
case "$target" in
  glslc_exe) printf '#!/bin/sh\\n' > "$build/glslc/glslc"; chmod +x "$build/glslc/glslc" ;;
  glslc) : > "$build/glslc/libglslc.a" ;;
esac`
    );
    execFileSync('bash', [join(BUILD, 'build-shaderc.sh')], {
      env: { ...process.env, PATH: `${tools}:/usr/bin:/bin`, OGAI_SDCPP_BUILD_DIR: join(folder, 'build') },
      stdio: 'pipe'
    });
    accessSync(join(folder, 'build/shaderc/bin/glslc'), constants.X_OK);
  })
);

// Low priority alone made a clip 35% slower on an S25 Ultra (28 December 2026). With the GPU handed 32 operations at a
// time, the loss was gone.
test('a clip asks for low GPU priority only while it hands its work over in groups', () => {
  const code = file => readFileSync(join(NATIVE, file), 'utf8').replace(/\/\/[^\n]*/g, '');
  const low = patches.some(p => p.patch === 'android-opencl-low-priority.patch' && p.platforms.includes('android'));
  const grouped =
    /if \(preferred\.empty\(\)\)\s*sd_set_backend_eval_callback\(\[[\s\S]*?\}, &stopCheck\);/.test(
      code('VideoRuntime.hpp')
    ) && /mostOperations = 32;/.test(code('StopCheck.hpp'));
  assert.ok(!low || grouped);
});

// Every clip of 17 frames flashed at frame 12, and each Extend began from a picture with the wrong colours: a part of a
// clip was decoded without what came before it (iPhone and a computer, 2 January 2027).
test('the tiny decoder decodes a clip in parts only on an engine that carries its memory from part to part', () => {
  const code = readFileSync(join(NATIVE, 'VideoRuntime.hpp'), 'utf8').replace(/\/\/[^\n]*/g, '');
  assert.match(
    code,
    /if \(tiny\) \{\s*params\.vae_tiling_params\.temporal_tiling = true;\s*params\.vae_tiling_params\.extra_tiling_args = "temporal_tile_frames=1";/
  );
  const carried = patches.find(p => p.patch === 'video-tiny-decoder-memory.patch');
  assert.deepEqual([...carried.platforms].sort(), ['android', 'ios']);
  const added = readFileSync(join(BUILD, carried.patch), 'utf8');
  assert.match(added, /^\+.*load_cache_tensor\(name\)/m);
  assert.match(added, /^\+.*persist_cache_tensor\(name, /m);
});
