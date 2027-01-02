// A model that will not open says why: stable-diffusion.cpp returns nothing, and tells the reason only in its log.
#include "../EngineErrorLog.hpp"
#include <cstdio>
#include <string>

static int failures = 0;
static void expect(ogai::EngineErrorLog &log, const std::string &wanted, const char *what) {
  const std::string said = log.takeLoadFailure();
  if (said != wanted) { std::printf("FAIL %s\n  said %s\n", what, said.c_str()); ++failures; }
  // One load's reason never leaks into the next.
  if (log.takeLoadFailure() != "Could not load the video model pack.") { std::printf("FAIL %s: it leaked\n", what); ++failures; }
}

static void memoryLine(bool wanted, const char *line) {
  if (ogai::isMemoryLine(line) != wanted) { std::printf("FAIL %s the phone's log: %s", wanted ? "missing from" : "kept out of", line); ++failures; }
}

int main() {
  // A slow clip is explained from a release phone's log: where each part runs, and whether it is streamed.
  memoryLine(true, "    GPUOpenCL    QUALCOMM Adreno(TM) 735          free   5800 MiB, budget   5796 MiB --- backend_fit.cpp:337\n");
  memoryLine(true, "    DiT          params   2900 MiB, compute reserve  1024 MiB -> compute GPUOpenCL, params disk --- backend_fit.cpp:357\n");
  memoryLine(true, "wan executing segment 1/9: blocks.0 --- execution_engine.cpp:753\n");
  memoryLine(false, "wan executing segment 2/9: blocks.1 --- execution_engine.cpp:753\n");
  memoryLine(false, "loading diffusion model from '/video-models/wan/wan-Q4_K_S.gguf' --- diffusion_engine.cpp:740\n");
  memoryLine(false, "prompt: a fox, cannot make enough memory available --- backend_fit.cpp:1\n");
  memoryLine(false, nullptr);

  ogai::EngineErrorLog log;
  const auto debug = [&](const char *line) { log.note(false, false, line); };
  const auto warn = [&](const char *line) { log.note(false, true, line); };
  const auto error = [&](const char *line) { log.note(true, false, line); };
  const std::string unreadable = "The video model pack has a file that cannot be read: wan-Q4_K_S.gguf. Delete the model, then download it again.";
  const std::string noMemory = "Not enough free memory to load the video model pack. Close other apps, then try again. "
                               "(ggml_vulkan: Device memory allocation of size 3221225472 failed.)";

  // What a OnePlus logged for a pack with a damaged file (3 November 2026).
  debug("loading diffusion model from '/video-models/wan/wan-Q4_K_S.gguf' --- diffusion_engine.cpp:740\n");
  warn("loading diffusion model from '/video-models/wan/wan-Q4_K_S.gguf' failed --- diffusion_engine.cpp:765\n");
  error("get sd version from file failed: '' --- diffusion_engine.cpp:972\n");
  expect(log, unreadable, "the file it could not read is named");

  error("load tensors from model loader failed --- diffusion_engine.cpp:1012\n");
  expect(log, "Could not load the video model pack: load tensors from model loader failed", "the last error, without its source line");

  warn("loading diffusion model from '/video-models/wan/wan-Q4_K_S.gguf' failed\n");
  error("ggml_vulkan: Device memory allocation of size 3221225472 failed.\n");
  expect(log, noMemory, "out of memory says so, and what to do");

  error("ggml_vulkan: Device memory allocation of size 3221225472 failed.\n");
  error("read tensor data failed: too less memory for conversion\n");
  expect(log, noMemory, "a vaguer error after it does not hide it");

  error("failed to open '/models/allocator-test/wan-Q4_K_S.gguf' with GGUFReader\n");
  warn("loading diffusion model from '/models/allocator-test/wan-Q4_K_S.gguf' failed\n");
  expect(log, unreadable, "a file name with alloc in it is not a memory failure");

  error("ggml_vulkan: Device memory allocation of size 3221225472 failed.\n");
  log.clear(); // The next chip's turn.
  warn("loading diffusion model from '/video-models/wan/wan-Q4_K_S.gguf' failed\n");
  expect(log, unreadable, "what the last chip hit, not an earlier one");

  debug("auto-fit: diffusion model on Vulkan0\n");
  error("prompt \"a baby boy playing in the garden\" too long\n");
  expect(log, "Could not load the video model pack.", "a line with the person's words is never kept");

  // What an iPhone logged when iOS reset its GPU in a clip's last step (2 January 2027), and the errors that follow.
  const auto clip = [&](const std::string &wanted, const char *what) {
    const std::string said = log.takeRunFailure("The video engine produced no frames.");
    if (said != wanted) { std::printf("FAIL %s\n  said %s\n", what, said.c_str()); ++failures; }
  };
  log.clear();
  error("ggml_metal_synchronize: error: command buffer 0 failed with status 5\n");
  error("error: Caused GPU Timeout Error (00000002:kIOGPUCommandBufferCallbackErrorTimeout)\n");
  error("MTL0 stopped part way through: Caused GPU Timeout Error (00000002:kIOGPUCommandBufferCallbackErrorTimeout) --- compute_workspace.cpp:261\n");
  error("wan compute failed: GGML status: error (operation failed) --- execution_engine.cpp:481\n");
  error("Diffusion model sampling failed --- diffusion_engine.cpp:2952\n");
  clip("The graphics chip stopped part way through, so the video was not made. "
       "(Caused GPU Timeout Error (00000002:kIOGPUCommandBufferCallbackErrorTimeout))", "a GPU reset is named");
  clip("The video engine produced no frames.", "one clip's reset never leaks into the next");
  error("Diffusion model sampling failed --- diffusion_engine.cpp:2952\n");
  clip("The video engine produced no frames.", "without a reset it stays as it was");

  if (failures) return 1;
  std::printf("EngineErrorLogTest: all passed\n");
  return 0;
}
