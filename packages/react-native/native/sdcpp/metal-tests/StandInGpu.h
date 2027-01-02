// Metal's answer, made up: a GPU that resets when told to, without hanging a real one. And one step of real work.
#pragma once
#import <Metal/Metal.h>
#import <objc/runtime.h>
#include <atomic>
#include <cstdio>

#include "core/ggml_runner.h"
#include "core/util.h"
#include "ggml-metal.h"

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

static void standInForTheGpu() {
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
}

static int failures = 0;
static void check(bool right, const char *what) {
  std::printf("%s %s\n", right ? "ok  " : "FAIL", what);
  failures += !right;
}
