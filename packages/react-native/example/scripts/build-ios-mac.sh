#!/bin/zsh
# Builds the example for the iPhone on the Mac, signing with the build keychain. Run it yourself on the Mac.
set -euo pipefail
export PATH=/opt/homebrew/bin:$PATH LANG=en_US.UTF-8
cd "$(dirname "$0")/../ios"
source ~/.offgrid-build.env
security unlock-keychain -p "$BUILD_KEYCHAIN_PASSWORD" "$BUILD_KEYCHAIN"
security set-keychain-settings "$BUILD_KEYCHAIN"
BEFORE=($(security list-keychains -d user | tr -d '" '))
trap 'security list-keychains -d user -s "${BEFORE[@]}"' EXIT
security list-keychains -d user -s "$BUILD_KEYCHAIN"
xcodebuild -workspace OgaiExample.xcworkspace -scheme OgaiExample -configuration Release \
  -destination id=00008150-000225103CD8C01C -derivedDataPath build -allowProvisioningUpdates \
  DEVELOPMENT_TEAM=84V6KCAC49 CODE_SIGN_STYLE=Automatic PRODUCT_BUNDLE_IDENTIFIER=ai.offgrid.ogai.example \
  OTHER_CODE_SIGN_FLAGS="--keychain $BUILD_KEYCHAIN" build 2>&1 | grep -E "error:|BUILD (SUCCEEDED|FAILED)"
