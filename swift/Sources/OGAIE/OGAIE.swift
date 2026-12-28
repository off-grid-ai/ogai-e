// OGAI-E for iOS. One call runs a local model on the iPhone's fastest chip and tells you where it ran:
//
//   let reply = try await OGAIE.shared.chat(model: url, messages: [.user("Hi")])
//   reply.text          // the answer
//   reply.ranOn.device  // "metal"
//
// The router (same TypeScript as every OGAI-E host, in JavaScriptCore) orders the chips; llama.cpp runs the steps;
// a step that fails before any output falls back to the next one, and ran_on says so.
import Foundation
@_exported import OGAIERouter
#if os(iOS) && canImport(COGAIEEngine)
import COGAIEEngine
#endif

public struct Message: Codable, Sendable, Equatable {
  public var role: String
  public var content: String
  public init(role: String, content: String) {
    self.role = role
    self.content = content
  }
  public static func system(_ text: String) -> Message { Message(role: "system", content: text) }
  public static func user(_ text: String) -> Message { Message(role: "user", content: text) }
  public static func assistant(_ text: String) -> Message { Message(role: "assistant", content: text) }
}

public struct Usage: Codable, Sendable, Equatable {
  public var promptTokens: Int
  public var completionTokens: Int
  public var prefillMs: Double
  public var decodeMs: Double
  /** Answer speed, tokens per second. */
  public var tokensPerSecond: Double { decodeMs > 0 ? Double(completionTokens) * 1000 / decodeMs : 0 }
  /** Prompt reading speed, tokens per second. */
  public var prefillTokensPerSecond: Double { prefillMs > 0 ? Double(promptTokens) * 1000 / prefillMs : 0 }

  enum CodingKeys: String, CodingKey {
    case promptTokens = "prompt_tokens"
    case completionTokens = "completion_tokens"
    case prefillMs = "prefill_ms"
    case decodeMs = "decode_ms"
  }
}

public struct ChatReply: Sendable {
  public var text: String
  public var ranOn: RanOn
  public var usage: Usage
  /** What the router left out and why (a chip this phone lacks, a runtime this SDK does not carry). */
  public var rejected: [RejectedCandidate]
}

public struct EmbedReply: Sendable {
  public var embedding: [Float]
  public var ranOn: RanOn
}

public enum OGAIEError: Error, CustomStringConvertible {
  case unsupportedPlatform
  case engine(String)
  /** Nothing could run it. `tried` lists each step and why; `rejected` what the plan left out. */
  case noRoute(String, tried: [Fallback], rejected: [RejectedCandidate])

  public var description: String {
    switch self {
    case .unsupportedPlatform: return "OGAI-E runs on iOS devices"
    case .engine(let message): return message
    case .noRoute(let message, let tried, _):
      return tried.isEmpty ? message : "\(message): " + tried.map { "\($0.device): \($0.reason)" }.joined(separator: "; ")
    }
  }
}

public actor OGAIE {
  public static let shared = OGAIE()

  /** The runtimes this package carries. The router plans only these; the rest show up in `rejected`. */
  public static let runtimes = ["llama.cpp"]

  public let facts: PhoneFacts
  private var router: Router?
  private var demoted: Set<Router.Pair> = []
  #if os(iOS) && canImport(COGAIEEngine)
  private struct Loaded {
    var key: String
    var model: OpaquePointer
    var backend: String
  }
  private var loaded: Loaded?
  #endif

  public init(facts: PhoneFacts = .iPhone) {
    self.facts = facts
  }

  private func theRouter() throws -> Router {
    if let router { return router }
    let made = try Router()
    router = made
    return made
  }

  /** The plan alone: which chips, in what order, and what was left out. */
  public func plan(_ request: RouteRequest) throws -> RoutePlan {
    try theRouter().plan(request, facts: facts, runtimes: Self.runtimes, demoted: Array(demoted))
  }

  /** The chips llama.cpp sees on this phone, as it names them. */
  public func devices() throws -> String {
    #if os(iOS) && canImport(COGAIEEngine)
    try bind()
    guard let raw = ogaie_devices_json() else { return "[]" }
    defer { ogaie_string_free(raw) }
    return String(cString: raw)
    #else
    throw OGAIEError.unsupportedPlatform
    #endif
  }

  /// One chat turn on the fastest chip that can take it.
  /// - Parameters:
  ///   - model: a GGUF file on the phone.
  ///   - device: pin a chip ("metal", "cpu") or a kind ("gpu", "npu"). Pinning turns fallbacks off unless the
  ///     provider says otherwise.
  ///   - onToken: each piece of the answer as it is written.
  public func chat(model: URL, messages: [Message], maxTokens: Int = 256, temperature: Float = 0.7,
                   engine: String? = nil, device: String? = nil, provider: ProviderPrefs? = nil,
                   onToken: (@Sendable (String) -> Void)? = nil) throws -> ChatReply {
    #if os(iOS) && canImport(COGAIEEngine)
    let request = RouteRequest(type: "chat", model: model.lastPathComponent, engine: engine, device: device, provider: provider)
    let plan = try self.plan(request)
    var tried: [Fallback] = []
    for step in plan.steps {
      do {
        let (handle, backend) = try load(model, on: step.device, embeddings: false)
        let (text, usage) = try run(handle, messages: messages, maxTokens: maxTokens, temperature: temperature, onToken: onToken)
        let ranOn = try theRouter().ranOn(RanOnRequest(type: "chat", facts: facts, runtimes: Self.runtimes, planned: plan.steps[0],
                                                       ran: step, backend: backend, tried: tried, family: plan.family))
        return ChatReply(text: text, ranOn: ranOn, usage: usage, rejected: plan.rejected)
      } catch StepFailure.beforeOutput(let reason) {
        tried.append(Fallback(runtime: step.runtime, device: step.device, reason: reason))
        demoted.insert(Router.Pair(runtime: step.runtime, device: step.device))
        if !plan.allowFallbacks { break }
      }
    }
    throw OGAIEError.noRoute(plan.steps.isEmpty ? "no runtime can run this request here" : "every chip failed",
                             tried: tried, rejected: plan.rejected)
    #else
    throw OGAIEError.unsupportedPlatform
    #endif
  }

  /** Streams the answer as it is written; the last element carries ran_on and usage. */
  public nonisolated func stream(model: URL, messages: [Message], maxTokens: Int = 256, temperature: Float = 0.7,
                                 device: String? = nil) -> AsyncThrowingStream<StreamEvent, Error> {
    AsyncThrowingStream { continuation in
      Task {
        do {
          let reply = try await self.chat(model: model, messages: messages, maxTokens: maxTokens,
                                          temperature: temperature, device: device) { continuation.yield(.token($0)) }
          continuation.yield(.done(reply))
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
    }
  }

  public enum StreamEvent: Sendable {
    case token(String)
    case done(ChatReply)
  }

  /** An embedding vector for text, on the fastest chip that can take it. */
  public func embed(model: URL, text: String, device: String? = nil) throws -> EmbedReply {
    #if os(iOS) && canImport(COGAIEEngine)
    let plan = try self.plan(RouteRequest(type: "embed", model: model.lastPathComponent, device: device))
    var tried: [Fallback] = []
    for step in plan.steps {
      do {
        let (handle, backend) = try load(model, on: step.device, embeddings: true)
        var out = [Float](repeating: 0, count: 8192)
        var err = [CChar](repeating: 0, count: 512)
        let dim = ogaie_embed(handle, text, &out, Int32(out.count), &err, Int32(err.count))
        guard dim > 0 else { throw StepFailure.beforeOutput(String(cString: err)) }
        let ranOn = try theRouter().ranOn(RanOnRequest(type: "embed", facts: facts, runtimes: Self.runtimes, planned: plan.steps[0],
                                                       ran: step, backend: backend, tried: tried, family: plan.family))
        return EmbedReply(embedding: Array(out.prefix(Int(dim))), ranOn: ranOn)
      } catch StepFailure.beforeOutput(let reason) {
        tried.append(Fallback(runtime: step.runtime, device: step.device, reason: reason))
        if !plan.allowFallbacks { break }
      }
    }
    throw OGAIEError.noRoute("every chip failed", tried: tried, rejected: plan.rejected)
    #else
    throw OGAIEError.unsupportedPlatform
    #endif
  }

  /** Frees the loaded model. */
  public func unload() {
    #if os(iOS) && canImport(COGAIEEngine)
    if let loaded { ogaie_free(loaded.model) }
    loaded = nil
    #endif
  }

  // MARK: - Engine

  private enum StepFailure: Error {
    case beforeOutput(String)
  }

  #if os(iOS) && canImport(COGAIEEngine)
  private var bound = false

  private func bind() throws {
    if bound { return }
    var err = [CChar](repeating: 0, count: 512)
    guard ogaie_init(nil, &err, Int32(err.count)) == 0 else { throw OGAIEError.engine(String(cString: err)) }
    bound = true
  }

  private func load(_ url: URL, on device: String, embeddings: Bool) throws -> (OpaquePointer, String) {
    try bind()
    let key = "\(url.path)|\(device)|\(embeddings)"
    if let loaded, loaded.key == key { return (loaded.model, loaded.backend) }
    unload()
    var backend = [CChar](repeating: 0, count: 64)
    var err = [CChar](repeating: 0, count: 512)
    guard let handle = ogaie_load(url.path, device, 4096, embeddings, &backend, Int32(backend.count), &err, Int32(err.count)) else {
      throw StepFailure.beforeOutput(String(cString: err))
    }
    let name = String(cString: backend)
    loaded = Loaded(key: key, model: handle, backend: name)
    return (handle, name)
  }

  private final class Sink {
    var bytes: [UInt8] = []
    var text = ""
    let onToken: (@Sendable (String) -> Void)?
    init(onToken: (@Sendable (String) -> Void)?) { self.onToken = onToken }

    /** llama.cpp hands out bytes, and one character can span two pieces: emit only whole characters. */
    func push(_ piece: UnsafePointer<CChar>) {
      let raw = UnsafeRawPointer(piece).assumingMemoryBound(to: UInt8.self)
      bytes.append(contentsOf: UnsafeBufferPointer(start: raw, count: strlen(piece)))
      var cut = bytes.count
      while cut > 0, String(bytes: bytes[0..<cut], encoding: .utf8) == nil { cut -= 1 }
      guard cut > 0, let chunk = String(bytes: bytes[0..<cut], encoding: .utf8) else { return }
      bytes.removeFirst(cut)
      text += chunk
      onToken?(chunk)
    }
  }

  private func run(_ handle: OpaquePointer, messages: [Message], maxTokens: Int, temperature: Float,
                   onToken: (@Sendable (String) -> Void)?) throws -> (String, Usage) {
    let sink = Sink(onToken: onToken)
    let roles = messages.map { strdup($0.role) }
    let contents = messages.map { strdup($0.content) }
    defer { (roles + contents).forEach { free($0) } }
    var stats = ogaie_stats()
    var started = false
    var err = [CChar](repeating: 0, count: 512)
    let rc = roles.map { UnsafePointer($0) }.withUnsafeBufferPointer { r in
      contents.map { UnsafePointer($0) }.withUnsafeBufferPointer { c in
        ogaie_chat(handle, r.baseAddress, c.baseAddress, Int32(messages.count), Int32(maxTokens), temperature,
                   { piece, user in
                     guard let piece, let user else { return true }
                     Unmanaged<Sink>.fromOpaque(user).takeUnretainedValue().push(piece)
                     return true
                   },
                   Unmanaged.passUnretained(sink).toOpaque(), &stats, &started, &err, Int32(err.count))
      }
    }
    if rc != 0 {
      let reason = String(cString: err)
      // Part of an answer already reached the caller: a second chip answering now would be a silent mix-up.
      if started { throw OGAIEError.engine(reason) }
      throw StepFailure.beforeOutput(reason)
    }
    let usage = Usage(promptTokens: Int(stats.prompt_tokens), completionTokens: Int(stats.completion_tokens),
                      prefillMs: stats.prefill_ms, decodeMs: stats.decode_ms)
    return (sink.text, usage)
  }
  #endif
}
