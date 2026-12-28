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
  curl --proto '=https' --tlsv1.2 -fsSL -o "$aar" "https://github.com/$repo/releases/download/$VERSION/ogaie-release.aar"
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
# mvn install:install-file is what JitPack looks for: it records the artifact so JitPack can find and serve it.
mvn -q install:install-file -Dfile="$aar" -DpomFile="$work/pom.xml" \
  -DgroupId=com.github.off-grid-ai -DartifactId=ogai-e -Dversion="$VERSION" -Dpackaging=aar
# JitPack only collects from ~/.m2 what a pom.xml in the build folder names (this repo has no Maven build of its own).
cp "$work/pom.xml" pom.xml
echo "installed com.github.off-grid-ai:ogai-e:$VERSION"
