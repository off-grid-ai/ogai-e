// After iOS resets the GPU, the next clip and the next picture must work, on the GPU again. A Metal backend that failed
// once refuses all work, so an engine that outlives the reset would fail every picture after it.
// The real VideoRuntime and the real Metal backend run here. The models are stand-ins: each step is real GPU work.
#include "StandInGpu.h"
#include "core/ggml_extend_backend.h"
#include <OgaiSdCpp/stable-diffusion.h>

static int enginesHeld = 0;
struct StandInModel {
  ggml_backend_t chip;
  Step *step;
};
static StandInModel *model(sd_ctx_t *context) { return reinterpret_cast<StandInModel *>(context); }
static sd_ctx_t *loadModel(const sd_ctx_params_t *params) {
  const bool cpu = params->backend && std::string(params->backend) == "cpu";
  auto chip = cpu ? sd_backend_cpu_init() : ggml_backend_metal_init();
  ++enginesHeld;
  return reinterpret_cast<sd_ctx_t *>(new StandInModel{chip, new Step(chip)});
}
static void freeModel(sd_ctx_t *context) {
  delete model(context)->step;
  ggml_backend_free(model(context)->chip);
  delete model(context);
  --enginesHeld;
}
static bool worked(sd_ctx_t *context) {
  sd::Tensor<float> x({64, 64});
  for (auto &value : x.values()) value = 1.f;
  return !model(context)->step->run(x).empty();
}
static uint8_t pixels[64 * 64 * 3];
static sd_image_t frame{64, 64, 3, pixels};
static bool drawPicture(sd_ctx_t *context, const sd_img_gen_params_t *, sd_image_generation_result_t **result) {
  if (!worked(context)) return false;
  *result = static_cast<sd_image_generation_result_t *>(calloc(1, sizeof(sd_image_generation_result_t)));
  (*result)->count = 1;
  (*result)->items = static_cast<decltype((*result)->items)>(calloc(1, sizeof(*(*result)->items)));
  (*result)->items[0].image = frame;
  return true;
}
static bool makeClip(sd_ctx_t *context, const sd_vid_gen_params_t *, sd_video_generation_result_t **result) {
  if (!worked(context)) return false;
  *result = static_cast<sd_video_generation_result_t *>(calloc(1, sizeof(sd_video_generation_result_t)));
  (*result)->frames = &frame;
  (*result)->frame_count = 1;
  return true;
}
static void freePicture(sd_image_generation_result_t *result) {
  if (result) free(result->items);
  free(result);
}
static void freeClip(sd_video_generation_result_t *result) { free(result); }
static void stopModel(sd_ctx_t *, sd_cancel_mode_t) {}
static scheduler_t usualScheduler(const sd_ctx_t *, sample_method_t) { return DISCRETE_SCHEDULER; }

#define new_sd_ctx loadModel
#define free_sd_ctx freeModel
#define generate_image drawPicture
#define generate_video makeClip
#define free_sd_image_generation_result freePicture
#define free_sd_video_generation_result freeClip
#define sd_cancel_generation stopModel
#define sd_get_default_scheduler usualScheduler
#include "../VideoRuntime.hpp"

int main() {
  for (size_t i = 0; i < sizeof pixels; ++i) pixels[i] = static_cast<uint8_t>(i);
  standInForTheGpu();
  ogai::VideoRuntime runtime;
  sd_set_log_callback([](sd_log_level_t level, const char *text, void *data) {
    static_cast<ogai::VideoRuntime *>(data)->engineErrors.note(level == SD_LOG_ERROR, level == SD_LOG_WARN, text);
  }, &runtime);
  ggml_log_set(sd_ggml_log_callback, nullptr);
  ogai::VideoRequest request{};
  request.width = request.height = 64; request.frames = 1; request.fps = 24; request.steps = 1; request.threads = 1;

  // A clip: what it said when it failed, or "" once it was saved.
  const auto clip = [&] {
    bool saved = false;
    try {
      runtime.run(request, [](int, int) {}, [&](sd_image_t *, int, int) { saved = true; }, [](const char *) {},
                  [](int, int) {}, [](const sd_image_t &) {});
    } catch (const std::exception &error) { return (saved ? "SAVED, then: " : "") + std::string(error.what()); }
    return std::string(saved ? "" : "nothing saved");
  };
  // A picture: the chip that made it, or what it said when it failed.
  const auto picture = [&] {
    try { runtime.image(request, [](int, int) {}, [](const sd_image_t &) {}); }
    catch (const std::exception &error) { return std::string(error.what()); }
    return runtime.imageDevice();
  };

  check(clip() == "", "a clip is made");
  gpuReset = true;
  const std::string said = clip();
  gpuReset = false;
  check(said.rfind("The graphics chip stopped", 0) == 0, "a clip whose GPU is reset is not saved, and says why");
  check(enginesHeld == 0, "and its engine is gone");
  check(clip() == "", "Try again, in the same app, works");

  runtime.loadImage(request, "/model");
  check(picture() == "metal", "a picture is made on the GPU");
  gpuReset = true;
  check(picture() == "cpu", "a picture whose GPU is reset is finished on the processor");
  gpuReset = false;
  check(picture() == "metal", "and the next one is made on the GPU again");
  check(enginesHeld == 1, "one picture engine is held, never two");
  runtime.unloadImage();
  check(enginesHeld == 0 && picture() == "Image model is unloaded.", "an unloaded model stays unloaded");
  return failures != 0;
}
