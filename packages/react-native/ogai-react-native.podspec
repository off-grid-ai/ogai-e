require "json"
require "digest"
require "fileutils"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

# Google's prebuilt LiteRT-LM engine for iOS (Apache 2.0). It is 96 MB unpacked, so the npm package leaves it out and
# `pod install` fetches it once. The Swift files in ios/litert/LiteRTLM are Google's wrapper from the same tag,
# unchanged. To update both: copy swift/*.swift without its tests, then the url and checksum from the tag's Package.swift.
module OgaiLiteRt
  VERSION = "0.21.0"
  SHA256 = "1bc82b9f478bd4dff4435adf8c23ebf499aa1891c44240a79476b916c7fa5ec5"
  URL = "https://github.com/google-ai-edge/LiteRT-LM/releases/download/v#{VERSION}/CLiteRTLM.xcframework.zip"

  def self.fetch(folder)
    mark = File.join(folder, "CLiteRTLM.sha256")
    return if File.exist?(mark) && File.read(mark) == SHA256
    FileUtils.rm_rf(folder)
    FileUtils.mkdir_p(folder)
    zip = File.join(folder, "CLiteRTLM.zip")
    system("curl", "-fsSL", "--retry", "3", "-o", zip, URL) or raise "Could not download LiteRT-LM from #{URL}"
    raise "The LiteRT-LM download is not the file this package was made for." unless Digest::SHA256.file(zip).hexdigest == SHA256
    system("unzip", "-q", zip, "-d", folder) or raise "Could not unpack LiteRT-LM."
    FileUtils.rm(zip)
    File.write(mark, SHA256)
  end
end
OgaiLiteRt.fetch(File.join(__dir__, "ios", "Frameworks"))

# CocoaPods 1.16 can give a new Swift package entry an ID the Pods project already uses (it counts from zero again when
# its first batch runs out), and Xcode then calls the project damaged. Skip the ones in use.
module OgaiFreshIds
  def generate_uuid
    id = super
    id = super while objects_by_uuid.key?(id)
    id
  end
end

# The app target links MLX, because only that brings MLX's GPU programs into the app. This pod is a static library, and
# a package it links would be packed into it too, a second copy of every symbol. So it only waits for the packages.
module OgaiPackagesLinkedByApp
  def apply_on_post_install(installer)
    super
    project = installer.pods_project
    target = project.targets.find { |t| t.name == "ogai-react-native" }
    return unless target
    waits_for = target.dependencies.map { |d| d.product_ref && d.product_ref.product_name }
    target.package_product_dependencies.to_a.each do |product|
      unless waits_for.include?(product.product_name)
        wait = project.new(Xcodeproj::Project::Object::PBXTargetDependency)
        wait.product_ref = product
        target.dependencies << wait
      end
      target.package_product_dependencies.delete(product)
    end
  end
end

Pod::Spec.new do |s|
  s.name         = "ogai-react-native"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]
  # MLX is off unless the Podfile says `$OgaiMLX = true`: it needs iOS 17, and the app target must list the same two
  # Swift packages, because a static pod can't bring their GPU programs into the app.
  mlx = defined?($OgaiMLX) && $OgaiMLX
  # Pictures and clips are off unless the Podfile says `$OgaiMedia = true`: they need iOS 17 and Xcode's command line
  # tools with cmake, because `pod install` builds stable-diffusion.cpp once. The app target must list Apple's
  # ml-stable-diffusion package, for the same reason as MLX's.
  media = defined?($OgaiMedia) && $OgaiMedia
  s.platforms    = { :ios => mlx || media ? "17.0" : "16.0" }
  s.swift_version = "5.9"
  s.source       = { :git => "https://github.com/off-grid-ai/ogai-e.git", :tag => "react-native-v#{s.version}" }
  sources = ["ios/*.{h,m,mm}", "ios/{litert,speech}/**/*.{h,m,mm,swift}"]
  frameworks = ["ios/Frameworks/CLiteRTLM.xcframework"]
  if media
    system("bash", File.join(__dir__, "native", "sdcpp", "build", "build-ios.sh")) or raise "Could not build stable-diffusion.cpp."
    sources += ["ios/pictures/**/*.{h,m,mm,swift}", "native/sdcpp/*.hpp"]
    frameworks << "ios/Frameworks/OgaiSdCpp.xcframework"
    # The C++ headers are ours alone: in the module's own header Swift could not read them.
    s.private_header_files = "ios/pictures/*.h", "native/sdcpp/*.hpp"
    s.frameworks = "BackgroundTasks", "AVFoundation", "CoreVideo", "CoreML", "Metal", "Accelerate", "UIKit"
  end
  s.source_files = sources
  s.vendored_frameworks = frameworks
  s.pod_target_xcconfig = { "DEFINES_MODULE" => "YES", "CLANG_CXX_LANGUAGE_STANDARD" => "c++20" }
  s.dependency "React-Core"
  if mlx || media
    Pod::Project.prepend(OgaiFreshIds) if defined?(Pod::Project)
    SPM.singleton_class.prepend(OgaiPackagesLinkedByApp)
  end
  if media
    spm_dependency(s, url: "https://github.com/apple/ml-stable-diffusion",
                      requirement: { kind: "upToNextMajorVersion", minimumVersion: "1.1.1" },
                      products: ["StableDiffusion"])
  end
  if mlx
    spm_dependency(s, url: "https://github.com/ml-explore/mlx-swift-lm",
                      requirement: { kind: "exactVersion", version: "3.33.0" },
                      products: ["MLXLLM", "MLXVLM", "MLXLMCommon"])
    spm_dependency(s, url: "https://github.com/huggingface/swift-transformers",
                      requirement: { kind: "exactVersion", version: "1.4.0" },
                      products: ["Tokenizers"])
    # Swift reads MLX and Tokenizers through three C modules that Xcode only hands to a target that links them.
    s.script_phase = {
      :name => "Find the C modules MLX needs",
      :execution_position => :before_compile,
      :output_files => ["$(DERIVED_FILE_DIR)/packages/Cmlx", "$(DERIVED_FILE_DIR)/packages/NumericsShims"],
      :script => <<~SH
        set -eu
        PACKAGES="${BUILD_DIR%%/Build/*}/SourcePackages/checkouts"
        mkdir -p "$DERIVED_FILE_DIR/packages"
        ln -sfn "$PACKAGES/mlx-swift/Source/Cmlx/include" "$SCRIPT_OUTPUT_FILE_0"
        ln -sfn "$PACKAGES/swift-numerics/Sources/_NumericsShims/include" "$SCRIPT_OUTPUT_FILE_1"
      SH
    }
    s.pod_target_xcconfig = {
      "DEFINES_MODULE" => "YES",
      "CLANG_CXX_LANGUAGE_STANDARD" => "c++20",
      "OTHER_SWIFT_FLAGS" => '$(inherited) -Xcc -I"$(DERIVED_FILE_DIR)/packages/Cmlx" ' \
                             '-Xcc -I"$(DERIVED_FILE_DIR)/packages/NumericsShims" ' \
                             '-Xcc -fmodule-map-file="$(GENERATED_MODULEMAP_DIR)/yyjson.modulemap"'
    }
  end
end
