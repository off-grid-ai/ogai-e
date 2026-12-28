// rnllama.framework keeps ggml's own symbols private (another ggml framework in the same app would clash) and
// exports rnllama:: wrappers instead. These C names let ogaie_engine.c list and pick chips on iOS.
#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif
#if defined(__APPLE__) && TARGET_OS_IOS
#include <rnllama/ggml-backend.h>
#include <cstddef>

namespace rnllama {
size_t backend_dev_count();
ggml_backend_dev_t backend_dev_get(size_t index);
const char *backend_dev_name(ggml_backend_dev_t dev);
enum ggml_backend_dev_type backend_dev_type(ggml_backend_dev_t dev);
const char *backend_dev_reg_name(ggml_backend_dev_t dev);
}  // namespace rnllama

extern "C" {
size_t ogaie_apple_dev_count(void) { return rnllama::backend_dev_count(); }
ggml_backend_dev_t ogaie_apple_dev_get(size_t i) { return rnllama::backend_dev_get(i); }
const char *ogaie_apple_dev_name(ggml_backend_dev_t d) { return rnllama::backend_dev_name(d); }
const char *ogaie_apple_dev_description(ggml_backend_dev_t d) {
  const char *reg = rnllama::backend_dev_reg_name(d);
  return reg ? reg : "";
}
enum ggml_backend_dev_type ogaie_apple_dev_type(ggml_backend_dev_t d) { return rnllama::backend_dev_type(d); }
}
#endif
