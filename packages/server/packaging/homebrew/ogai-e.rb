# Homebrew formula for ogai-e. Goes in the off-grid-ai/homebrew-tap repo as Formula/ogai-e.rb.
# Fill each sha256 from SHA256SUMS on the server-v<version> release before submitting.
class OgaiE < Formula
  desc "Run chat, image, video, speech and embeddings on your own machine with one API"
  homepage "https://github.com/off-grid-ai/ogai-e/tree/main/packages/server#readme"
  version "0.1.0"
  license "MIT"

  on_macos do
    on_arm do
      url "https://github.com/off-grid-ai/ogai-e/releases/download/server-v#{version}/ogai-e-darwin-arm64"
      sha256 "19f418354eab5fcbf404edaa170ce57e5f7748c691db3754b46cada1ad16886f"
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/off-grid-ai/ogai-e/releases/download/server-v#{version}/ogai-e-linux-x64"
      sha256 "3f1bc2b1a22bdaab3ffef3e5c7377a1942cfee591f5535fb44ceaf93adf6de96"
    end
  end

  def install
    bin.install Dir["ogai-e-*"].first => "ogai-e"
  end

  service do
    run [opt_bin/"ogai-e"]
    keep_alive true
    log_path var/"log/ogai-e.log"
    error_log_path var/"log/ogai-e.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/ogai-e --version")
  end
end
