#if canImport(MLXLLM)
import CoreImage
import Foundation
import MLX
import MLXLLM
import MLXLMCommon
import MLXVLM
import Tokenizers

/// One MLX model (a folder of weights, settings and tokenizer), run by Apple's mlx-swift-lm.
actor MLXChat: PhoneChat {
  typealias Failure = LiteRTChat.Failure

  /// Kept free for iOS and the rest of the app.
  private static let headroomMB = 768
  /// What the engine holds beside its weights and context.
  private static let engineMB = 400
  private static let minTokens = 1024
  /// An upper bound on the memory one token of context takes.
  private static let mbPerToken = 0.15
  /// The system prompt starts with this when thinking is on (src/litert.ts).
  private static let thinkMark = "<|think|>\n"

  nonisolated let toolCalls: LiteRTToolCalls
  let backend = "gpu"

  /// A conversation and what it was built from: a stopped reply starts a new one with the turns so far.
  private struct Chat {
    var session: ChatSession?
    let make: (ModelContainer, [MLXLMCommon.Chat.Message]) -> ChatSession
    var turns: [MLXLMCommon.Chat.Message]
  }

  private let emit: @Sendable (LiteRTChat.Event, String) -> Void
  private var model: ModelContainer?
  private var reasoning: ReasoningConfig?
  private var chat: Chat?
  /// The person's chat, set aside while a side call (the next-message suggestion) uses its own conversation.
  private var parked: Chat?
  private var reply: Task<Void, Error>?
  private var reading: Task<Void, Error>?
  /// The weights being read. The library can't be interrupted, so the next model waits for them.
  private var opening: Task<ModelContainer, Error>?
  private var stopped = false
  private var seesImages = false
  private var maxTokens = 0
  /// Goes up with every unload, so a load still under way can tell it has been let go.
  private var generation = 0

  init(emit: @escaping @Sendable (LiteRTChat.Event, String) -> Void) {
    self.emit = emit
    toolCalls = LiteRTToolCalls { emit(.toolCall, $0) }
  }

  // MARK: - Load

  func load(path: String, gpu _: Bool, vision: Bool, audio _: Bool, maxTokens asked: Int) async throws -> LiteRTChat.Loaded {
    await unload()
    let folder = URL(fileURLWithPath: path).deletingLastPathComponent()
    let left = os_proc_available_memory() / 1_048_576 - Self.weightsMB(folder) - Self.engineMB - Self.headroomMB
    let fits = min(asked, Int(Double(left) / Self.mbPerToken))
    guard fits >= min(asked, Self.minTokens) else {
      throw Failure(code: "MLX_LOW_MEMORY", message: "Not enough free memory to run this model right now. Close other apps or choose a smaller model.")
    }
    Memory.cacheLimit = 32 * 1024 * 1024
    let mine = generation
    let (loaded, sees) = try await open(folder, vision: vision, for: mine)
    let thinking = await loaded.configuration.reasoningConfig
    guard generation == mine else { throw Self.unloaded }
    model = loaded
    reasoning = thinking
    (seesImages, maxTokens) = (sees, fits)
    return LiteRTChat.Loaded(backend: backend, maxTokens: fits, vision: sees, audio: false)
  }

  /// A model with pictures is opened by the vision package, and as text only when that package does not know it.
  private func open(_ folder: URL, vision: Bool, for mine: Int) async throws -> (ModelContainer, Bool) {
    let factories: [(any ModelFactory, Bool)] = vision
      ? [(VLMModelFactory.shared, true), (LLMModelFactory.shared, false)]
      : [(LLMModelFactory.shared, false), (VLMModelFactory.shared, false)]
    var lastError: Error?
    let screen = ScreenLeaves.shared
    for (factory, sees) in factories {
      while true {
        await screen.waitForReturn()
        guard generation == mine else { throw Self.unloaded }
        let leaves = screen.count
        let task = Task { try await factory.loadContainer(from: folder, using: FolderTokenizer()) }
        opening = task
        screen.onLeave { Self.wait { _ = await task.result } }
        let outcome = await task.result
        screen.onLeave(nil)
        opening = nil
        guard generation == mine else { throw Self.unloaded }
        switch outcome {
        case .success(let loaded): return (loaded, sees)
        case .failure(let error): lastError = error
        }
        // iOS refuses GPU work off screen: that says nothing about the model, so it is opened again.
        if screen.count == leaves { break }
      }
    }
    throw lastError ?? Failure(code: "MLX_LOAD_ERROR", message: "The model did not load.")
  }

  private static let unloaded = Failure(code: "MLX_UNLOADED", message: "The model was unloaded while it was loading.")

  static func supported(_ types: [String]) async -> [String] {
    var known: [String] = []
    for type in types {
      let text = await LLMTypeRegistry.shared.contains(type)
      let pictures = await VLMTypeRegistry.shared.contains(type)
      if text || pictures { known.append(type) }
    }
    return known
  }

  private static func weightsMB(_ folder: URL) -> Int {
    let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey])) ?? []
    return files.filter { $0.pathExtension == "safetensors" }
      .reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) } / 1_048_576
  }

  /// Holds the calling thread until `work` is over, for as long as iOS lets an app that is leaving wait.
  private static func wait(for work: @escaping @Sendable () async -> Void) {
    let done = DispatchSemaphore(value: 0)
    Task.detached { await work(); done.signal() }
    _ = done.wait(timeout: .now() + LiteRTChat.leaveLimit)
  }

  func unload() async {
    generation += 1
    await closeConversation()
    _ = await opening?.result
    parked = nil
    model = nil
    reasoning = nil
    seesImages = false
    Memory.clearCache()
  }

  // MARK: - Conversation

  func reset(system: String, sampler: PhoneSampler, toolsJson: String, historyJson: String) async throws -> String? {
    guard let model else { throw Failure(code: "MLX_NOT_LOADED", message: "No model loaded") }
    await closeConversation()
    let thinks = system.hasPrefix(Self.thinkMark)
    let instructions = thinks ? String(system.dropFirst(Self.thinkMark.count)) : system
    // Throws for a model that always reasons, when asked not to: it then reasons, as its template says.
    let context = (try? reasoning?.promptStrategy.additionalContext(forThinkingEnabled: thinks)) ?? nil
    let tools = Self.tools(toolsJson)
    let parameters = GenerateParameters(
      maxTokens: maxTokens, maxKVSize: maxTokens, temperature: Float(sampler.temperature), topP: Float(sampler.topP), topK: sampler.topK,
      repetitionPenalty: sampler.repeats ? Float(sampler.repeatPenalty) : nil, repetitionContextSize: PhoneSampler.repeatWindow)
    let calls = toolCalls
    let make = { (model: ModelContainer, turns: [MLXLMCommon.Chat.Message]) in
      ChatSession(
        model, instructions: instructions.isEmpty ? nil : instructions, history: turns,
        generateParameters: parameters, additionalContext: context,
        tools: tools.isEmpty ? nil : tools,
        toolDispatch: tools.isEmpty ? nil : { call in
          let arguments = (try? JSONEncoder().encode(call.function.arguments)) ?? Data("{}".utf8)
          return await calls.run(call.function.name, argumentsJson: String(decoding: arguments, as: UTF8.self))
        })
    }
    chat = Chat(session: nil, make: make, turns: Self.history(historyJson))
    guard !tools.isEmpty else { return nil }
    return await model.perform { context -> String? in
      let asked: [[String: any Sendable]] = [["role": "user", "content": "Hi"]]
      guard let tokens = try? context.tokenizer.applyChatTemplate(messages: asked, tools: tools, additionalContext: nil) else { return nil }
      return context.tokenizer.decode(tokenIds: tokens, skipSpecialTokens: false)
    }
  }

  func useSideConversation(_ on: Bool) async -> Bool {
    if on {
      if parked == nil {
        _ = await reply?.result
        parked = chat
        chat = nil
      }
    } else {
      await closeConversation()
      chat = parked
      parked = nil
    }
    return parked != nil || chat != nil
  }

  private func closeConversation() async {
    await stopAndWait()
    chat = nil
  }

  /// The app's tools are already in the shape a chat template reads, `{type, function: {name, description, parameters}}`.
  private static func tools(_ json: String) -> [ToolSpec] {
    let list = (try? JSONDecoder().decode([JSONValue].self, from: Data(json.utf8))) ?? []
    return list.compactMap { $0.anyValue as? ToolSpec }
  }

  /// Earlier turns of the chat: `[{"role": "user" | "assistant", "content": "…"}]`. Tool turns are left out.
  private static func history(_ json: String) -> [MLXLMCommon.Chat.Message] {
    let turns = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [[String: Any]] ?? []
    return turns.compactMap { turn in
      guard let text = (turn["content"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
      switch turn["role"] as? String {
      case "user": return .user(text)
      case "assistant": return .assistant(text)
      default: return nil
      }
    }
  }

  // MARK: - Reply

  func send(text: String, images: [String], audio _: [String]) async throws {
    _ = await reply?.result
    guard chat != nil else { throw Failure(code: "MLX_NO_CONV", message: "No conversation. Call resetConversation first.") }
    let pictures = try seesImages ? images.map(Self.picture) : []
    stopped = false
    let task = Task { try await self.write(text, pictures) }
    reply = task
    try await task.value
  }

  /// Upright and no larger than the model needs, as for LiteRT.
  private static func picture(_ uri: String) throws -> UserInput.Image {
    guard let image = CIImage(data: try LiteRTChat.png(LiteRTChat.file(uri))) else { throw CocoaError(.fileReadCorruptFile) }
    return .ciImage(image)
  }

  private struct Said {
    var text = ""
    var thought = false
    /// It was cut off and goes on: the engine's counts are then of its last part only.
    var goesOn = false
    var firstWord: Double?
    var info: GenerateCompletionInfo?
  }
  private var said = Said()

  /// iOS refuses GPU work off screen. A reply the person leaves the app during waits for them and goes on from its last
  /// word; one that had shown nothing yet is asked again.
  private func write(_ text: String, _ pictures: [UserInput.Image]) async throws {
    said = Said()
    defer {
      reply = nil
      // The session keeps finished turns itself. These are for the next one, after a stop.
      chat?.turns.append(.user(text, images: pictures))
      if !said.text.isEmpty { chat?.turns.append(.assistant(said.text)) }
    }
    let screen = ScreenLeaves.shared
    let callsBefore = toolCalls.count
    while true {
      await screen.waitForReturn()
      guard !stopped, let live = chat, let model else { return emit(.complete, "") }
      let begun = !said.text.isEmpty
      let session = begun
        ? live.make(await Self.begun(model, with: said.text), live.turns)
        : live.session ?? live.make(model, live.turns)
      chat?.session = session
      let leaves = screen.count
      toolCalls.begin()
      let run = Task { try await self.read(session.streamDetails(to: text, images: pictures)) }
      reading = run
      screen.onLeave { [toolCalls] in
        toolCalls.cancelAll()
        run.cancel()
        Self.wait { await session.synchronize() }
      }
      // Left before there was anything to end: end it here.
      if await screen.isAway() || screen.count != leaves {
        toolCalls.cancelAll()
        run.cancel()
      }
      let outcome = await run.result
      screen.onLeave(nil)
      reading = nil
      let away = await screen.isAway()
      let left = away || screen.count != leaves
      if stopped || left || begun {
        // The words so far stay in the chat; the session does not keep a reply that was cut off, or its first part.
        await session.synchronize()
        chat?.session = nil
      }
      if stopped { return emit(.complete, "") }
      if left {
        // What a tool answered is not in the words the rest is written from.
        if toolCalls.count == callsBefore {
          if said.thought, said.text.isEmpty { emit(.thinking, "\n\n") }  // it thinks again
          said.goesOn = said.goesOn || said.thought || !said.text.isEmpty
          said.thought = false
          continue
        }
        return emit(.complete, #"{"endedEarly":true}"#)
      }
      if case .failure(let error) = outcome {
        chat?.session = nil
        if begun { return emit(.complete, #"{"endedEarly":true}"#) }
        emit(.error, error.localizedDescription)
        throw Failure(code: "MLX_GEN_ERROR", message: "Generation failed: \(error.localizedDescription)")
      }
      return emit(.complete, speed())
    }
  }

  /// The same model, whose next reply has already begun with these words.
  private static func begun(_ model: ModelContainer, with said: String) async -> ModelContainer {
    await model.perform { context in
      ModelContainer(context: ModelContext(
        configuration: context.configuration, model: context.model,
        processor: BegunReply(
          said: said, asks: context.processor, tokenizer: context.tokenizer, thinking: context.configuration.reasoningConfig),
        tokenizer: context.tokenizer))
    }
  }

  private func read(_ stream: AsyncThrowingStream<Generation, Error>) async throws {
    let start = ContinuousClock.now
    for try await piece in stream {
      switch piece {
      case .chunk(let words) where !words.isEmpty:
        markFirstWord(since: start)
        said.text += words
        emit(.token, words)
      case .reasoning(let words) where !words.isEmpty:
        markFirstWord(since: start)
        said.thought = true
        emit(.thinking, words)
      case .info(let info): said.info = info
      default: break
      }
    }
  }

  private func markFirstWord(since start: ContinuousClock.Instant) {
    guard said.firstWord == nil else { return }
    let (seconds, atto) = start.duration(to: .now).components
    said.firstWord = Double(seconds) + Double(atto) / 1e18
  }

  func stopAndWait() async {
    guard let reply else { return }
    stopped = true
    toolCalls.cancelAll()
    reading?.cancel()
    _ = await reply.result
  }

  private func speed() -> String {
    guard let info = said.info else { return "" }
    var cut = false
    if case .length = info.stopReason { cut = true }
    var facts: [String: Any] = [
      "finishReason": cut ? "max_tokens" : "stop",
      "ttft": said.firstWord ?? info.promptTime,
      "decodeTokensPerSecond": info.tokensPerSecond,
      "prefillTokensPerSecond": info.promptTokensPerSecond,
      "prefillTokenCount": info.promptTokenCount,
      "decodeTokenCount": info.generationTokenCount,
      "maxNumTokens": maxTokens,
      "contextTokens": info.totalPromptTokenCount + info.generationTokenCount,
    ]
    // The app heard the whole reply and counts it itself.
    if said.goesOn { facts["decodeTokenCount"] = nil }
    return LiteRTChat.json(facts)
  }
}

/// Gives the model its chat with the start of its own reply already written, so it writes on from the last word. Only
/// once: after a tool call the session asks again, with those words as a turn of the chat.
private final class BegunReply: UserInputProcessor, @unchecked Sendable {
  private let said: String
  private let asks: any UserInputProcessor
  private let tokenizer: any MLXLMCommon.Tokenizer
  private let thinking: ReasoningConfig?
  private let lock = NSLock()
  private var written = false

  init(said: String, asks: any UserInputProcessor, tokenizer: any MLXLMCommon.Tokenizer, thinking: ReasoningConfig?) {
    (self.said, self.asks, self.tokenizer, self.thinking) = (said, asks, tokenizer, thinking)
  }

  func prepare(input: UserInput) async throws -> LMInput {
    let asked = try await asks.prepare(input: input)
    let first = lock.withLock { () -> Bool in
      defer { written = true }
      return !written
    }
    guard first else { return asked }
    let tokens = asked.text.tokens
    let words = MLXArray(tokenizer.encode(text: thoughtOver(tokens) + said, addSpecialTokens: false)).asType(tokens.dtype)
    func longer(_ old: MLXArray, by new: MLXArray) -> MLXArray {
      concatenated([old, old.ndim == 2 ? new.expandedDimensions(axis: 0) : new], axis: -1)
    }
    return LMInput(
      text: LMInput.Text(
        tokens: longer(tokens, by: words), mask: asked.text.mask.map { longer($0, by: MLXArray.ones(like: words).asType($0.dtype)) }),
      image: asked.image, video: asked.video, audio: asked.audio,
      multimodalTokenTypes: asked.multimodalTokenTypes.map { longer($0, by: MLXArray.zeros(like: words).asType($0.dtype)) })
  }

  /// Some formats start every reply with its thinking. The words to go on from are the answer, so it is over.
  private func thoughtOver(_ tokens: MLXArray) -> String {
    guard let thinking else { return "" }
    let all = tokens.flattened()
    let end = tokenizer.decode(tokenIds: all[max(0, all.size - 16)...].asArray(Int.self), skipSpecialTokens: false)
    let open = end.trimmingCharacters(in: .whitespacesAndNewlines).hasSuffix(thinking.startDelimiter)
    return open ? "\n\(thinking.endDelimiter)\n\n" : ""
  }
}

/// The folder's own tokenizer, read by Hugging Face's swift-transformers.
private struct FolderTokenizer: MLXLMCommon.TokenizerLoader {
  func load(from directory: URL) async throws -> any MLXLMCommon.Tokenizer {
    Bridge(upstream: try await AutoTokenizer.from(modelFolder: directory))
  }

  private struct Bridge: MLXLMCommon.Tokenizer {
    let upstream: any Tokenizers.Tokenizer

    func encode(text: String, addSpecialTokens: Bool) -> [Int] { upstream.encode(text: text, addSpecialTokens: addSpecialTokens) }
    func decode(tokenIds: [Int], skipSpecialTokens: Bool) -> String { upstream.decode(tokens: tokenIds, skipSpecialTokens: skipSpecialTokens) }
    func convertTokenToId(_ token: String) -> Int? { upstream.convertTokenToId(token) }
    func convertIdToToken(_ id: Int) -> String? { upstream.convertIdToToken(id) }
    var bosToken: String? { upstream.bosToken }
    var eosToken: String? { upstream.eosToken }
    var unknownToken: String? { upstream.unknownToken }

    func applyChatTemplate(messages: [[String: any Sendable]], tools: [[String: any Sendable]]?,
                           additionalContext: [String: any Sendable]?) throws -> [Int] {
      do {
        return try upstream.applyChatTemplate(messages: messages, tools: tools, additionalContext: additionalContext)
      } catch Tokenizers.TokenizerError.missingChatTemplate {
        throw MLXLMCommon.TokenizerError.missingChatTemplate
      }
    }
  }
}
#endif
