# Adding a kind of AI, or an engine

`run({ type, model, input, params })` is the only way in. Each kind (`chat`, `embed`, `image`, `stt`…) lives in its own files and plugs into the core in a few one-line places. `src/textKinds.ts` is the example to copy.

## Files you write

- **`src/<kind>.ts`**, or a folder. It holds the input and result types, a loader for each engine, and the kind itself:

```ts
export const sttKind: Kind = {
  loaders: { 'whisper.cpp': loadWhisper }, // one for each runtime
  job: sttJob, // checks the input at once, then works on the loaded model
  files: sttFiles // only when a model is more than one file and its projector
};
```

- **The loader:** `async (ask, index) => ({ engine })`. `ask.plan.steps[index]` has the chip to use, `ask.model` the files, `ask.settings` how to load, and `ask.here` the phone.
- **The engine:** an object that implements `EngineModel` (`src/engine.ts`): `device`, `broken`, `about()`, `release()`, and the method that does your work.
- **The job:** `(request, options, stopper) => async loaded => result`. The result has `type`, `model`, `timings` and `ran_on: ranOn(loaded, share)`.

## Lines you add to shared files

| File              | Line                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/kinds.ts`    | Your kind in `KINDS`, its result in `ResultByType`, and its listeners in `RunOptions` (`extends …, SpeechListeners`)                                         |
| `src/engine.ts`   | Your method on `EngineModel`, optional, with its types imported from your file: `transcribe?(…): Promise<Timed<Heard>>`                                      |
| `src/facts.ts`    | Your engines in `ENGINES`, and how to tell their models apart by name. An engine and chip that `phoneEngines()` in the router does not list goes in `more()` |
| `src/settings.ts` | A load setting nobody has yet, optional, named as on the server                                                                                              |
| `src/index.ts`    | What an app may import                                                                                                                                       |

`src/run.ts` needs no change. If you think yours does, ask its owner first.

## Rules the core keeps for you

- **Turns:** jobs of one kind run one after another. Different kinds can run at the same time.
- **Memory:** one model for each kind. A new model of a kind replaces the old one. Models of different kinds stay side by side until `unload(type)` or `releaseAll()`: the core does not guess what fits, the caller does. So `release()` must give everything back, and wait for a native job that still runs.
- **Falling back:** throw `EngineStepError` when a chip fails before any output. The next chip is tried and `ran_on.fallback_from` says why. Throw `OgaiError(message, status, [], code)` when no chip would help (a missing file, a bad input): that ends the run with your words.
- **Stopping:** `stopper.onStop(() => native.stop())`. Check `stopper.requested` between steps. A kind with something to show for its work so far returns it. Otherwise throw `OgaiError('Stopped.', 499, [], 'stopped')`.
- **A model that stopped answering:** set `broken = true`. The next run loads it again.
- **Phone rules** (which chip gives wrong answers, which crashes) belong here, with the reason and the test beside them. An app never holds one.

## Native code

- **Android:** `android/src/main/java/ai/offgrid/ogai/<name>/`, with the module added in `OgaiPackage.java`. C++ goes in `android/src/main/cpp/<name>/` with its own `CMakeLists.txt`, added from the main one by `add_subdirectory`. Module names start with `Ogai`. Free native memory in `invalidate()`, or a reload in development keeps the model.
- **iPhone:** `ios/<name>/`, with that name in `source_files` in the podspec (`speech` and `pictures` are there already).
- **C++ both phones use:** `native/<name>/`. Add it to `files` in `package.json`.
- **A library** an engine needs goes in `android/build.gradle` or the podspec here, never in the app. A Swift package with its own GPU programs is linked by the app target: see `OgaiPackagesLinkedByApp` in the podspec.
- **Large prebuilt files** are fetched by the build and checked against a SHA-256 (`OgaiLiteRt` in the podspec), not committed.

## Tests

`test/run.test.mjs` runs the real package and the real router. Only what the phone supplies is faked, at `BOUNDARY` and `native.NativeModules`. For a kind, write `test/<kind>.test.mjs` with a fake of its native module that behaves like the real one: it sends the same events in the same order, and stops only when told to. Test at least:

- the result, and where it says it ran
- stop, before and during the work
- a chip that fails and the next one that takes over
- a missing or broken file
- that `release()` was called, and not under a running job

Then `npm run typecheck && npm test`.
