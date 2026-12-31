import Foundation
import UIKit
import CoreML
import React
import StableDiffusion

/// Apple's Core ML Stable Diffusion pipeline, under the same calls as the picture engine on Android.
@objc(OgaiCoreMlModule)
class OgaiCoreMlModule: RCTEventEmitter {

  // MARK: - State

  /// Both StableDiffusionPipeline and StableDiffusionXLPipeline conform to
  /// StableDiffusionPipelineProtocol, so we store whichever one was created.
  private var pipeline: StableDiffusionPipelineProtocol?
  private var loadedModelPath: String?
  /// What Core ML was asked to draw on. It never says which chip it then used.
  private var requestedDevice = "ane"
  private var generating = false
  private var cancelRequested = false

  // Serial queue for all pipeline operations
  private let pipelineQueue = DispatchQueue(label: "ai.offgrid.ogai.coreml", qos: .userInitiated)

  override init() {
    super.init()
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleMemoryWarning),
      name: UIApplication.didReceiveMemoryWarningNotification,
      object: nil
    )
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  @objc private func handleMemoryWarning() {
    // If we're not actively generating, release the pipeline to free memory
    guard !generating else { return }
    if pipeline != nil {
      NSLog("[OgaiCoreMl] Memory warning received — unloading pipeline to prevent crash")
      pipeline = nil
      loadedModelPath = nil
    }
  }

  // MARK: - RCTEventEmitter

  override static func requiresMainQueueSetup() -> Bool { false }

  override func supportedEvents() -> [String]! {
    ["OgaiPictureProgress"]
  }

  // MARK: - SDXL detection

  /// Returns true if the model directory contains TextEncoder2.mlmodelc,
  /// which is the hallmark of an SDXL model.
  static func isXLModelDirectory(at url: URL) -> Bool {
    let te2 = url.appendingPathComponent("TextEncoder2.mlmodelc")
    return FileManager.default.fileExists(atPath: te2.path)
  }

  // MARK: - Model integrity validation

  /// SDXL iOS models may ship either a monolithic Unet.mlmodelc or split
  /// the UNet into two compiled chunks.
  static func hasValidUnetDirectory(at url: URL) -> Bool {
    let unet = url.appendingPathComponent("Unet.mlmodelc")
    if FileManager.default.fileExists(atPath: unet.path) {
      return true
    }

    let unetChunk1 = url.appendingPathComponent("UnetChunk1.mlmodelc")
    let unetChunk2 = url.appendingPathComponent("UnetChunk2.mlmodelc")
    return FileManager.default.fileExists(atPath: unetChunk1.path) &&
      FileManager.default.fileExists(atPath: unetChunk2.path)
  }

  /// Validates that the required model sub-components exist on disk before
  /// attempting to run the pipeline.  A missing TextEncoder.mlmodelc is the
  /// most common cause of the "Unexpectedly found nil" crash in
  /// TextEncoder.encode(ids:).
  static func validateModelDirectory(at url: URL) -> String? {
    let isXL = isXLModelDirectory(at: url)
    let requiredComponents = [
      "TextEncoder.mlmodelc",
      "VAEDecoder.mlmodelc"
    ]
    for component in requiredComponents {
      let path = url.appendingPathComponent(component)
      if !FileManager.default.fileExists(atPath: path.path) {
        return "Missing required model component: \(component)"
      }
    }
    if !hasValidUnetDirectory(at: url) {
      return isXL
        ? "Missing required model component: Unet.mlmodelc or UnetChunk1.mlmodelc + UnetChunk2.mlmodelc"
        : "Missing required model component: Unet.mlmodelc"
    }
    if isXL {
      let te2 = url.appendingPathComponent("TextEncoder2.mlmodelc")
      if !FileManager.default.fileExists(atPath: te2.path) {
        return "Missing required SDXL component: TextEncoder2.mlmodelc"
      }
    }
    return nil
  }

  // MARK: - Free-space guard for the Core ML compile cache

  /// The first load of each sub-model on a device makes Core ML compile it
  /// (E5RT / MPSGraph AOT) and write the compiled package to the app's caches.
  /// When that write cannot complete — the disk is full — MPSGraph calls
  /// llvm::report_fatal_error, which calls exit(). That is not an error we can
  /// catch: the whole app terminates. So refuse BEFORE Core ML compiles.
  ///
  /// The compiled package of a sub-model is about as large as its weights, so
  /// the bound is the model size on disk plus a margin that keeps the phone
  /// itself usable (the same 500 MB margin the download free-space check
  /// uses), with a 1 GB floor for a small or unmeasurable model directory.
  static let compileSpaceMarginBytes: Int64 = 500 * 1024 * 1024
  static let compileSpaceFloorBytes: Int64 = 1024 * 1024 * 1024

  /// Bytes the model directory takes on disk (all files, recursively).
  static func directorySizeBytes(at url: URL) -> Int64 {
    let keys: [URLResourceKey] = [.totalFileAllocatedSizeKey, .fileAllocatedSizeKey, .isRegularFileKey]
    guard let walker = FileManager.default.enumerator(at: url, includingPropertiesForKeys: keys) else {
      return 0
    }
    var total: Int64 = 0
    for case let fileURL as URL in walker {
      guard let values = try? fileURL.resourceValues(forKeys: Set(keys)),
            values.isRegularFile == true else { continue }
      total += Int64(values.totalFileAllocatedSize ?? values.fileAllocatedSize ?? 0)
    }
    return total
  }

  /// Returns a user-facing message when the volume that holds the Core ML
  /// compile cache has too little free space to compile the model at `url`;
  /// nil when there is enough. An unreadable reading never blocks a load.
  static func storageShortfallMessage(forModelAt url: URL) -> String? {
    let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? url
    guard let values = try? cacheDir.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
          let free = values.volumeAvailableCapacityForImportantUsage else {
      return nil
    }
    let needed = max(directorySizeBytes(at: url) + compileSpaceMarginBytes, compileSpaceFloorBytes)
    guard free < needed else { return nil }
    let formatter = ByteCountFormatter()
    formatter.countStyle = .file
    return "Not enough storage to prepare this image model. It needs \(formatter.string(fromByteCount: needed)) free and your phone has \(formatter.string(fromByteCount: free)). Free up space in Settings → Storage, then try again."
  }

  /// Rejects with ERR_DISK_FULL and returns true when the compile would not fit.
  static func rejectIfStorageShort(forModelAt url: URL, _ reject: RCTPromiseRejectBlock) -> Bool {
    guard let shortfall = storageShortfallMessage(forModelAt: url) else { return false }
    NSLog("[OgaiCoreMl] refused, low storage: %@", shortfall)
    reject("ERR_DISK_FULL", shortfall, nil)
    return true
  }

  // MARK: - The chip for the last step

  /// Whether the Neural Engine loads a model's decoder, by model folder. Asked once per launch, because each picture
  /// loads the model again.
  private var neuralDecoders: [String: Bool] = [:]

  /// The chip that turns the drawn picture into pixels. On the GPU, iOS keeps about 400 MB of that step's memory after
  /// every picture (iPhone 17 Pro Max, 31 Dec 2026), until a video no longer fits. The Neural Engine gives it back and
  /// is faster. Where it can't load the decoder, the GPU decodes.
  private func decoderUnits(at url: URL, drawingOn units: MLComputeUnits) -> MLComputeUnits {
    guard units == .cpuAndGPU else { return units }
    let loads = neuralDecoders[url.path] ?? autoreleasepool {
      let config = MLModelConfiguration()
      config.computeUnits = .cpuAndNeuralEngine
      do {
        _ = try MLModel(contentsOf: StableDiffusionPipeline.ResourceURLs(resourcesAt: url).decoderURL, configuration: config)
        return true
      } catch {
        NSLog("[OgaiCoreMl] The Neural Engine can't load the decoder (%@), so the GPU decodes", error.localizedDescription)
        return false
      }
    }
    neuralDecoders[url.path] = loads
    return loads ? .cpuAndNeuralEngine : units
  }

  /// Apple's pipeline from the same parts as its `init(resourcesAt:)`, which puts every part on one chip.
  private static func pipeline(at url: URL, configuration: MLModelConfiguration, decoder decoderUnits: MLComputeUnits) throws -> StableDiffusionPipeline {
    let parts = StableDiffusionPipeline.ResourceURLs(resourcesAt: url)
    let has = { (part: URL) in FileManager.default.fileExists(atPath: part.path) }
    let chunks = [parts.unetChunk1URL, parts.unetChunk2URL]
    let decoderConfiguration = MLModelConfiguration()
    decoderConfiguration.computeUnits = decoderUnits
    return StableDiffusionPipeline(
      textEncoder: TextEncoder(
        tokenizer: try BPETokenizer(mergesAt: parts.mergesURL, vocabularyAt: parts.vocabURL),
        modelAt: parts.textEncoderURL,
        configuration: configuration
      ),
      unet: chunks.allSatisfy(has)
        ? Unet(chunksAt: chunks, configuration: configuration)
        : Unet(modelAt: parts.unetURL, configuration: configuration),
      decoder: Decoder(modelAt: parts.decoderURL, configuration: decoderConfiguration),
      encoder: has(parts.encoderURL) ? Encoder(modelAt: parts.encoderURL, configuration: configuration) : nil,
      safetyChecker: has(parts.safetyCheckerURL) ? SafetyChecker(modelAt: parts.safetyCheckerURL, configuration: configuration) : nil,
      reduceMemory: true
    )
  }

  // MARK: - loadModel

  @objc func loadModel(_ params: NSDictionary,
                       resolver resolve: @escaping RCTPromiseResolveBlock,
                       rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let modelPath = params["modelPath"] as? String else {
      reject("ERR_INVALID_PARAMS", "modelPath is required", nil)
      return
    }

    pipelineQueue.async { [weak self] in
      guard let self = self else { return }

      // Unload previous if different path
      if self.loadedModelPath != nil && self.loadedModelPath != modelPath {
        self.pipeline = nil
        self.loadedModelPath = nil
      }

      do {
        let url = URL(fileURLWithPath: modelPath)

        // Validate model files exist before attempting to load
        let isXL = Self.isXLModelDirectory(at: url)
        if let validationError = Self.validateModelDirectory(at: url) {
          reject("ERR_INVALID_MODEL", validationError, nil)
          return
        }

        // Core ML compiles each sub-model on load (prewarm) — a full disk makes
        // that compile exit() the app, so refuse while it is still catchable.
        if Self.rejectIfStorageShort(forModelAt: url, reject) { return }

        let cpuOnly = params["cpuOnly"] as? Bool ?? false
        let attentionVariant = params["attentionVariant"] as? String ?? "split_einsum"

        // Build the pipeline for a given set of compute units. ANE is preferred —
        // palettized weights produce gray images on pure CPU — but on some iOS 26
        // builds loading split_einsum/palettized .mlmodelc onto the Neural Engine
        // fails instantly (rejects within ~1s). cpuAndGPU is still GPU-accelerated
        // (not pure CPU), so it decodes palettized weights correctly; we fall back
        // to it before giving up so image generation still works on those builds.
        func buildPipeline(_ units: MLComputeUnits) throws -> StableDiffusionPipelineProtocol {
          let config = MLModelConfiguration()
          config.computeUnits = units
          let built: StableDiffusionPipelineProtocol
          if isXL {
            // SDXL models need the XL pipeline which uses TextEncoderXL
            // (expects "hidden_embeds" output instead of "last_hidden_state")
            built = try StableDiffusionXLPipeline(
              resourcesAt: url,
              configuration: config,
              reduceMemory: true
            )
          } else {
            built = try Self.pipeline(at: url, configuration: config, decoder: self.decoderUnits(at: url, drawingOn: units))
          }
          // Skip prewarm for 'original' variant (low-memory devices): prewarm
          // loads the full Unet into memory just to unload it, causing an OOM
          // spike. With reduceMemory=true the pipeline lazily loads each submodel
          // during generateImages(), so prewarming is unnecessary.
          if attentionVariant != "original" {
            try built.loadResources()
          }
          return built
        }

        // The JS layer chooses the compute path by device RAM tier (see
        // src/media/chips.ts) and sizes the residency budget to
        // match, so honor that choice here rather than guessing natively:
        //  - GPU (preferGpu): the path for devices with enough RAM. On iOS 26 the
        //    Neural Engine is degraded for these palettized .mlmodelc (the 8GB
        //    iPhone 15 Pro's ANE load fails outright), so GPU is the working path.
        //    GPU-accelerated, not pure CPU, so palettized weights decode fine.
        //  - Neural Engine (otherwise): far smaller system-RAM footprint, the only
        //    path that fits on low-RAM devices (6GB iPhone 15) where the GPU OOMs.
        let preferGpu = params["preferGpu"] as? Bool ?? false
        // Honor the parameter contract in three distinct cases: a CPU-only request must
        // NOT quietly enable the GPU (that was the bug), a preferGpu load uses CPU+GPU,
        // and everything else uses the Neural Engine.
        let primaryUnits: MLComputeUnits = cpuOnly ? .cpuOnly : (preferGpu ? .cpuAndGPU : .cpuAndNeuralEngine)
        var requested = cpuOnly ? "cpu" : (preferGpu ? "metal" : "ane")
        let pipe: StableDiffusionPipelineProtocol
        do {
          pipe = try buildPipeline(primaryUnits)
        } catch {
          // Fall back ONLY from GPU → Neural Engine (the ANE uses less system RAM,
          // so it's a safe retry). Never the reverse: when JS picked the ANE for a
          // low-RAM device, retrying on the GPU would OOM the device the ANE was
          // chosen to protect.
          guard preferGpu else { throw error }
          NSLog("[OgaiCoreMl] GPU load failed (%@) — retrying on Neural Engine", error.localizedDescription)
          pipe = try buildPipeline(.cpuAndNeuralEngine)
          requested = "ane"
        }

        self.pipeline = pipe
        self.loadedModelPath = modelPath
        self.requestedDevice = requested
        resolve(true)
      } catch {
        // Log the real reason — the JS layer collapses this to a generic
        // "Failed to load model" message, which hides whether it was an ANE/GPU
        // load failure or a missing/incompatible .mlmodelc component.
        NSLog("[OgaiCoreMl] loadModel failed: %@", error.localizedDescription)
        reject("ERR_LOAD_FAILED", "Failed to load Core ML model: \(error.localizedDescription)", error)
      }
    }
  }

  // MARK: - unloadModel

  @objc func unloadModel(_ resolve: @escaping RCTPromiseResolveBlock,
                         rejecter _: @escaping RCTPromiseRejectBlock) {
    pipelineQueue.async { [weak self] in
      self?.pipeline = nil
      self?.loadedModelPath = nil
      resolve(true)
    }
  }

  // MARK: - isModelLoaded

  @objc func isModelLoaded(_ resolve: @escaping RCTPromiseResolveBlock,
                           rejecter _: @escaping RCTPromiseRejectBlock) {
    resolve(pipeline != nil)
  }

  // MARK: - generateImage

  // swiftlint:disable:next cyclomatic_complexity
  @objc func generateImage(_ params: NSDictionary,
                           resolver resolve: @escaping RCTPromiseResolveBlock,
                           rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let pipe = pipeline else {
      reject("ERR_NO_MODEL", "No model loaded", nil)
      return
    }

    guard let outputPath = params["outputPath"] as? String else {
      reject("ERR_INVALID_PARAMS", "outputPath is required", nil)
      return
    }

    guard !generating else {
      reject("ERR_BUSY", "Image generation already in progress", nil)
      return
    }

    let prompt = (params["prompt"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let negativePrompt = params["negativePrompt"] as? String ?? ""
    let steps = params["steps"] as? Int ?? 20
    let guidanceScale = params["guidanceScale"] as? Double ?? 7.5
    let seed = params["seed"] as? UInt32 ?? UInt32.random(in: 0..<UInt32.max)

    // Validate prompt before sending to the pipeline — an empty prompt causes
    // TextEncoder.encode(ids:) to force-unwrap a nil value and crash.
    guard !prompt.isEmpty else {
      reject("ERR_INVALID_PROMPT", "Prompt cannot be empty", nil)
      return
    }

    generating = true
    cancelRequested = false

    pipelineQueue.async { [weak self] in
      guard let self = self else { return }

      defer { self.generating = false }

      // Re-check that pipeline hasn't been released (e.g. by a memory warning)
      guard self.pipeline != nil else {
        reject("ERR_NO_MODEL", "Model was unloaded (possibly due to low memory). Please reload and try again.", nil)
        return
      }

      // With reduceMemory the pipeline loads (and so compiles) sub-models
      // lazily inside generateImages() — always for the 'original' variant,
      // which skips prewarm. Check the disk again here: free space can drop
      // between load and generation, and a failed compile exit()s the app.
      // The pipeline stays loaded so a retry after freeing space can reuse it.
      if let modelPath = self.loadedModelPath,
         Self.rejectIfStorageShort(forModelAt: URL(fileURLWithPath: modelPath), reject) { return }

      do {
        var pipelineConfig = PipelineConfiguration(prompt: prompt)
        pipelineConfig.negativePrompt = negativePrompt
        pipelineConfig.stepCount = max(1, steps)
        pipelineConfig.guidanceScale = Float(guidanceScale)
        pipelineConfig.seed = seed

        let images: [CGImage?]
        do {
          images = try pipe.generateImages(configuration: pipelineConfig) { progress in
            if self.cancelRequested { return false }

            let progressValue = Double(progress.step) / Double(progress.stepCount)
            self.sendEvent(withName: "OgaiPictureProgress", body: [
              "step": progress.step,
              "totalSteps": progress.stepCount,
              "progress": progressValue
            ])

            return true // continue
          }
        } catch {
          // Catch errors from the pipeline (including TextEncoder failures)
          // and convert them to a JS-visible rejection instead of crashing.
          let msg = "Pipeline failed during image generation: \(error.localizedDescription)"
          NSLog("[OgaiCoreMl] %@", msg)

          // If the error may indicate a corrupted model state, release it so
          // the next attempt triggers a fresh load.
          self.pipeline = nil
          self.loadedModelPath = nil

          reject("ERR_GENERATION", msg, error)
          return
        }

        if self.cancelRequested {
          reject("ERR_CANCELLED", "Generation was cancelled", nil)
          return
        }

        guard let cgImage = images.compactMap({ $0 }).first else {
          reject("ERR_NO_IMAGE", "Pipeline produced no image", nil)
          return
        }

        let imagePath = URL(fileURLWithPath: outputPath)
        try FileManager.default.createDirectory(
          at: imagePath.deletingLastPathComponent(), withIntermediateDirectories: true)
        let uiImage = UIImage(cgImage: cgImage)
        guard let pngData = uiImage.pngData() else {
          reject("ERR_ENCODE", "Failed to encode image as PNG", nil)
          return
        }
        try pngData.write(to: imagePath)

        // Release the pipeline immediately after generation to free memory.
        // On iOS devices the CoreML pipeline holds 1-2 GB+ even when idle;
        // keeping it loaded while the user navigates causes blank screens and
        // UI hangs.  The model will auto-reload on the next generation request.
        self.pipeline = nil
        self.loadedModelPath = nil
        NSLog("[OgaiCoreMl] Pipeline released after successful generation to reclaim memory")

        resolve([
          "imagePath": imagePath.path,
          "width": cgImage.width,
          "height": cgImage.height,
          "seed": seed,
          "device": self.requestedDevice
        ] as [String: Any])

      } catch {
        if !self.cancelRequested {
          reject("ERR_GENERATION", "Image generation failed: \(error.localizedDescription)", error)
        } else {
          reject("ERR_CANCELLED", "Generation was cancelled", nil)
        }
      }
    }
  }

  // MARK: - cancelGeneration

  @objc func cancelGeneration(_ resolve: @escaping RCTPromiseResolveBlock,
                              rejecter _: @escaping RCTPromiseRejectBlock) {
    cancelRequested = true
    resolve(true)
  }
}
