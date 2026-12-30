cmake_minimum_required(VERSION 3.22)
project(ogai LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 17)
set(OGAI_LINK_OPTIONS "-Wl,-z,max-page-size=16384")
# Reads the version of a Pixel's NPU driver (litert/TensorDriver.kt).
add_library(ogai_tensor SHARED tensor-driver.c)
target_link_libraries(ogai_tensor PRIVATE dl)
target_link_options(ogai_tensor PRIVATE ${OGAI_LINK_OPTIONS})
if(LLAMA_RN)
  # Tries a chip in a process of its own (probe/ProbeService.kt). It opens the engine the app already picked for this
  # phone at run time, so it links none and needs only the headers.
  add_library(ogai_probe SHARED probe.cpp)
  target_include_directories(ogai_probe PRIVATE "${LLAMA_RN}/vendor/llama.cpp/vendor" "${LLAMA_RN}/vendor/llama.cpp/include" "${LLAMA_RN}/vendor/llama.cpp/ggml/include" "${LLAMA_RN}/cpp")
  target_link_libraries(ogai_probe PRIVATE dl)
  target_link_options(ogai_probe PRIVATE ${OGAI_LINK_OPTIONS})
endif()
# Pictures and clips: stable-diffusion.cpp, built from source when the app asks for it (ogaiMedia). It needs a 64-bit phone.
if(OGAI_MEDIA AND CMAKE_SIZEOF_VOID_P EQUAL 8)
  add_subdirectory(sdcpp)
endif()
