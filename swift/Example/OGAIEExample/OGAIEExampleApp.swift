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

  private func record(_ mode: String, _ reply: ChatReply) {
    let moves = reply.ranOn.fallbackFrom.map { "\($0.device): \($0.reason)" }.joined(separator: "; ")
    let moved = moves.isEmpty ? "" : " (moved from \(moves))"
    say("\(mode) -> \(reply.ranOn.runtime) on \(reply.ranOn.device) [\(reply.ranOn.backendReported ?? "?")]\(moved) | "
        + String(format: "%.1f tok/s answer, %.1f tok/s prompt", reply.usage.tokensPerSecond, reply.usage.prefillTokensPerSecond))
    print("OGAIE-PROOF RESULT \(mode) \(reply.text.trimmingCharacters(in: .whitespacesAndNewlines))")
  }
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
      if ProcessInfo.processInfo.arguments.contains("--autorun") { await demo.runAll() }
    }
  }
}
