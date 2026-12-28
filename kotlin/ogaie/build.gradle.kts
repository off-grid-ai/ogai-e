import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// OGAI-E for Android: local AI on the phone's fastest chip (Hexagon NPU, Adreno OpenCL, CPU) with one call.
plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    `maven-publish`
}

val fetchLlama by tasks.registering(Exec::class) {
    description = "Fetches llama.cpp's Android libraries from @ogai/llama.rn"
    commandLine("bash", "$rootDir/scripts/fetch-llama.sh")
    outputs.dir("src/main/jniLibs")
    outputs.dir("build/llama-headers")
}

android {
    namespace = "co.getoffgridai.ogaie"
    compileSdk = 36
    ndkVersion = "27.1.12297006"

    defaultConfig {
        minSdk = 26
        consumerProguardFiles("consumer-rules.pro")
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_static", "-DLLAMA_HEADERS=$projectDir/build/llama-headers")
                targets += "ogaie"
            }
        }
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging { jniLibs { useLegacyPackaging = true } }
    publishing { singleVariant("release") { withSourcesJar() } }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

tasks
    .matching { it.name.startsWith("configureCMake") || it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }
    .configureEach { dependsOn(fetchLlama) }
tasks.named("preBuild") { dependsOn(fetchLlama) }

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    testImplementation("junit:junit:4.13.2")
}

publishing {
    publications {
        register<MavenPublication>("release") {
            groupId = "co.getoffgridai"
            artifactId = "ogaie"
            version = project.property("OGAIE_VERSION") as String
            afterEvaluate { from(components["release"]) }
            pom {
                name.set("OGAI-E for Android")
                description.set("Local AI on the phone's fastest chip with one call. Every reply says where it ran.")
                url.set("https://github.com/off-grid-ai/ogai-e")
                licenses {
                    license {
                        name.set("MIT")
                        url.set("https://opensource.org/licenses/MIT")
                    }
                }
                scm { url.set("https://github.com/off-grid-ai/ogai-e") }
                developers {
                    developer {
                        name.set("Wednesday Solutions")
                        organization.set("Off Grid AI")
                    }
                }
            }
        }
    }
}
