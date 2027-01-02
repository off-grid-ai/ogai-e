// When iOS resets the GPU in a clip's last step, that step must fail. Metal accepts the work and tells of the failure
// only after it was waited for, so the engine once passed the half-drawn step on as a finished one.
// The real engine and the real Metal backend run here. Only Metal's answer is made up: no GPU is hung.
#include <cstdio>

#include "../EngineErrorLog.hpp"
#include "StandInGpu.h"
#include "stable-diffusion.h"

int main() {
  ogai::EngineErrorLog log;
  sd_set_log_callback([](sd_log_level_t level, const char *text, void *data) {
    if (level == SD_LOG_ERROR) std::printf("     log: %s", text);
    static_cast<ogai::EngineErrorLog *>(data)->note(level == SD_LOG_ERROR, level == SD_LOG_WARN, text);
  }, &log);
  ggml_log_set(sd_ggml_log_callback, nullptr);

  standInForTheGpu();

  sd::Tensor<float> x({64, 64});
  for (auto &value : x.values()) value = 1.f;
  ggml_backend_t gpu = ggml_backend_metal_init();
  {
    Step step(gpu);
    const auto first = step.run(x);
    check(!first.empty() && std::abs(first.data()[0] - 2.f) < 1e-3f, "a step that worked gives its picture");
    check(log.takeRunFailure("") == "", "and no reason to fail");

    gpuReset = true;
    const auto last = step.run(x);
    gpuReset = false;
    check(last.empty(), "the last step, reset part way through, gives nothing to save");
    const std::string said = log.takeRunFailure("");
    check(said.find("graphics chip stopped") != std::string::npos && said.find("GPU Timeout") != std::string::npos,
          "and the reason is the GPU's");
    std::printf("     said: %s\n", said.c_str());
    check(step.run(x).empty(), "a backend that failed is not used again");
  }
  ggml_backend_free(gpu);

  gpu = ggml_backend_metal_init();
  {
    Step step(gpu);
    check(!step.run(x).empty(), "Try again, with a new backend, works");
  }
  ggml_backend_free(gpu);
  return failures != 0;
}
