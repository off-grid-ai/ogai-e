// JNI for OGAI-E on Android: the shared engine (native/engine/ogaie_engine.c) and QuickJS-ng for the router bundle.
#include <jni.h>
#include <android/log.h>
#include <string>
#include <vector>

#include "ogaie_engine.h"
#include "quickjs.h"

#define JNI(ret, name) extern "C" JNIEXPORT __attribute__((visibility("default"))) ret JNICALL Java_co_getoffgridai_ogaie_Native_##name

namespace {

std::string str(JNIEnv *env, jstring s) {
  if (!s) return {};
  const char *c = env->GetStringUTFChars(s, nullptr);
  std::string out(c);
  env->ReleaseStringUTFChars(s, c);
  return out;
}

void throwState(JNIEnv *env, const std::string &message) {
  env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), message.c_str());
}

/** A loaded model and llama.cpp's own name for the chip it loaded on. */
struct Loaded {
  ogaie_model *model;
  std::string backend;
};

struct Sink {
  JNIEnv *env;
  jobject sink;
  jmethodID onBytes;
};

bool onPiece(const char *piece, void *user) {
  auto *s = static_cast<Sink *>(user);
  jsize n = (jsize)strlen(piece);
  jbyteArray bytes = s->env->NewByteArray(n);
  s->env->SetByteArrayRegion(bytes, 0, n, reinterpret_cast<const jbyte *>(piece));
  jboolean go = s->env->CallBooleanMethod(s->sink, s->onBytes, bytes);
  s->env->DeleteLocalRef(bytes);
  if (s->env->ExceptionCheck()) return false;
  return go;
}

struct Js {
  JSRuntime *rt;
  JSContext *ctx;
  JSValue router;
};

std::string jsError(JSContext *ctx) {
  JSValue e = JS_GetException(ctx);
  const char *c = JS_ToCString(ctx, e);
  std::string out = c ? c : "unknown JS error";
  if (c) JS_FreeCString(ctx, c);
  JS_FreeValue(ctx, e);
  return out;
}

}  // namespace

JNI(jstring, init)(JNIEnv *env, jclass, jstring core) {
  char err[512] = {0};
  if (ogaie_init(str(env, core).c_str(), err, sizeof err) != 0) return env->NewStringUTF(err);
  return nullptr;
}

JNI(jstring, devices)(JNIEnv *env, jclass) {
  char *json = ogaie_devices_json();
  jstring out = env->NewStringUTF(json ? json : "[]");
  ogaie_string_free(json);
  return out;
}

JNI(jlong, load)(JNIEnv *env, jclass, jstring path, jstring device, jint nCtx, jboolean embeddings) {
  char backend[64] = {0};
  char err[512] = {0};
  ogaie_model *m = ogaie_load(str(env, path).c_str(), str(env, device).c_str(), nCtx, embeddings, backend, sizeof backend, err, sizeof err);
  if (!m) {
    throwState(env, err);
    return 0;
  }
  return reinterpret_cast<jlong>(new Loaded{m, backend});
}

JNI(jstring, backend)(JNIEnv *env, jclass, jlong handle) {
  return env->NewStringUTF(reinterpret_cast<Loaded *>(handle)->backend.c_str());
}

/** Returns [rc, outputStarted, promptTokens, completionTokens, prefillMs, decodeMs]; the error goes to sink.onError. */
JNI(jdoubleArray, chat)(JNIEnv *env, jclass, jlong handle, jobjectArray roles, jobjectArray contents, jint maxTokens, jfloat temperature, jobject sink) {
  jsize n = env->GetArrayLength(roles);
  std::vector<std::string> r(n), c(n);
  std::vector<const char *> rp(n), cp(n);
  for (jsize i = 0; i < n; i++) {
    r[i] = str(env, (jstring)env->GetObjectArrayElement(roles, i));
    c[i] = str(env, (jstring)env->GetObjectArrayElement(contents, i));
    rp[i] = r[i].c_str();
    cp[i] = c[i].c_str();
  }
  jclass cls = env->GetObjectClass(sink);
  Sink s{env, sink, env->GetMethodID(cls, "onBytes", "([B)Z")};
  ogaie_stats stats{};
  bool started = false;
  char err[512] = {0};
  int rc = ogaie_chat(reinterpret_cast<Loaded *>(handle)->model, rp.data(), cp.data(), n, maxTokens, temperature, onPiece, &s,
                      &stats, &started, err, sizeof err);
  if (env->ExceptionCheck()) return nullptr;
  if (rc != 0) {
    jmethodID onError = env->GetMethodID(cls, "onError", "(Ljava/lang/String;)V");
    env->CallVoidMethod(sink, onError, env->NewStringUTF(err));
  }
  double out[6] = {(double)rc, started ? 1.0 : 0.0, (double)stats.prompt_tokens, (double)stats.completion_tokens, stats.prefill_ms, stats.decode_ms};
  jdoubleArray arr = env->NewDoubleArray(6);
  env->SetDoubleArrayRegion(arr, 0, 6, out);
  return arr;
}

JNI(jfloatArray, embed)(JNIEnv *env, jclass, jlong handle, jstring text) {
  std::vector<float> out(8192);
  char err[512] = {0};
  int dim = ogaie_embed(reinterpret_cast<Loaded *>(handle)->model, str(env, text).c_str(), out.data(), (int32_t)out.size(), err, sizeof err);
  if (dim <= 0) {
    throwState(env, err);
    return nullptr;
  }
  jfloatArray arr = env->NewFloatArray(dim);
  env->SetFloatArrayRegion(arr, 0, dim, out.data());
  return arr;
}

JNI(void, free)(JNIEnv *, jclass, jlong handle) {
  auto *l = reinterpret_cast<Loaded *>(handle);
  if (!l) return;
  ogaie_free(l->model);
  delete l;
}

// ─── Router (QuickJS-ng) ─────────────────────────────────────────────────────

JNI(jlong, jsNew)(JNIEnv *env, jclass, jstring source) {
  std::string code = str(env, source) + "\n;OGAIRouter;";
  auto *js = new Js{};
  js->rt = JS_NewRuntime();
  js->ctx = JS_NewContext(js->rt);
  JS_UpdateStackTop(js->rt);
  js->router = JS_Eval(js->ctx, code.c_str(), code.size(), "ogai-router.js", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(js->router)) {
    std::string e = jsError(js->ctx);
    JS_FreeContext(js->ctx);
    JS_FreeRuntime(js->rt);
    delete js;
    throwState(env, "router: " + e);
    return 0;
  }
  return reinterpret_cast<jlong>(js);
}

JNI(jstring, jsCall)(JNIEnv *env, jclass, jlong handle, jstring fn, jstring json) {
  auto *js = reinterpret_cast<Js *>(handle);
  std::string name = str(env, fn), arg = str(env, json);
  // QuickJS measures its stack from the thread that made the runtime. Calls come from whichever coroutine thread
  // Kotlin is on, so re-anchor first, or every call off that thread fails its stack check.
  JS_UpdateStackTop(js->rt);
  JSValue f = JS_GetPropertyStr(js->ctx, js->router, name.c_str());
  if (!JS_IsFunction(js->ctx, f)) {
    std::string e = JS_IsException(f) ? jsError(js->ctx) : name + " is not in the router bundle";
    JS_FreeValue(js->ctx, f);
    throwState(env, "router: " + e);
    return nullptr;
  }
  JSValue a = JS_NewStringLen(js->ctx, arg.c_str(), arg.size());
  JSValue r = JS_Call(js->ctx, f, js->router, 1, &a);
  JS_FreeValue(js->ctx, a);
  JS_FreeValue(js->ctx, f);
  if (JS_IsException(r)) {
    throwState(env, "router: " + jsError(js->ctx));
    return nullptr;
  }
  const char *c = JS_ToCString(js->ctx, r);
  jstring out = env->NewStringUTF(c ? c : "");
  if (c) JS_FreeCString(js->ctx, c);
  JS_FreeValue(js->ctx, r);
  return out;
}

JNI(void, jsFree)(JNIEnv *, jclass, jlong handle) {
  auto *js = reinterpret_cast<Js *>(handle);
  if (!js) return;
  JS_FreeValue(js->ctx, js->router);
  JS_FreeContext(js->ctx);
  JS_FreeRuntime(js->rt);
  delete js;
}
