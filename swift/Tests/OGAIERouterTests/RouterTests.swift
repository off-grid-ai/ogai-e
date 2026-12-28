import XCTest
@testable import OGAIERouter

final class RouterTests: XCTestCase {

  func testIPhoneChatGoesToMetalThenCPU() throws {
    let router = try Router()
    let plan = try router.plan(RouteRequest(type: "chat", model: "qwen3"), facts: .iPhone, runtimes: ["llama.cpp"])
    XCTAssertEqual(plan.deviceClass, "iphone")
    XCTAssertEqual(plan.steps.map(\.device), ["metal", "cpu"])
    XCTAssertTrue(plan.allowFallbacks)
  }

  func testPinnedChipTurnsFallbacksOff() throws {
    let router = try Router()
    let plan = try router.plan(RouteRequest(type: "chat", model: "qwen3", device: "cpu"), facts: .iPhone, runtimes: ["llama.cpp"])
    XCTAssertEqual(plan.steps.map(\.device), ["cpu"])
    XCTAssertFalse(plan.allowFallbacks)
  }

  func testSnapdragonListsEveryLlamaChip() throws {
    let router = try Router()
    let s25 = PhoneFacts(os: "android", vendor: "qualcomm", hexagon: true, opencl: true)
    let plan = try router.plan(RouteRequest(type: "chat", model: "qwen3"), facts: s25, runtimes: ["llama.cpp"])
    XCTAssertEqual(plan.deviceClass, "snapdragon-phone")
    XCTAssertEqual(Set(plan.steps.map(\.device)), ["opencl", "hexagon", "cpu"])
  }

  func testRanOnNamesTheMove() throws {
    let router = try Router()
    let metal = RouteStep(runtime: "llama.cpp", device: "metal", format: "gguf")
    let cpu = RouteStep(runtime: "llama.cpp", device: "cpu", format: "gguf")
    let tried = [Fallback(runtime: "llama.cpp", device: "metal", reason: "no memory")]
    let ran = try router.ranOn(RanOnRequest(type: "chat", facts: .iPhone, runtimes: ["llama.cpp"], planned: metal, ran: cpu,
                                            backend: "CPU", tried: tried, family: nil))
    XCTAssertEqual(ran.device, "cpu")
    XCTAssertEqual(ran.planned.device, "metal")
    XCTAssertEqual(ran.fallbackFrom.map(\.reason), ["no memory"])
  }

  func testMetalBackendNameReadsAsMetal() throws {
    let router = try Router()
    let metal = RouteStep(runtime: "llama.cpp", device: "metal", format: "gguf")
    let ran = try router.ranOn(RanOnRequest(type: "chat", facts: .iPhone, runtimes: ["llama.cpp"], planned: metal, ran: metal,
                                            backend: "MTL0", tried: [], family: nil))
    XCTAssertEqual(ran.device, "metal")
    XCTAssertEqual(ran.fallbackFrom, [])
  }
}
