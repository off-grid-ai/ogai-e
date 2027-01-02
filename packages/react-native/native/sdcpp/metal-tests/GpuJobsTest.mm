// A clip's step goes to the GPU in many short jobs: the same answer, in about the same time, and no long job.
#import <Metal/Metal.h>
#import <objc/runtime.h>
#include <algorithm>
#include <cstdio>
#include <mutex>
#include <vector>

#include "core/ggml_extend_backend.h"
#include "ggml-alloc.h"
#include "ggml-metal.h"

static std::mutex guard;
static std::vector<double> jobs;
static IMP realBuffer;
static id bufferMade(id self, SEL cmd) {
  id<MTLCommandBuffer> made = ((id (*)(id, SEL))realBuffer)(self, cmd);
  [made addCompletedHandler:^(id<MTLCommandBuffer> done) {
    std::lock_guard<std::mutex> hold(guard);
    jobs.push_back(done.GPUEndTime - done.GPUStartTime);
  }];
  return made;
}

struct Run { std::vector<float> answer; double longest, total, wall; size_t count; };

/** A step like a clip's: 1,200 operations, most of the time in large multiplications. */
static Run step(ggml_backend_t backend) {
  ggml_context *ctx = ggml_init({ggml_tensor_overhead() * 1500 + ggml_graph_overhead_custom(1500, false), nullptr, true});
  ggml_tensor *weight = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, 1536, 1536), *in = ggml_new_tensor_2d(ctx, GGML_TYPE_F32, 1536, 1536), *out = in;
  for (int i = 0; i < 400; ++i) out = ggml_add(ctx, ggml_scale(ctx, ggml_mul_mat(ctx, weight, out), 0.02f), in);
  ggml_cgraph *graph = ggml_new_graph_custom(ctx, 1500, false);
  ggml_build_forward_expand(graph, out);
  ggml_backend_buffer_t memory = ggml_backend_alloc_ctx_tensors(ctx, backend);
  std::vector<float> values(1536 * 1536);
  for (size_t i = 0; i < values.size(); ++i) values[i] = float((i * 7919) % 1000) / 1000 - 0.5f;
  ggml_backend_tensor_set(weight, values.data(), 0, ggml_nbytes(weight));
  ggml_backend_tensor_set(in, values.data(), 0, ggml_nbytes(in));
  { std::lock_guard<std::mutex> hold(guard); jobs.clear(); }
  const int64_t began = ggml_time_us();
  ggml_backend_graph_compute(backend, graph);
  Run run{std::vector<float>(values.size()), 0, 0, (ggml_time_us() - began) / 1e6, 0};
  ggml_backend_tensor_get(out, run.answer.data(), 0, ggml_nbytes(out));
  [NSThread sleepForTimeInterval:0.1];
  std::lock_guard<std::mutex> hold(guard);
  for (double took : jobs) { run.longest = std::max(run.longest, took); run.total += took; }
  run.count = jobs.size();
  ggml_backend_buffer_free(memory);
  ggml_free(ctx);
  return run;
}

static int failures = 0;
static void check(bool ok, const char *what) { printf("%s %s\n", ok ? "ok  " : "FAIL", what); failures += !ok; }

int main() {
  @autoreleasepool {
    Class queue = object_getClass([MTLCreateSystemDefaultDevice() newCommandQueue]);
    Method method = class_getInstanceMethod(queue, @selector(commandBufferWithUnretainedReferences));
    realBuffer = method_getImplementation(method);
    class_replaceMethod(queue, @selector(commandBufferWithUnretainedReferences), (IMP)bufferMade, method_getTypeEncoding(method));
    ggml_backend_t backend = ggml_backend_metal_init();
    step(backend);  // compiles the kernels
    const Run whole = step(backend);
    sd_backend_split_work(backend, 32);
    const Run split = step(backend);
    for (const Run *run : {&whole, &split})
      printf("     %zu jobs, longest %.0f ms, on the GPU %.2f s, in all %.2f s\n", run->count, run->longest * 1000, run->total, run->wall);
    check(whole.count == 2, "a picture's step stays two jobs");
    check(split.count > 15, "a clip's step is many jobs");
    check(split.longest < whole.longest / 8, "the longest job is less than an eighth of what it was");
    check(split.answer == whole.answer, "the answer is the same, number for number");
    check(split.wall < whole.wall * 1.1, "and it takes no more than a tenth longer");
    ggml_backend_free(backend);
  }
  return failures != 0;
}
