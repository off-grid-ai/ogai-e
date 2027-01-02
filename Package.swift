// swift-tools-version:5.9
// OGAI-E for iOS: local AI on the iPhone's fastest chip with one call, and every reply says where it ran.
// The router is the same TypeScript the other OGAI-E hosts use (swift/Sources/OGAIERouter/Resources/ogai-router.js,
// run in JavaScriptCore); the engine is llama.cpp's xcframework from @ogai/llama.rn.
import Foundation
import PackageDescription

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().path
let localLlama = "swift/Binaries/rnllama.xcframework"
let llama: Target = FileManager.default.fileExists(atPath: "\(root)/\(localLlama)")
  ? .binaryTarget(name: "rnllama", path: localLlama)
  : .binaryTarget(
      name: "rnllama",
      url: "https://github.com/off-grid-ai/ogai-e/releases/download/swift-0.6.1/rnllama.xcframework.zip",
      checksum: "d98af4dae3db5344f9dfdfcbbd1c7ac892839ee199a635ac4ce69b4977eefde2")

let package = Package(
  name: "OGAIE",
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [
    .library(name: "OGAIE", targets: ["OGAIE"]),
    .library(name: "OGAIERouter", targets: ["OGAIERouter"]),
  ],
  targets: [
    llama,
    .target(
      name: "OGAIERouter",
      path: "swift/Sources/OGAIERouter",
      resources: [.copy("Resources/ogai-router.js")]),
    .target(
      name: "COGAIEEngine",
      dependencies: [.target(name: "rnllama", condition: .when(platforms: [.iOS]))],
      path: "native/engine",
      sources: ["ogaie_engine.c", "apple_shim.cpp"],
      publicHeadersPath: "include"),
    .target(
      name: "OGAIE",
      dependencies: ["OGAIERouter", .target(name: "COGAIEEngine", condition: .when(platforms: [.iOS]))],
      path: "swift/Sources/OGAIE"),
    .testTarget(name: "OGAIERouterTests", dependencies: ["OGAIERouter"], path: "swift/Tests/OGAIERouterTests"),
  ])
