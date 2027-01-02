import Foundation
import React

/// How the next words are picked.
struct PhoneSampler {
  let temperature: Double
  let topK: Int
  let topP: Double
  /// 1 is off.
  let repeatPenalty: Double
  /// How far back a repeated token counts, as in llama.cpp.
  static let repeatWindow = 64
  var repeats: Bool { repeatPenalty > 1 }
}

/// What this module drives: a loaded model, the chat it holds and the reply being written.
protocol PhoneChat: Actor {
  nonisolated var toolCalls: LiteRTToolCalls { get }
  var backend: String { get }
  func load(path: String, gpu: Bool, vision: Bool, audio: Bool, maxTokens: Int) async throws -> LiteRTChat.Loaded
  /// Gives back what the model reads before the first message when there are tools: some chat formats leave them out
  /// (litert.ts reset). Nil when it could not be written.
  func reset(system: String, sampler: PhoneSampler, toolsJson: String, historyJson: String) async throws -> String?
  func useSideConversation(_ on: Bool) async -> Bool
  func send(text: String, images: [String], audio: [String]) async throws
  func stopAndWait() async
  func unload() async
}

extension LiteRTChat: PhoneChat {}

/// LiteRT-LM and MLX on the iPhone, with the same methods, results and events as Android's LiteRTModule.kt, so
/// src/litert.ts drives them all. A .litertlm file runs in LiteRTChat.swift; an MLX model, named by the first weights
/// file in its folder, in MLXChat.swift.
@objc(OgaiLiteRt)
class LiteRTModule: RCTEventEmitter {
  private var hasListeners = false
  private lazy var liteRT = LiteRTChat { [weak self] in self?.send($0, $1) }
  #if canImport(MLXLLM)
  private lazy var mlx = MLXChat { [weak self] in self?.send($0, $1) }
  #endif
  /// The engine of the loaded model. Changed only on this module's own queue, where React Native calls every method.
  private lazy var chat: any PhoneChat = liteRT

  private func send(_ event: LiteRTChat.Event, _ body: String) {
    if hasListeners { sendEvent(withName: event.rawValue, body: body) }
  }

  override static func requiresMainQueueSetup() -> Bool { false }
  override func supportedEvents() -> [String]! { LiteRTChat.Event.allCases.map(\.rawValue) }
  override func startObserving() { hasListeners = true }
  override func stopObserving() { hasListeners = false }

  override func invalidate() {
    let chat = chat
    Task { await chat.unload() }
    super.invalidate()
  }

  /// Runs the work off the calling thread and settles the promise with its result, or with `code` when it throws.
  private func settle(_ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock,
                      code: String, _ work: @escaping (any PhoneChat) async throws -> Any?) {
    let chat = chat
    Task {
      do {
        resolve(try await work(chat))
      } catch let error as LiteRTChat.Failure {
        reject(error.code, error.message, error)
      } catch {
        reject(code, error.localizedDescription, error)
      }
    }
  }

  @objc func loadModel(_ modelPath: String, backend: String, vision: Bool, audio: Bool, maxNumTokens: Int,
                       resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let last = chat
    if modelPath.hasSuffix(".safetensors") {
      #if canImport(MLXLLM)
      chat = mlx
      #else
      return reject("MLX_MISSING", "This app was built without MLX.", nil)
      #endif
    } else {
      chat = liteRT
    }
    settle(resolve, reject, code: "LITERT_LOAD_ERROR") {
      if last !== $0 { await last.unload() }  // two models never share the phone's memory
      let loaded = try await $0.load(path: modelPath, gpu: backend != "cpu", vision: vision, audio: audio, maxTokens: maxNumTokens)
      return ["backend": loaded.backend, "maxNumTokens": loaded.maxTokens, "vision": loaded.vision, "audio": loaded.audio]
    }
  }

  /// Of these MLX model kinds (config.json's model_type), the ones this app runs.
  @objc func supportedMLXTypes(_ types: [String], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter _: @escaping RCTPromiseRejectBlock) {
    #if canImport(MLXLLM)
    Task { resolve(await MLXChat.supported(types)) }
    #else
    resolve([String]())
    #endif
  }

  /// A deleted model's files in the cache go too.
  @objc func forgetModelFiles(_ modelPath: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter _: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .utility).async {
      LiteRTCache(modelPath: modelPath)?.forget()
      resolve(nil)
    }
  }

  @objc func resetConversation(_ systemPrompt: String, temperature: Double, topK: Int, topP: Double, toolsJson: String, historyJson: String, repeatPenalty: Double,
                               resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_CONV_ERROR") {
      let sampler = PhoneSampler(temperature: temperature, topK: topK, topP: topP, repeatPenalty: repeatPenalty)
      return try await $0.reset(system: systemPrompt, sampler: sampler, toolsJson: toolsJson, historyJson: historyJson)
    }
  }

  @objc func useSideConversation(_ on: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_CONV_ERROR") { await $0.useSideConversation(on) }
  }

  @objc func sendMessageWithMedia(_ text: String, imageUris: [String]?, audioUris: [String]?,
                                  resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    send(text, images: imageUris, audio: audioUris, resolve, reject)
  }

  private func send(_ text: String, images: [String]?, audio: [String]?,
                    _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_GEN_ERROR") {
      try await $0.send(text: text, images: images ?? [], audio: audio ?? [])
      return nil
    }
  }

  @objc func respondToToolCall(_ callId: String, result: String) {
    chat.toolCalls.answer(callId, with: result)
  }

  @objc func stopGeneration(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_GEN_ERROR") {
      await $0.stopAndWait()
      return nil
    }
  }

  @objc func unloadModel(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    settle(resolve, reject, code: "LITERT_LOAD_ERROR") {
      await $0.unload()
      return nil
    }
  }
}
