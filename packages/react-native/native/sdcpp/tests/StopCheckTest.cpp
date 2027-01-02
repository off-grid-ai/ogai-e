// g++ -std=c++17 -o /tmp/t native/sdcpp/tests/StopCheckTest.cpp && /tmp/t
#include "../StopCheck.hpp"
#include <cstdio>

static int failures = 0;
static void expect(bool ok, const char *what) {
  if (!ok) { std::printf("FAIL %s\n", what); ++failures; }
}

static double clockNow = 0;
static double fakeClock() { return clockNow; }

struct Ran { int computed = 0, pauses = 0; double stopTook = 0; };

// Runs a graph the way ggml_backend_sched does with an eval callback: it picks a stretch of operations, computes them,
// waits for the GPU, and asks whether to go on. Stop is pressed while operation `stopAt` runs.
static Ran run(StopCheck &check, std::atomic_bool &cancelled, int operations, int stopAt, double (*cost)(int)) {
  Ran ran;
  double pressed = -1;
  for (int i = 0; i < operations; ++i) {
    const int from = i;
    bool pause = check(true);
    while (!pause && i < operations - 1) { ++i; pause = check(true); }
    for (int op = from; op <= i; ++op) {
      if (op == stopAt) { pressed = clockNow; cancelled.store(true); }
      clockNow += cost(op);
    }
    ran.computed = i + 1;
    if (!pause) continue;
    ++ran.pauses;
    if (!check(false)) break;
  }
  if (pressed >= 0) ran.stopTook = clockNow - pressed;
  return ran;
}

static double fast(int) { return 0.01; }
// A slow phone: 44 minutes a clip, 4 steps of 2,500 operations. One operation in ten is a big multiplication.
static double slow(int op) { return op % 10 == 0 ? 2.5 : 0.01; }

int main() {
  const int never = 1 << 30;
  {
    std::atomic_bool cancelled{false};
    StopCheck check{cancelled, fakeClock};
    const Ran ran = run(check, cancelled, 2500, never, fast);
    expect(ran.computed == 2500, "a clip nobody stops runs every operation");
    expect(ran.pauses <= 2500 / StopCheck::mostOperations + 1, "a fast GPU keeps its long stretches");
  }
  {
    std::atomic_bool cancelled{false};
    StopCheck check{cancelled, fakeClock};
    const Ran ran = run(check, cancelled, 2500, 1000, fast);
    expect(ran.computed > 1000 && ran.computed <= 1000 + StopCheck::mostOperations, "a stop lands within a few operations");
  }
  for (int stopAt = 1000; stopAt < 1040; ++stopAt) {
    std::atomic_bool cancelled{false};
    StopCheck check{cancelled, fakeClock};
    const Ran ran = run(check, cancelled, 2500, stopAt, slow);
    expect(ran.stopTook <= 6, "a stop on a slow phone lands within seconds");
  }
  {
    std::atomic_bool cancelled{false};
    StopCheck check{cancelled, fakeClock};
    run(check, cancelled, 200, never, slow);
    const Ran ran = run(check, cancelled, 2500, never, fast);
    expect(ran.pauses < 2500 / StopCheck::mostOperations + 10, "the stretches grow back once the work is fast again");
  }
  {
    std::atomic_bool cancelled{true};
    StopCheck check{cancelled, fakeClock};
    expect(run(check, cancelled, 2500, never, fast).computed == 1, "a clip that is already stopped does not run on");
  }
  if (failures) return 1;
  std::printf("StopCheckTest: all passed\n");
  return 0;
}
