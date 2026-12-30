import Foundation

/// What a recording says, put together from the recognizer's results.
///
/// On the phone itself, the recognizer finishes a stretch of speech at a pause and starts its text
/// over, so its last result can hold only the last sentence. On other versions each result holds
/// everything so far. A result that starts no later and repeats the earlier words replaces them; any
/// other follows them, so nothing said is lost.
struct HeardSpeech {
  private var stretches: [(start: TimeInterval, text: String)] = []
  /// The stretch still being worked out. Its times are not reliable yet.
  private var unfinished = ""

  mutating func add(_ text: String, from start: TimeInterval, finished: Bool) {
    guard finished else {
      unfinished = text
      return
    }
    unfinished = ""
    guard !text.isEmpty else { return }
    let words = Self.letters(text)
    stretches.removeAll { $0.start >= start && words.contains(Self.letters($0.text)) }
    stretches.append((start, text))
  }

  private static func letters(_ text: String) -> String {
    String(text.lowercased().unicodeScalars.filter(CharacterSet.alphanumerics.contains))
  }

  var text: String {
    (stretches.map(\.text) + [unfinished]).filter { !$0.isEmpty }.joined(separator: " ")
  }
}
