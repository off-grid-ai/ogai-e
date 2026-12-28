// The OGAI-E router on Apple platforms: the same TypeScript every OGAI-E host routes by, run in JavaScriptCore.
// ogai-router.js is generated from packages/router (native/router/build.mjs); nothing here re-states a rule.
import Foundation
import JavaScriptCore

public struct PhoneFacts: Codable, Sendable, Equatable {
  public var os: String
  public var vendor: String
  public var hexagon: Bool
  public var opencl: Bool
  public var vulkan: Bool?

  public init(os: String, vendor: String, hexagon: Bool = false, opencl: Bool = false, vulkan: Bool? = nil) {
    self.os = os
    self.vendor = vendor
    self.hexagon = hexagon
    self.opencl = opencl
    self.vulkan = vulkan
  }

  /** Every iPhone: Apple silicon, Metal GPU, Neural Engine. */
  public static let iPhone = PhoneFacts(os: "ios", vendor: "apple")
}

/** OpenRouter-style preferences (docs/API.md). */
public struct ProviderPrefs: Codable, Sendable, Equatable {
  public var order: [String]?
  public var preferDevices: [String]?
  public var only: [String]?
  public var ignore: [String]?
  public var allowFallbacks: Bool?
  public var sort: String?

  enum CodingKeys: String, CodingKey {
    case order, only, ignore, sort
    case preferDevices = "prefer_devices"
    case allowFallbacks = "allow_fallbacks"
  }

  public init(order: [String]? = nil, preferDevices: [String]? = nil, only: [String]? = nil, ignore: [String]? = nil,
              allowFallbacks: Bool? = nil, sort: String? = nil) {
    self.order = order
    self.preferDevices = preferDevices
    self.only = only
    self.ignore = ignore
    self.allowFallbacks = allowFallbacks
    self.sort = sort
  }
}

public struct RouteRequest: Codable, Sendable, Equatable {
  public var type: String
  public var model: String
  public var engine: String?
  /** A chip ("metal", "cpu", "hexagon"...) or a kind of chip ("gpu", "npu"). */
  public var device: String?
  public var provider: ProviderPrefs?

  public init(type: String, model: String, engine: String? = nil, device: String? = nil, provider: ProviderPrefs? = nil) {
    self.type = type
    self.model = model
    self.engine = engine
    self.device = device
    self.provider = provider
  }
}

public struct RouteStep: Codable, Sendable, Equatable {
  public var runtime: String
  public var device: String
  public var format: String
  public var rank: Int?
  public var source: String?
}

public struct RejectedCandidate: Codable, Sendable, Equatable {
  public var runtime: String?
  public var device: String?
  public var code: String
  public var detail: String?
}

public struct ChipFamily: Codable, Sendable, Equatable {
  public var word: String
  public var device: String?
}

public struct RoutePlan: Codable, Sendable, Equatable {
  public var steps: [RouteStep]
  public var rejected: [RejectedCandidate]
  public var allowFallbacks: Bool
  public var deviceClass: String
  public var family: ChipFamily?
}

public struct Fallback: Codable, Sendable, Equatable {
  public var runtime: String
  public var device: String
  public var reason: String

  public init(runtime: String, device: String, reason: String) {
    self.runtime = runtime
    self.device = device
    self.reason = reason
  }
}

/** Where a reply ran. `fallback_from` names every move; it is empty when the first choice ran. */
public struct RanOn: Codable, Sendable, Equatable {
  public struct Planned: Codable, Sendable, Equatable {
    public var runtime: String
    public var device: String
  }
  public var runtime: String
  public var device: String
  /** llama.cpp's own name for the chip ("MTL0", "HTP0", "GPUOpenCL", "CPU"). */
  public var backendReported: String?
  public var planned: Planned
  public var fallbackFrom: [Fallback]

  enum CodingKeys: String, CodingKey {
    case runtime, device, planned
    case backendReported = "backend_reported"
    case fallbackFrom = "fallback_from"
  }
}

public enum RouterError: Error, CustomStringConvertible {
  case bundleMissing
  case script(String)

  public var description: String {
    switch self {
    case .bundleMissing: return "ogai-router.js is not in the OGAIERouter bundle"
    case .script(let message): return "router: \(message)"
    }
  }
}

/** Not thread-safe by itself: one JSContext. OGAIE calls it from its actor. */
public final class Router: @unchecked Sendable {
  private let context: JSContext
  private let router: JSValue
  public let version: String

  public init() throws {
    guard let url = Bundle.module.url(forResource: "ogai-router", withExtension: "js"),
          let source = try? String(contentsOf: url, encoding: .utf8) else { throw RouterError.bundleMissing }
    guard let context = JSContext() else { throw RouterError.script("JavaScriptCore did not start") }
    var thrown: String?
    context.exceptionHandler = { _, exception in thrown = exception?.toString() }
    context.evaluateScript(source + "\n;OGAIRouter;")
    if let thrown { throw RouterError.script(thrown) }
    guard let router = context.objectForKeyedSubscript("OGAIRouter"), router.isObject else {
      throw RouterError.script("OGAIRouter is not defined")
    }
    self.context = context
    self.router = router
    self.version = router.objectForKeyedSubscript("version")?.toString() ?? "?"
  }

  private func call<Input: Encodable, Output: Decodable>(_ name: String, _ input: Input) throws -> Output {
    let json = String(bytes: try JSONEncoder().encode(input), encoding: .utf8) ?? "{}"
    var thrown: String?
    context.exceptionHandler = { _, exception in thrown = exception?.toString() }
    let result = router.invokeMethod(name, withArguments: [json])
    if let thrown { throw RouterError.script(thrown) }
    guard let text = result?.toString() else { throw RouterError.script("\(name) returned nothing") }
    return try JSONDecoder().decode(Output.self, from: Data(text.utf8))
  }

  private struct PlanInput: Encodable {
    var facts: PhoneFacts
    var runtimes: [String]
    var request: RouteRequest
    var demoted: [Pair]?
  }

  public struct Pair: Codable, Sendable, Equatable, Hashable {
    public var runtime: String
    public var device: String
    public init(runtime: String, device: String) {
      self.runtime = runtime
      self.device = device
    }
  }

  /** The ordered steps for one request on this phone, with what was left out and why. */
  public func plan(_ request: RouteRequest, facts: PhoneFacts, runtimes: [String], demoted: [Pair] = []) throws -> RoutePlan {
    try call("plan", PlanInput(facts: facts, runtimes: runtimes, request: request, demoted: demoted.isEmpty ? nil : demoted))
  }

  /** The ran_on record for a reply, from the step that answered and llama.cpp's own name for its chip. */
  public func ranOn(_ request: RanOnRequest) throws -> RanOn {
    try call("ranOn", request)
  }
}

private struct RanStep: Encodable {
  var runtime: String
  var device: String
  var backend: String?
}

/** What ran for one reply, for Router.ranOn. */
public struct RanOnRequest: Encodable {
  var facts: PhoneFacts
  var runtimes: [String]
  var type: String
  var planned: Router.Pair
  private var ran: RanStep
  var tried: [Fallback]
  var family: ChipFamily?

  public init(type: String, facts: PhoneFacts, runtimes: [String], planned: RouteStep, ran: RouteStep, backend: String?,
              tried: [Fallback], family: ChipFamily?) {
    self.type = type
    self.facts = facts
    self.runtimes = runtimes
    self.planned = Router.Pair(runtime: planned.runtime, device: planned.device)
    self.ran = RanStep(runtime: ran.runtime, device: ran.device, backend: backend)
    self.tried = tried
    self.family = family
  }
}
