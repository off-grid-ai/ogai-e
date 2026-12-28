#!/usr/bin/env bash
# Build the example's release APK (JavaScript bundled in, so it runs with no Metro): the one Test Lab and a phone run.
# Usage, from packages/react-native/example:  ./scripts/build-android.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
npm install --no-audit --no-fund
# The React Native template signs release builds with its public debug key; make one where the checkout has none.
if [ ! -f android/app/debug.keystore ]; then
  keytool -genkeypair -keystore android/app/debug.keystore -storepass android -alias androiddebugkey -keypass android \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
fi
# The JS bundle task only watches this folder, not the package's src/ one level up, so it would reuse a stale bundle
# after a package change. Drop its output so every build bundles the package as it is now.
rm -rf android/app/build/generated/assets/react android/app/build/generated/res/react android/app/build/generated/sourcemaps/react
(cd android && ./gradlew --no-daemon --max-workers=4 assembleRelease)
ls -la android/app/build/outputs/apk/release/
