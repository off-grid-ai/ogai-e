# @ogai/react-native example

Open it and it runs everything on its own: chat on every chip the phone has, a picture question and embeddings. Each card
shows where it ran and how fast. It runs the package straight from `../src`, so a change shows on the next reload.

```bash
npm install
npx react-native run-android      # a phone on USB
cd ios && pod install && cd .. && npx react-native run-ios --device
```

For a release APK with the JavaScript bundled in (what Firebase Test Lab runs as a game loop):

```bash
./scripts/build-android.sh
```
