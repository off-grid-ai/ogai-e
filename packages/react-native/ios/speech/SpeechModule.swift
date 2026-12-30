import AVFoundation
import Foundation
import React
import Speech

/// The iPhone's own voice and speech recognition. Both stay on the phone: Apple's voices are installed ones, and
/// recognition is refused rather than sent to Apple's servers.
@objc(OgaiSpeech)
class SpeechModule: NSObject {

  /// What Speech reports for a recording with no words in it.
  private static let noSpeechCode = 1110

  /// One text being made into sound.
  private final class Making {
    let synthesizer = AVSpeechSynthesizer()
    let reject: RCTPromiseRejectBlock
    var samples = Data()
    var sampleRate = 0.0
    init(reject: @escaping RCTPromiseRejectBlock) { self.reject = reject }
  }

  private var making: [UUID: Making] = [:]
  private var recognitions: [UUID: SFSpeechRecognitionTask] = [:]

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc var methodQueue: DispatchQueue! { .main }

  // MARK: - Voice

  /// Bells, Zarvox and the other joke voices are not for reading a reply.
  private static func readsReplies(_ voice: AVSpeechSynthesisVoice) -> Bool {
    if #available(iOS 17.0, *) { return !voice.voiceTraits.contains(.isNoveltyVoice) }
    return !voice.identifier.hasPrefix("com.apple.speech.synthesis.voice.")
  }

  private static func gender(_ voice: AVSpeechSynthesisVoice) -> String {
    switch voice.gender {
    case .female: return "Female"
    case .male: return "Male"
    default: return ""
    }
  }

  @objc
  func voices(_ resolve: @escaping RCTPromiseResolveBlock,
              rejecter _: @escaping RCTPromiseRejectBlock) {
    let preferred = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())?.identifier
    resolve(AVSpeechSynthesisVoice.speechVoices().filter(Self.readsReplies).map { voice in
      [
        "id": voice.identifier,
        "name": voice.name,
        "language": voice.language,
        "languageLabel": Locale.current.localizedString(forIdentifier: voice.language) ?? voice.language,
        "gender": Self.gender(voice),
        "isDefault": voice.identifier == preferred,
      ] as [String: Any]
    })
  }

  /// Apple's rate is not a multiplier: 0.5 is normal speed and each 0.1 above it is a large step.
  private static func rate(for speed: Double) -> Float {
    let normal = AVSpeechUtteranceDefaultSpeechRate
    let rate = speed <= 1 ? normal * Float(speed) : normal + Float(speed - 1) * 0.12
    return min(max(rate, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
  }

  /// `text` as 16-bit samples, one channel, in base64.
  @objc(synthesize:voiceId:speed:resolver:rejecter:)
  func synthesize(_ text: String, voiceId: String?, speed: Double,
                  resolver resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
    let utterance = AVSpeechUtterance(string: text)
    if let voiceId { utterance.voice = AVSpeechSynthesisVoice(identifier: voiceId) }
    utterance.rate = Self.rate(for: speed)
    let id = UUID()
    let job = Making(reject: reject)
    making[id] = job
    job.synthesizer.write(utterance) { [weak self] buffer in
      guard let piece = buffer as? AVAudioPCMBuffer else { return }
      let sound = Self.pcm16(piece)
      let rate = piece.format.sampleRate
      DispatchQueue.main.async {
        // Not there any more: it was stopped, or already finished.
        guard let self, self.making[id] != nil else { return }
        if !sound.isEmpty {
          job.samples.append(sound)
          job.sampleRate = rate
          return
        }
        // An empty piece ends the text.
        self.making[id] = nil
        guard !job.samples.isEmpty else { return reject("voice", "The iPhone's voice made no sound", nil) }
        resolve(["audio": job.samples.base64EncodedString(), "sampleRate": job.sampleRate])
      }
    }
  }

  /// The first channel as 16-bit samples. Older voices give those already; newer ones give decimals.
  private static func pcm16(_ buffer: AVAudioPCMBuffer) -> Data {
    let count = Int(buffer.frameLength)
    let stride = buffer.stride
    var samples = [Int16](repeating: 0, count: count)
    if let whole = buffer.int16ChannelData?[0] {
      for i in 0..<count { samples[i] = whole[i * stride] }
    } else if let decimal = buffer.floatChannelData?[0] {
      for i in 0..<count { samples[i] = Int16(max(-1, min(1, decimal[i * stride])) * Float(Int16.max)) }
    }
    return samples.withUnsafeBytes { Data($0) }
  }

  @objc
  func stop() {
    let stopped = making.values
    making = [:]
    for job in stopped {
      job.synthesizer.stopSpeaking(at: .immediate)
      job.reject("voice", "The voice was stopped", nil)
    }
  }

  // MARK: - Recognition

  /// A recognizer for a language like "en": the phone's own region when it speaks it, else any region.
  private static func recognizer(for language: String) -> SFSpeechRecognizer? {
    let asked = Locale(identifier: language).languageCode
    let sameLanguage = SFSpeechRecognizer.supportedLocales().filter { $0.languageCode == asked }
    let own = Locale.preferredLanguages.map(Locale.init(identifier:)).first { phone in
      phone.languageCode == asked && sameLanguage.contains { $0.regionCode == phone.regionCode }
    }
    let candidates = [own].compactMap { $0 } + sameLanguage.sorted { $0.identifier < $1.identifier }
    let recognizers = candidates.lazy.compactMap(SFSpeechRecognizer.init(locale:))
    return recognizers.first { $0.supportsOnDeviceRecognition } ?? recognizers.first
  }

  @objc
  func canRecognize(_ resolve: @escaping RCTPromiseResolveBlock,
                    rejecter _: @escaping RCTPromiseRejectBlock) {
    let language = Locale.preferredLanguages.first ?? "en"
    resolve(Self.recognizer(for: language)?.supportsOnDeviceRecognition == true)
  }

  @objc(transcribe:language:resolver:rejecter:)
  func transcribe(_ path: String, language: String,
                  resolver resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
    SFSpeechRecognizer.requestAuthorization { status in
      DispatchQueue.main.async { [weak self] in
        guard status == .authorized else {
          return reject("not-allowed", "Speech recognition is turned off for this app in Settings", nil)
        }
        self?.recognize(path, language: language, resolve: resolve, reject: reject)
      }
    }
  }

  private func recognize(_ path: String, language: String,
                         resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
    guard let recognizer = Self.recognizer(for: language), recognizer.supportsOnDeviceRecognition else {
      return reject("language-not-supported", "This iPhone cannot recognize \(language) on its own", nil)
    }
    let url = path.hasPrefix("file://") ? URL(string: path) : URL(fileURLWithPath: path)
    guard let url else { return reject("audio", "The recording could not be read", nil) }
    let request = SFSpeechURLRecognitionRequest(url: url)
    request.requiresOnDeviceRecognition = true
    // Without these, only what was said after the last pause comes back (see HeardSpeech).
    request.shouldReportPartialResults = true
    if #available(iOS 16.0, *) { request.addsPunctuation = true }

    let id = UUID()
    var settled = false
    var heard = HeardSpeech()
    recognitions[id] = recognizer.recognitionTask(with: request) { [weak self] result, error in
      DispatchQueue.main.async {
        guard !settled else { return }
        if let result {
          heard.add(result.bestTranscription.formattedString,
                    from: result.bestTranscription.segments.first?.timestamp ?? 0,
                    finished: result.isFinal || result.speechRecognitionMetadata != nil)
        }
        guard error != nil || result?.isFinal == true else { return }
        settled = true
        self?.recognitions[id] = nil
        if let error = error as NSError? {
          if error.code == Self.noSpeechCode { return resolve(heard.text) }
          return reject("recognizer", error.localizedDescription, error)
        }
        resolve(heard.text)
      }
    }
  }
}
