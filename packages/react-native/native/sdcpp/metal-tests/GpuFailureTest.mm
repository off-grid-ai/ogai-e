// When iOS resets the GPU in a clip's last step, that step must fail. Metal accepts the work and tells of the failure
// only after it was waited for, so the engine once passed the half-drawn step on as a finished one.
// The real engine and the real Metal backend run here. Only Metal's answer is made up: no GPU is hung.
#import <Metal/Metal.h>
#import <objc/runtime.h>
#include <atomic>
#include <cstdio>

#include "../EngineErrorLog.hpp"
#include "core/ggml_runner.h"
#include "core/util.h"
#include "ggml-metal.h"
#include "stable-diffusion.h"

// While on, every graph handed to the GPU is accepted and then fails. Work handed over before keeps its real answer.
static std::atomic<bool> gpuReset{false};
static char broken;
static IMP realBuffer, realStatus, realError;
static id bufferMade(id self, SEL cmd) {
  id made = ((id (*)(id, SEL))realBuffer)(self, cmd);
  if (gpuReset) objc_setAssociatedObject(made, &broken, @YES, OBJC_ASSOCIATION_RETAIN);
  return made;
}
static MTLCommandBufferStatus statusSaid(id self, SEL cmd) {
  return objc_getAssociatedObject(self, &broken) ? MTLCommandBufferStatusError : ((MTLCommandBufferStatus (*)(id, SEL))realStatus)(self, cmd);
}
static NSError *errorSaid(id self, SEL cmd) {
  if (!objc_getAssociatedObject(self, &broken)) return ((NSError * (*)(id, SEL)) realError)(self, cmd);
  return [NSError errorWithDomain:MTLCommandBufferErrorDomain code:MTLCommandBufferErrorTimeout userInfo:@{
    NSLocalizedDescriptionKey : @"Caused GPU Timeout Error (00000002:kIOGPUCommandBufferCallbackErrorTimeout)"
  }];
}

struct Step : GGMLRunner {
  using GGMLRunner::GGMLRunner;
  std::string get_desc() override { return "step"; }
  /** Doubles x, in enough operations to fill more than one command buffer. */
  sd::Tensor<float> run(const sd::Tensor<float> &x) {
    return take_or_empty(compute([&] {
      ggml_cgraph *graph = new_graph_custom(1024);
      ggml_tensor *in = make_input(x), *out = in;
      for (int i = 0; i < 100; ++i) out = ggml_add(compute_ctx, out, ggml_scale(compute_ctx, in, 0.01f));
      ggml_build_forward_expand(graph, out);
      return graph;
    }, 1));
  }
};

static int failures = 0;
static void check(bool right, const char *what) {
  std::printf("%s %s\n", right ? "ok  " : "FAIL", what);
  failures += !right;
}

int main() {
  ogai::EngineErrorLog log;
  sd_set_log_callback([](sd_log_level_t level, const char *text, void *data) {
    if (level == SD_LOG_ERROR) std::printf("     log: %s", text);
    static_cast<ogai::EngineErrorLog *>(data)->note(level == SD_LOG_ERROR, level == SD_LOG_WARN, text);
  }, &log);
  ggml_log_set(sd_ggml_log_callback, nullptr);

  id<MTLCommandQueue> queue = [MTLCreateSystemDefaultDevice() newCommandQueue];
  Class buffer = object_getClass([queue commandBuffer]);
  const auto stand = [](Class type, SEL name, IMP with, IMP *real) {
    Method method = class_getInstanceMethod(type, name);
    *real = method_getImplementation(method);
    class_replaceMethod(type, name, with, method_getTypeEncoding(method));
  };
  // ggml makes its graphs' buffers this way, and only those.
  stand(object_getClass(queue), @selector(commandBufferWithUnretainedReferences), (IMP)bufferMade, &realBuffer);
  stand(buffer, @selector(status), (IMP)statusSaid, &realStatus);
  stand(buffer, @selector(error), (IMP)errorSaid, &realError);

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
