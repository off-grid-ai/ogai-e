#pragma once
// stable-diffusion.cpp says why a load or a clip failed only in its log: it returns nothing. The bindings pass
// each log line here, and a failed load names the file it could not read, or else the last error. A failed clip
// says when the GPU stopped.
#include <cctype>
#include <cstring>
#include <mutex>
#include <regex>
#include <string>

namespace ogai {

inline const std::regex &allocationFailurePattern() {
  static const std::regex pattern("alloc|out of memory|\\bOOM\\b", std::regex::icase);
  return pattern;
}

/**
 * The engine's own lines on memory: what it found free, what it keeps on the GPU, and what it streams in pieces.
 * A release phone's log has these and nothing else of the engine's, so a slow clip can be explained from it. Never
 * a line that mentions the prompt: it can carry its words.
 */
inline bool isMemoryLine(const char *text) {
  if (!text || std::strstr(text, "prompt")) return false;
  for (const char *part : {
         " --- backend_fit.cpp:", " --- ggml_graph_cut.cpp:",  // the plan: devices, budgets, each part's place
         "cannot make enough memory available", "model manager memory on",
         "executing segment 1/",  // once per pass: "1/9" says it is streamed in nine pieces
       })
    if (std::strstr(text, part)) return true;
  return false;
}

class EngineErrorLog {
  std::mutex mutex;
  std::string lastError;
  // Kept apart: sd.cpp can log a vaguer error after the allocation that caused it.
  std::string allocationError;
  std::string unreadableFile;
  std::string gpuError;
public:
  /** Lines that mention the prompt are dropped: they can carry its words. */
  void note(bool error, bool warning, const char *text) {
    if ((!error && !warning) || !text || std::strstr(text, "prompt")) return;
    std::string line(text);
    // sd.cpp ends each line with its source location ("--- diffusion_engine.cpp:972"): not for people.
    const auto location = line.find(" --- ");
    if (location != std::string::npos) line.resize(location);
    while (!line.empty() && std::isspace(static_cast<unsigned char>(line.back()))) line.pop_back();
    if (line.empty()) return;
    // "loading diffusion model from '<path>' failed": the file is named, so the person knows which one.
    static const std::regex fileFailed("^loading .+ from '(?:.*[/\\\\])?([^/\\\\']+)' failed$");
    std::smatch match;
    std::lock_guard<std::mutex> guard(mutex);
    if (std::regex_match(line, match, fileFailed)) unreadableFile = match[1];
    else if (error) {
      lastError = line.substr(0, 300);
      // ios-gpu-failure.patch writes this line. The errors after it only say what could not go on.
      static const std::string stopped(" stopped part way through: ");
      const auto reason = lastError.find(stopped);
      if (gpuError.empty() && reason != std::string::npos) gpuError = lastError.substr(reason + stopped.size());
      // Quoted text is a path or a name (a file can be called "alloc..."), never the engine's diagnosis.
      static const std::regex quoted("'[^']*'");
      if (std::regex_search(std::regex_replace(lastError, quoted, "''"), allocationFailurePattern()))
        allocationError = lastError;
    }
  }
  void clear() {
    std::lock_guard<std::mutex> guard(mutex);
    lastError.clear();
    allocationError.clear();
    unreadableFile.clear();
    gpuError.clear();
  }
  /** Whether the GPU stopped since the last clear(). Its backend then refuses all work until it is made again. */
  bool gpuStopped() {
    std::lock_guard<std::mutex> guard(mutex);
    return !gpuError.empty();
  }
  /** What a failed clip says: that the GPU stopped and why, or else `otherwise`. */
  std::string takeRunFailure(const std::string &otherwise) {
    std::lock_guard<std::mutex> guard(mutex);
    const std::string reason = gpuError;
    gpuError.clear();
    return reason.empty() ? otherwise : "The graphics chip stopped part way through, so the video was not made. (" + reason + ")";
  }
  /** What a failed load says, then forget it so the next load starts clean. */
  std::string takeLoadFailure() {
    std::lock_guard<std::mutex> guard(mutex);
    std::string message;
    if (!allocationError.empty())
      message = "Not enough free memory to load the video model pack. Close other apps, then try again. (" + allocationError + ")";
    else if (!unreadableFile.empty())
      message = "The video model pack has a file that cannot be read: " + unreadableFile +
        ". Delete the model, then download it again.";
    else if (!lastError.empty())
      message = "Could not load the video model pack: " + lastError;
    else
      message = "Could not load the video model pack.";
    lastError.clear();
    allocationError.clear();
    unreadableFile.clear();
    return message;
  }
};

} // namespace ogai
