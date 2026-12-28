// Loads the real assets/ogai-router.js in QuickJS-ng, the way ogaie_jni.cpp does, and checks two things the phone
// depends on: the bundle exposes plan, ranOn and engines on OGAIRouter, and a call from a second thread works
// (QuickJS measures its stack per thread; Kotlin calls from coroutine threads). Run: kotlin/scripts/router-host-test.sh
#include "quickjs.h"
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static JSRuntime *rt;
static JSContext *ctx;
static JSValue router;
static int failed;
static const char *PLAN =
    "{\"facts\":{\"os\":\"android\",\"vendor\":\"qualcomm\",\"hexagon\":true,\"opencl\":true},"
    "\"runtimes\":[\"llama.cpp\"],\"request\":{\"type\":\"chat\",\"model\":\"qwen\"}}";

static void call(const char *where, const char *fn, const char *arg, const char *expect) {
  JS_UpdateStackTop(rt);  // what jsCall does
  JSValue f = JS_GetPropertyStr(ctx, router, fn);
  if (!JS_IsFunction(ctx, f)) {
    printf("FAIL %s: OGAIRouter.%s is not a function\n", where, fn);
    failed = 1;
    return;
  }
  JSValue a = JS_NewString(ctx, arg);
  JSValue r = JS_Call(ctx, f, router, 1, &a);
  if (JS_IsException(r)) {
    JSValue e = JS_GetException(ctx);
    printf("FAIL %s: %s threw %s\n", where, fn, JS_ToCString(ctx, e));
    failed = 1;
    return;
  }
  const char *out = JS_ToCString(ctx, r);
  if (!out || !strstr(out, expect)) {
    printf("FAIL %s: %s returned %.200s\n", where, fn, out ? out : "(null)");
    failed = 1;
    return;
  }
  printf("ok   %s: %s\n", where, fn);
}

static void *other_thread(void *unused) {
  (void)unused;
  call("second thread", "plan", PLAN, "\"steps\"");
  return NULL;
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  FILE *f = fopen(argv[1], "rb");
  if (!f) return 2;
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  rewind(f);
  char *src = malloc(n + 32);
  if (fread(src, 1, n, f) != (size_t)n) return 2;
  fclose(f);
  strcpy(src + n, "\n;OGAIRouter;");  // the same suffix ogaie_jni.cpp appends
  rt = JS_NewRuntime();
  ctx = JS_NewContext(rt);
  router = JS_Eval(ctx, src, strlen(src), "ogai-router.js", JS_EVAL_TYPE_GLOBAL);
  if (!JS_IsObject(router)) {
    printf("FAIL the bundle did not leave OGAIRouter as its result\n");
    return 1;
  }
  call("main thread", "plan", PLAN, "\"steps\"");
  call("main thread", "engines", "{\"facts\":{\"os\":\"android\"},\"runtimes\":[\"llama.cpp\"]}", "\"capabilities\"");
  call("main thread", "ranOn",
       "{\"facts\":{\"os\":\"android\",\"vendor\":\"qualcomm\",\"hexagon\":true,\"opencl\":true},"
       "\"runtimes\":[\"llama.cpp\"],\"type\":\"chat\",\"planned\":{\"runtime\":\"llama.cpp\",\"device\":\"opencl\"},"
       "\"ran\":{\"runtime\":\"llama.cpp\",\"device\":\"opencl\",\"backend\":\"GPUOpenCL\"},\"tried\":[]}",
       "\"device\"");
  pthread_t t;
  pthread_create(&t, NULL, other_thread, NULL);
  pthread_join(t, NULL);
  return failed;
}
