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
      sha256 "FILL_FROM_SHA256SUMS"
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/off-grid-ai/ogai-e/releases/download/server-v#{version}/ogai-e-linux-x64"
      sha256 "FILL_FROM_SHA256SUMS"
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
