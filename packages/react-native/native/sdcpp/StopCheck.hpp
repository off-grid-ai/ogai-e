#pragma once
// Lets Stop end a clip in the middle of a step. Pure (no ggml calls) so it can be tested on its own:
// native/sdcpp/tests/StopCheckTest.cpp.
#include <algorithm>
#include <atomic>
#include <chrono>

// The engine looked at Stop only between steps. A step of a phone clip takes 90 seconds or more, and 24 minutes
// at 121 frames on a OnePlus Nord 5 (28 Dec 2026), so a stopped clip kept the phone busy that long. The engine
// asks this before each operation whether to pause there (`ask`), and after a pause whether to go on. A clip
// halted this way fails its step, so no half-made step is saved for a resume.
//
// A pause waits for the GPU, so the work between two pauses is how long a stop takes. Counted in operations alone
// that was 60 to 95 seconds on a Nord 5 (2 Jan 2027): one operation there can take seconds. So the clock decides:
// after a long stretch the next one is shorter, and after short ones it grows back.
struct StopCheck {
  using Clock = double (*)();
  static double seconds() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
  }

  // Enough operations that the pauses cost no speed (see android-opencl-low-priority.patch).
  static constexpr int mostOperations = 32;
  // A stretch longer than this is too long to wait for a stop. Beside it, one more pause costs nothing.
  static constexpr double longestStretch = 2;

  const std::atomic_bool &cancelled;
  Clock now = seconds;
  int allowed = mostOperations;
  int operations = 0;
  double began = -1;

  bool operator()(bool ask) {
    if (ask) {
      if (began < 0) began = now();
      return cancelled.load() || ++operations >= allowed;
    }
    const double took = now() - began;
    if (took > longestStretch) allowed = std::max(1, int(operations * longestStretch / took));
    else if (took < longestStretch / 2) allowed = std::min(mostOperations, allowed * 2);
    operations = 0;
    began = -1;
    return !cancelled.load();
  }
};
