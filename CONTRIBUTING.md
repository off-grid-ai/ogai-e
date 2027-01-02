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

Every package has the same version, and `CHANGELOG.md` says what each one brings.

- Each merge to main that changes a package puts a preview out: `npm install ogai-e@next`, or `pip install --pre ogai`.
- It also brings the pull request "Release OGAI-E x.y.z" up to date. Merging that one puts every package out, then installs each from its registry and runs what the README promises.
- For a bigger step than a patch, run `node scripts/version.mjs set 0.7.0` in your pull request and add `## 0.7.0` to `CHANGELOG.md`. Merging it is the release.

By contributing, you agree your work ships under the [MIT licence](LICENSE).
