buildscript {
    configurations.classpath {
        resolutionStrategy.activateDependencyLocking()
    }
}

plugins {
    id("com.android.library") version "8.8.2" apply false
    id("com.android.application") version "8.8.2" apply false
    id("org.jetbrains.kotlin.android") version "2.1.0" apply false
}

// The plugin classpath and every configuration resolve to the versions in each project's gradle.lockfile.
// After changing a dependency or plugin: ./gradlew dependencies :ogaie:dependencies :example:dependencies --write-locks
allprojects {
    dependencyLocking {
        lockAllConfigurations()
    }
}
