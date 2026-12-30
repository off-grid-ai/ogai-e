cmake_minimum_required(VERSION 3.22)
project(ogai LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
# Tries a chip in a process of its own (probe/ProbeService.kt). It opens the engine the app already picked for this
# phone at run time, so it links none and needs only the headers.
add_library(ogai_probe SHARED probe.cpp)
target_include_directories(ogai_probe PRIVATE "${LLAMA_RN}/vendor/llama.cpp/vendor" "${LLAMA_RN}/vendor/llama.cpp/include" "${LLAMA_RN}/vendor/llama.cpp/ggml/include" "${LLAMA_RN}/cpp")
target_link_libraries(ogai_probe PRIVATE dl)
target_link_options(ogai_probe PRIVATE "-Wl,-z,max-page-size=16384")
