// OGAI-E example: download a small model, ask it a question on the fastest chip, then on every chip the router
// lists, and show where each answer ran and how fast.
import OGAIE
import SwiftUI

@main
struct OGAIEExampleApp: App {
  var body: some Scene {
    WindowGroup { ContentView() }
  }
}

@MainActor
final class Demo: ObservableObject {
  static let modelURL = URL(string: "https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/Qwen2.5-0.5B-Instruct-Q4_0.gguf")!
  @Published var answer = ""
  @Published var lines: [String] = []
  @Published var running = false

  private func say(_ line: String) {
    print("OGAIE-PROOF \(line)")
    lines.append(line)
  }

  private func model() async throws -> URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let file = docs.appendingPathComponent("Qwen2.5-0.5B-Instruct-Q4_0.gguf")
    if let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 300_000_000 { return file }
    say("downloading Qwen2.5 0.5B (353 MB)...")
    let (tmp, _) = try await URLSession.shared.download(from: Self.modelURL)
    try? FileManager.default.removeItem(at: file)
    try FileManager.default.moveItem(at: tmp, to: file)
    return file
  }

  func runAll() async {
    running = true
    defer { running = false }
    lines = []
    answer = ""
    do {
      let engine = OGAIE.shared
      say("chips llama.cpp sees: \(try await engine.devices())")
      let model = try await model()
      let plan = try await engine.plan(RouteRequest(type: "chat", model: model.lastPathComponent))
      say("plan: \(plan.steps.map(\.device).joined(separator: " > "))")
      let question: [Message] = [.user("In one sentence: why does running AI on the phone keep data private?")]

      // 1. The one call an app makes: no chip named, the router picks.
      let auto = try await engine.chat(model: model, messages: question, maxTokens: 64, temperature: 0) { piece in
        Task { @MainActor in self.answer += piece }
      }
      record("auto", auto)
      // 2. Every chip the plan lists, pinned, to show each one answers and how fast.
      for step in plan.steps {
        do {
          record(step.device, try await engine.chat(model: model, messages: question, maxTokens: 64, temperature: 0, device: step.device))
        } catch {
          say("\(step.device): failed: \(error)")
        }
      }
      say("DONE")
    } catch {
      say("ERROR: \(error)")
    }
  }

  /// Head-to-head bench: `--bench <model.gguf>` reads the model and prompt-0..3.txt from Documents (copied in with
  /// devicectl), runs prompt-0 as a warm-up and 1..3 timed with 256 tokens at temperature 0, and writes one JSON
  /// line per run to Documents/bench.jsonl and the console. TTFT is measured on the wall clock, from the call to
  /// the first streamed piece.
  func bench(_ name: String, gen: Int = 256) async {
    running = true
    defer { running = false }
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let model = docs.appendingPathComponent(name)
    let out = docs.appendingPathComponent("bench.jsonl")
    try? FileManager.default.removeItem(at: out)
    FileManager.default.createFile(atPath: out.path, contents: nil)
    for i in 0...3 {
      guard let prompt = try? String(contentsOf: docs.appendingPathComponent("prompt-\(i).txt"), encoding: .utf8) else {
        say("BENCH missing prompt-\(i).txt"); return
      }
      let start = Date()
      let first = FirstPiece()
      do {
        let reply = try await OGAIE.shared.chat(model: model, messages: [.user(prompt)], maxTokens: i == 0 ? 16 : gen,
                                                temperature: 0) { _ in first.mark() }
        let ttft = (first.at ?? Date()).timeIntervalSince(start)
        let row: [String: Any] = [
          "engine": "ogai-e-swift", "model": name, "run": i, "warmup": i == 0,
          "prompt_tokens": reply.usage.promptTokens, "completion_tokens": reply.usage.completionTokens,
          "ttft_s": ttft, "prompt_tps": reply.usage.prefillTokensPerSecond, "write_tps": reply.usage.tokensPerSecond,
          "runtime": reply.ranOn.runtime, "device": reply.ranOn.device, "text": reply.text
        ]
        let data = try JSONSerialization.data(withJSONObject: row) + Data("\n".utf8)
        let line = String(bytes: data, encoding: .utf8) ?? ""
        if let h = try? FileHandle(forWritingTo: out) { h.seekToEndOfFile(); h.write(data); try? h.close() }
        say("BENCH \(line)")
      } catch {
        say("BENCH ERROR \(error)")
      }
    }
    say("BENCH DONE")
  }

  private func record(_ mode: String, _ reply: ChatReply) {
    let moves = reply.ranOn.fallbackFrom.map { "\($0.device): \($0.reason)" }.joined(separator: "; ")
    let moved = moves.isEmpty ? "" : " (moved from \(moves))"
    say("\(mode) -> \(reply.ranOn.runtime) on \(reply.ranOn.device) [\(reply.ranOn.backendReported ?? "?")]\(moved) | "
        + String(format: "%.1f tok/s answer, %.1f tok/s prompt", reply.usage.tokensPerSecond, reply.usage.prefillTokensPerSecond))
    print("OGAIE-PROOF RESULT \(mode) \(reply.text.trimmingCharacters(in: .whitespacesAndNewlines))")
  }
}

/// When the first piece of an answer arrived; written from the engine's thread.
final class FirstPiece: @unchecked Sendable {
  private let lock = NSLock()
  private var seen: Date?
  var at: Date? { lock.lock(); defer { lock.unlock() }; return seen }
  func mark() { lock.lock(); if seen == nil { seen = Date() }; lock.unlock() }
}

struct ContentView: View {
  @StateObject private var demo = Demo()

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        Text("OGAI-E").font(.largeTitle.bold())
        Text("Local AI on this iPhone's fastest chip. Every answer says where it ran.").font(.subheadline)
        Button(demo.running ? "Running..." : "Ask on every chip") { Task { await demo.runAll() } }
          .buttonStyle(.borderedProminent)
          .disabled(demo.running)
        Text(demo.answer).font(.body)
        ForEach(Array(demo.lines.enumerated()), id: \.offset) { _, line in
          Text(line).font(.system(size: 12, design: .monospaced))
        }
      }
      .padding()
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .task {
      let args = ProcessInfo.processInfo.arguments
      if let i = args.firstIndex(of: "--bench"), i + 1 < args.count {
        let gen = args.firstIndex(of: "--gen").flatMap { $0 + 1 < args.count ? Int(args[$0 + 1]) : nil } ?? 256
        await demo.bench(args[i + 1], gen: gen)
      } else if args.contains("--autorun") {
        await demo.runAll()
      }
    }
  }
}
