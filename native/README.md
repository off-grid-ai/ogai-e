# native

This is the code the iOS (`swift/`) and Android (`kotlin/`) SDKs share, so each rule lives in one place.

- `router/entry.ts` wraps `packages/router` for phones. `node native/router/build.mjs` bundles it into
  `ogai-router.js`, about 20 KB with no dependencies. Both SDKs ship that file: iOS runs it in JavaScriptCore,
  Android in QuickJS. If you change the TypeScript, run the build again. `--check` fails while either copy is stale.
- `engine/` is the llama.cpp run loop in C: load on a chip, chat, embed, and report the chip llama.cpp loaded on.
  Swift calls it through the `COGAIEEngine` target, Kotlin through `libogaie.so`. The llama.cpp binaries come from
  the published `@ogai/llama.rn` package (`swift/scripts/fetch-llama.sh`, `kotlin/scripts/fetch-llama.sh`).
