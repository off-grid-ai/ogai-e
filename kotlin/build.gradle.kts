plugins {
    id("com.android.library") version "8.13.2" apply false
    id("com.android.application") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.5.0" apply false
}

// What the SDK compiles against and ships with resolves to the versions in each project's gradle.lockfile.
// Plugins are pinned to exact versions above; the Android plugin's own tooling follows the plugin version.
// Dependabot keeps the lockfiles in step with its updates. After changing a dependency by hand:
// ./gradlew dependencies :ogaie:dependencies :example:dependencies --write-locks
allprojects {
    configurations.configureEach {
        if (name.endsWith("CompileClasspath") || name.endsWith("RuntimeClasspath")) {
            resolutionStrategy.activateDependencyLocking()
        }
    }
}
