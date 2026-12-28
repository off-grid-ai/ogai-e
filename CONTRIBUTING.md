# Contributing to OGAI-E

Thanks for helping. You can run one local AI engine on every chip because people like you fix the edges, so here's how to get a change in fast.

## Set up

```bash
git clone --recurse-submodules https://github.com/off-grid-ai/ogai-e.git
cd ogai-e
npm ci
```

Python work happens in `python/`, Swift in `swift/` with `Package.swift` at the root, and Android in `kotlin/`.

## Before you open a pull request

```bash
npm run check                      # format, lint, typecheck, confidential terms
npm test -w packages/router        # each package keeps its own tests
```

For Python, run `uvx ruff check python && uvx ruff format --check python` and `pytest python/tests`. For Swift, run `swiftlint` and `swift test`. CI runs the same checks, and only for the parts you touched.

## The few rules

- One change per pull request, with a title that says what you get from it.
- Tests run the real code. Don't mock our own modules.
- The router decides, the hosts only wire it up. If Swift and Kotlin need the same rule, it goes in `packages/router`, and `node native/router/build.mjs` rebuilds the bundle they embed.
- Engines live in `engines/` as submodules on our forks. Push your engine change to the fork first, then bump the pin.
- Never commit benchmark results a chip maker hasn't cleared, or any licence terms. CI blocks the ones we know about.

## Releases

Maintainers tag `router-v0.1.1` (or `server-v…`, `sdk-js-v…`, `react-native-v…`) for npm, `python-v0.1.1` for PyPI, and run the "Release SwiftPM" workflow for Swift. The tag has to match the version in the package.

By contributing, you agree your work ships under the [MIT licence](LICENSE).
