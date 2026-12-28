// OGAI-E native engine: see ogaie_engine.h. One C file for iOS and Android.
// llama.cpp is reached through a table of function pointers: Apple links the symbols, Android looks them up in the
// core library the SDK picked for the phone's CPU (dotprod, i8mm, Hexagon + OpenCL), so one JNI library fits all.
#include "ogaie_engine.h"

#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif
// macOS has no llama.cpp slice in the xcframework: the engine builds for iOS and Android only.
#if !defined(__APPLE__) || TARGET_OS_IOS

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#if defined(__APPLE__)
#include <rnllama/llama.h>
#else
#include <dlfcn.h>
#include "llama.h"
#endif

#define OGAIE_API(X)                    \
  X(llama_backend_init)                 \
  X(llama_model_default_params)         \
  X(llama_context_default_params)       \
  X(llama_sampler_chain_default_params) \
  X(llama_model_load_from_file)         \
  X(llama_model_free)                   \
  X(llama_init_from_model)              \
  X(llama_free)                         \
  X(llama_model_get_vocab)              \
  X(llama_model_chat_template)          \
  X(llama_model_n_embd)                 \
  X(llama_chat_apply_template)          \
  X(llama_tokenize)                     \
  X(llama_token_to_piece)               \
  X(llama_vocab_is_eog)                 \
  X(llama_batch_get_one)                \
  X(llama_decode)                       \
  X(llama_get_memory)                   \
  X(llama_memory_clear)                 \
  X(llama_n_ctx)                        \
  X(llama_synchronize)                  \
  X(llama_get_embeddings_seq)           \
  X(llama_get_embeddings_ith)           \
  X(llama_sampler_chain_init)           \
  X(llama_sampler_chain_add)            \
  X(llama_sampler_init_greedy)          \
  X(llama_sampler_init_dist)            \
  X(llama_sampler_init_top_k)           \
  X(llama_sampler_init_top_p)           \
  X(llama_sampler_init_temp)            \
  X(llama_sampler_sample)               \
  X(llama_sampler_accept)               \
  X(llama_sampler_free)

#define OGAIE_GGML(X)              \
  X(ggml_backend_dev_count)        \
  X(ggml_backend_dev_get)          \
  X(ggml_backend_dev_name)         \
  X(ggml_backend_dev_description)  \
  X(ggml_backend_dev_type)

#if defined(__APPLE__)
size_t ogaie_apple_dev_count(void);
ggml_backend_dev_t ogaie_apple_dev_get(size_t i);
const char *ogaie_apple_dev_name(ggml_backend_dev_t d);
const char *ogaie_apple_dev_description(ggml_backend_dev_t d);
enum ggml_backend_dev_type ogaie_apple_dev_type(ggml_backend_dev_t d);
#endif

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

static struct {
#define OGAIE_FIELD(fn) __typeof__(&fn) fn;
  OGAIE_API(OGAIE_FIELD)
  OGAIE_GGML(OGAIE_FIELD)
#undef OGAIE_FIELD
} L;
static bool bound = false;

static void set_err(char *err, int len, const char *fmt, const char *arg) {
  if (err && len > 0) snprintf(err, (size_t)len, fmt, arg ? arg : "");
}

static double now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}

int ogaie_init(const char *core_library, char *err, int err_len) {
  if (bound) return 0;
#if defined(__APPLE__)
  (void)core_library;
#define OGAIE_BIND(fn) L.fn = &fn;
  OGAIE_API(OGAIE_BIND)
#undef OGAIE_BIND
  L.ggml_backend_dev_count = ogaie_apple_dev_count;
  L.ggml_backend_dev_get = ogaie_apple_dev_get;
  L.ggml_backend_dev_name = ogaie_apple_dev_name;
  L.ggml_backend_dev_description = ogaie_apple_dev_description;
  L.ggml_backend_dev_type = ogaie_apple_dev_type;
#else
  void *lib = dlopen(core_library, RTLD_NOW | RTLD_GLOBAL);
  if (!lib) {
    set_err(err, err_len, "could not open llama.cpp: %s", dlerror());
    return -1;
  }
#define OGAIE_BIND(fn)                                          \
  L.fn = (__typeof__(&fn))dlsym(lib, #fn);                      \
  if (!L.fn) {                                                  \
    set_err(err, err_len, "llama.cpp has no %s", #fn);          \
    return -1;                                                  \
  }
  OGAIE_API(OGAIE_BIND)
  OGAIE_GGML(OGAIE_BIND)
#undef OGAIE_BIND
#endif
  L.llama_backend_init();
  bound = true;
  return 0;
}

static const char *type_name(enum ggml_backend_dev_type t) {
  switch (t) {
    case GGML_BACKEND_DEVICE_TYPE_CPU: return "cpu";
    case GGML_BACKEND_DEVICE_TYPE_GPU: return "gpu";
    case GGML_BACKEND_DEVICE_TYPE_IGPU: return "igpu";
    case GGML_BACKEND_DEVICE_TYPE_ACCEL: return "accel";
    default: return "other";
  }
}

static void json_escape(char *out, size_t cap, const char *in) {
  size_t o = 0;
  for (; in && *in && o + 2 < cap; in++) {
    if (*in == '"' || *in == '\\') out[o++] = '\\';
    out[o++] = (*in == '\n' || *in == '\r' || *in == '\t') ? ' ' : *in;
  }
  out[o] = 0;
}

char *ogaie_devices_json(void) {
  if (!bound) return NULL;
  size_t cap = 4096;
  char *out = malloc(cap);
  size_t n = (size_t)snprintf(out, cap, "[");
  size_t count = L.ggml_backend_dev_count();
  for (size_t i = 0; i < count && n < cap - 512; i++) {
    ggml_backend_dev_t dev = L.ggml_backend_dev_get(i);
    char name[128], desc[256];
    json_escape(name, sizeof name, L.ggml_backend_dev_name(dev));
    json_escape(desc, sizeof desc, L.ggml_backend_dev_description(dev));
    n += (size_t)snprintf(out + n, cap - n, "%s{\"name\":\"%s\",\"type\":\"%s\",\"description\":\"%s\"}", i ? "," : "",
                          name, type_name(L.ggml_backend_dev_type(dev)), desc);
  }
  snprintf(out + n, cap - n, "]");
  return out;
}

void ogaie_string_free(char *s) { free(s); }

/** The llama.cpp device for a router device, by the name prefix each backend registers. */
static ggml_backend_dev_t find_device(const char *device) {
  const char *prefix = !strcmp(device, "metal") ? "MTL"
                       : !strcmp(device, "opencl") ? "GPUOpenCL"
                       : !strcmp(device, "hexagon") ? "HTP"
                       : !strcmp(device, "vulkan") ? "Vulkan"
                       : NULL;
  if (!prefix) return NULL;
  size_t count = L.ggml_backend_dev_count();
  for (size_t i = 0; i < count; i++) {
    ggml_backend_dev_t dev = L.ggml_backend_dev_get(i);
    const char *name = L.ggml_backend_dev_name(dev);
    if (name && !strncmp(name, prefix, strlen(prefix))) return dev;
  }
  return NULL;
}

struct ogaie_model {
  struct llama_model *model;
  struct llama_context *ctx;
  const struct llama_vocab *vocab;
  bool embeddings;
};

ogaie_model *ogaie_load(const char *path, const char *device, int32_t n_ctx, bool embeddings, char *backend_out,
                        int backend_len, char *err, int err_len) {
  if (!bound) {
    set_err(err, err_len, "%s", "ogaie_init was not called");
    return NULL;
  }
  struct llama_model_params mp = L.llama_model_default_params();
  ggml_backend_dev_t devs[2] = {NULL, NULL};
  const char *reported = "CPU";
  if (strcmp(device, "cpu") != 0) {
    devs[0] = find_device(device);
    if (!devs[0]) {
      set_err(err, err_len, "llama.cpp sees no %s device on this phone", device);
      return NULL;
    }
    reported = L.ggml_backend_dev_name(devs[0]);
    mp.n_gpu_layers = 999;
  } else {
    mp.n_gpu_layers = 0;
  }
  // An empty list keeps every layer on the CPU; a one-chip list pins the model to that chip.
  mp.devices = devs;
  struct llama_model *model = L.llama_model_load_from_file(path, mp);
  if (!model) {
    set_err(err, err_len, "llama.cpp could not load the model on %s", device);
    return NULL;
  }
  struct llama_context_params cp = L.llama_context_default_params();
  cp.n_ctx = (uint32_t)(n_ctx > 0 ? n_ctx : 4096);
  cp.n_batch = 512;
  cp.n_ubatch = 512;
  // On Adreno, flash attention ("auto" turns it on) reads a prompt about 8x slower than the plain path.
  if (strcmp(device, "opencl") == 0) cp.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_DISABLED;
  cp.embeddings = embeddings;
  if (embeddings) cp.pooling_type = LLAMA_POOLING_TYPE_MEAN;
  struct llama_context *ctx = L.llama_init_from_model(model, cp);
  if (!ctx) {
    L.llama_model_free(model);
    set_err(err, err_len, "llama.cpp could not make a context on %s", device);
    return NULL;
  }
  ogaie_model *m = calloc(1, sizeof *m);
  m->model = model;
  m->ctx = ctx;
  m->vocab = L.llama_model_get_vocab(model);
  m->embeddings = embeddings;
  if (backend_out && backend_len > 0) snprintf(backend_out, (size_t)backend_len, "%s", reported);
  return m;
}

static llama_token *tokenize(ogaie_model *m, const char *text, bool add_special, int32_t *n_out) {
  int32_t len = (int32_t)strlen(text);
  int32_t n = -L.llama_tokenize(m->vocab, text, len, NULL, 0, add_special, true);
  llama_token *tokens = malloc(sizeof(llama_token) * (size_t)(n > 0 ? n : 1));
  *n_out = L.llama_tokenize(m->vocab, text, len, tokens, n, add_special, true);
  return tokens;
}

int ogaie_chat(ogaie_model *m, const char *const *roles, const char *const *contents, int32_t n_messages,
               int32_t max_tokens, float temperature, ogaie_piece_cb cb, void *user, ogaie_stats *stats,
               bool *output_started, char *err, int err_len) {
  if (output_started) *output_started = false;
  llama_chat_message *msgs = malloc(sizeof(llama_chat_message) * (size_t)n_messages);
  size_t total = 0;
  for (int32_t i = 0; i < n_messages; i++) {
    msgs[i].role = roles[i];
    msgs[i].content = contents[i];
    total += strlen(contents[i]) + 64;
  }
  const char *tmpl = L.llama_model_chat_template(m->model, NULL);
  int32_t cap = (int32_t)(total * 2 + 1024);
  char *prompt = malloc((size_t)cap);
  int32_t len = L.llama_chat_apply_template(tmpl, msgs, (size_t)n_messages, true, prompt, cap);
  if (len > cap) {
    prompt = realloc(prompt, (size_t)len + 1);
    len = L.llama_chat_apply_template(tmpl, msgs, (size_t)n_messages, true, prompt, len + 1);
  }
  free(msgs);
  if (len < 0) {
    free(prompt);
    set_err(err, err_len, "%s", "the model has no chat template llama.cpp knows");
    return -1;
  }
  prompt[len] = 0;

  int32_t n_prompt = 0;
  llama_token *tokens = tokenize(m, prompt, true, &n_prompt);
  free(prompt);
  if (n_prompt <= 0 || (uint32_t)n_prompt >= L.llama_n_ctx(m->ctx)) {
    free(tokens);
    set_err(err, err_len, "%s", "the prompt does not fit the context");
    return -1;
  }
  L.llama_memory_clear(L.llama_get_memory(m->ctx), true);

  struct llama_sampler *smpl = L.llama_sampler_chain_init(L.llama_sampler_chain_default_params());
  if (temperature <= 0) {
    L.llama_sampler_chain_add(smpl, L.llama_sampler_init_greedy());
  } else {
    L.llama_sampler_chain_add(smpl, L.llama_sampler_init_top_k(40));
    L.llama_sampler_chain_add(smpl, L.llama_sampler_init_top_p(0.95f, 1));
    L.llama_sampler_chain_add(smpl, L.llama_sampler_init_temp(temperature));
    L.llama_sampler_chain_add(smpl, L.llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
  }

  double t0 = now_ms();
  int rc = 0;
  // Prompt in batch-sized pieces.
  for (int32_t i = 0; i < n_prompt; i += 512) {
    int32_t n = n_prompt - i < 512 ? n_prompt - i : 512;
    if (L.llama_decode(m->ctx, L.llama_batch_get_one(tokens + i, n)) != 0) {
      set_err(err, err_len, "%s", "llama.cpp failed reading the prompt");
      rc = -1;
      break;
    }
  }
  // GPU work is queued: wait for it, or the prompt time would land in the first answer token.
  L.llama_synchronize(m->ctx);
  double t1 = now_ms();
  int32_t generated = 0;
  char piece[256];
  while (rc == 0 && generated < max_tokens) {
    llama_token tok = L.llama_sampler_sample(smpl, m->ctx, -1);
    if (L.llama_vocab_is_eog(m->vocab, tok)) break;
    int32_t n = L.llama_token_to_piece(m->vocab, tok, piece, sizeof piece - 1, 0, false);
    if (n < 0) n = 0;
    piece[n] = 0;
    generated++;
    if (n > 0) {
      if (output_started) *output_started = true;
      if (cb && !cb(piece, user)) break;
    }
    if (L.llama_decode(m->ctx, L.llama_batch_get_one(&tok, 1)) != 0) {
      set_err(err, err_len, "%s", "llama.cpp failed writing the answer");
      rc = -1;
      break;
    }
    if ((uint32_t)(n_prompt + generated) >= L.llama_n_ctx(m->ctx)) break;
  }
  double t2 = now_ms();
  L.llama_sampler_free(smpl);
  free(tokens);
  if (stats) {
    stats->prompt_tokens = n_prompt;
    stats->completion_tokens = generated;
    stats->prefill_ms = t1 - t0;
    stats->decode_ms = t2 - t1;
  }
  return rc;
}

int ogaie_embed(ogaie_model *m, const char *text, float *out, int32_t n_out, char *err, int err_len) {
  if (!m->embeddings) {
    set_err(err, err_len, "%s", "the model was loaded for chat, not embeddings");
    return -1;
  }
  int32_t n = 0;
  llama_token *tokens = tokenize(m, text, true, &n);
  L.llama_memory_clear(L.llama_get_memory(m->ctx), true);
  int rc = L.llama_decode(m->ctx, L.llama_batch_get_one(tokens, n));
  free(tokens);
  if (rc != 0) {
    set_err(err, err_len, "%s", "llama.cpp failed reading the text");
    return -1;
  }
  const float *emb = L.llama_get_embeddings_seq(m->ctx, 0);
  if (!emb) emb = L.llama_get_embeddings_ith(m->ctx, -1);
  if (!emb) {
    set_err(err, err_len, "%s", "the model gave no embedding");
    return -1;
  }
  int32_t dim = L.llama_model_n_embd(m->model);
  int32_t copy = dim < n_out ? dim : n_out;
  memcpy(out, emb, sizeof(float) * (size_t)copy);
  return dim;
}

void ogaie_free(ogaie_model *m) {
  if (!m) return;
  L.llama_free(m->ctx);
  L.llama_model_free(m->model);
  free(m);
}

#pragma clang diagnostic pop

#endif
