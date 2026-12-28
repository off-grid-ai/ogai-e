#!/usr/bin/env bash
# Installs the release AAR into ~/.m2 as com.github.off-grid-ai:ogai-e:$VERSION, which JitPack then serves.
# JitPack sets VERSION to the git tag. Locally: VERSION=kotlin-0.1.0 AAR=path/to/ogaie-release.aar bash kotlin/scripts/jitpack-install.sh
set -euo pipefail
: "${VERSION:?VERSION is the release tag, e.g. kotlin-0.1.0}"
repo="${GITHUB_REPO:-off-grid-ai/ogai-e}"
work="$(mktemp -d)"
aar="${AAR:-}"
if [[ -z "$aar" ]]; then
  aar="$work/ogaie.aar"
  curl -fsSL -o "$aar" "https://github.com/$repo/releases/download/$VERSION/ogaie-release.aar"
fi
coroutines="$(grep -o 'kotlinx-coroutines-android:[0-9.]*' "$(dirname "$0")/../ogaie/build.gradle.kts" | cut -d: -f2)"
cat > "$work/pom.xml" <<POM
<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.github.off-grid-ai</groupId>
  <artifactId>ogai-e</artifactId>
  <version>$VERSION</version>
  <packaging>aar</packaging>
  <name>OGAI-E for Android</name>
  <description>Local AI on the phone's fastest chip with one call. Every reply says where it ran.</description>
  <url>https://github.com/$repo</url>
  <licenses><license><name>MIT</name><url>https://opensource.org/licenses/MIT</url></license></licenses>
  <dependencies>
    <dependency>
      <groupId>org.jetbrains.kotlinx</groupId>
      <artifactId>kotlinx-coroutines-android</artifactId>
      <version>$coroutines</version>
      <scope>runtime</scope>
    </dependency>
  </dependencies>
</project>
POM
dest="$HOME/.m2/repository/com/github/off-grid-ai/ogai-e/$VERSION"
mkdir -p "$dest"
cp "$aar" "$dest/ogai-e-$VERSION.aar"
cp "$work/pom.xml" "$dest/ogai-e-$VERSION.pom"
echo "installed com.github.off-grid-ai:ogai-e:$VERSION into $dest"
