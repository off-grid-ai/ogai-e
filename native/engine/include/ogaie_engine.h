// OGAI-E native engine: the llama.cpp run loop both native SDKs share. Swift calls it through a C target, Kotlin
// through JNI. The router (JS) decides which chip; this file loads the model there and reports where it ran.
#ifndef OGAIE_ENGINE_H
#define OGAIE_ENGINE_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct ogaie_model ogaie_model;

typedef struct {
  int32_t prompt_tokens;
  int32_t completion_tokens;
  double prefill_ms;
  double decode_ms;
} ogaie_stats;

/** Called with each piece of the answer. Return false to stop. */
typedef bool (*ogaie_piece_cb)(const char *piece, void *user);

/** Binds llama.cpp. Apple: links it, pass NULL. Android: the core library already loaded
 *  (librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so...), opened by name. Returns 0, or -1 with err filled. */
int ogaie_init(const char *core_library, char *err, int err_len);

/** The chips llama.cpp sees, as JSON: [{"name":"MTL0","type":"gpu","description":"Apple A19 Pro GPU"},...]. Free with ogaie_string_free. */
char *ogaie_devices_json(void);

/** Loads a GGUF on one chip: "metal", "opencl", "hexagon", "vulkan" or "cpu". backend_out gets llama.cpp's own name
 *  for the chip it loaded on ("MTL0", "GPUOpenCL", "HTP0", "CPU"). NULL with err filled when the chip can't take it. */
ogaie_model *ogaie_load(const char *path, const char *device, int32_t n_ctx, bool embeddings,
                        char *backend_out, int backend_len, char *err, int err_len);

/** One chat turn: roles[i]/contents[i] are the messages. Streams pieces to cb. Returns 0, or -1 with err filled;
 *  *output_started tells the router whether a fallback is still safe. */
int ogaie_chat(ogaie_model *model, const char *const *roles, const char *const *contents, int32_t n_messages,
               int32_t max_tokens, float temperature, ogaie_piece_cb cb, void *user, ogaie_stats *stats,
               bool *output_started, char *err, int err_len);

/** Embeds text into out (size n_out). Returns the vector length, or -1 with err filled. */
int ogaie_embed(ogaie_model *model, const char *text, float *out, int32_t n_out, char *err, int err_len);

void ogaie_free(ogaie_model *model);
void ogaie_string_free(char *s);

#ifdef __cplusplus
}
#endif

#endif
