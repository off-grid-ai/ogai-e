# stable-diffusion.cpp, for pictures and clips. native/sdcpp/build/prepare.sh downloads and patches it first.
# Ninja runs cores + 2 compiles at once, and the runtime's largest files take gigabytes each with debug info: on a
# 4-core, 16 GB machine that runs out of memory. OGAI_NATIVE_JOBS caps compiles; unset, nothing changes.
if(DEFINED ENV{OGAI_NATIVE_JOBS})
  set_property(GLOBAL APPEND PROPERTY JOB_POOLS
    ogai_compile=$ENV{OGAI_NATIVE_JOBS} ogai_link=1)
  set(CMAKE_JOB_POOL_COMPILE ogai_compile)
  set(CMAKE_JOB_POOL_LINK ogai_link)
endif()
set(OGAI_NATIVE "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native/sdcpp")
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_C_VISIBILITY_PRESET hidden)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(SD_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SD_BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(SD_BUILD_SHARED_GGML_LIB OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
# The runtime's own CPU code is for every phone; the faster copy is ggml-cpu-dotprod below.
set(GGML_CPU_ARM_ARCH "" CACHE STRING "" FORCE)
set(SD_WEBP OFF CACHE BOOL "" FORCE)
set(SD_WEBM OFF CACHE BOOL "" FORCE)
set(SD_METAL OFF CACHE BOOL "" FORCE)
set(SD_VULKAN ON CACHE BOOL "" FORCE)
set(SD_SOURCE "${OGAI_SDCPP_BUILD_DIR}/source")
set(GGML_HEXAGON ON CACHE BOOL "" FORCE)
set(OFFGRID_VIDEO_HEXAGON_CMAKE "${OGAI_NATIVE}/build/hexagon-prebuilt.cmake")
if(ANDROID_ABI STREQUAL "arm64-v8a")
  # Adreno GPU through Qualcomm's OpenCL backend. It links opencl-loader.c, which finds the
  # phone's own libOpenCL.so at run time (uses-native-library in the manifest), so the engine still
  # loads on a phone with none. prepare.sh fetches the headers.
  add_library(ogai_opencl STATIC opencl-loader.c)
  target_link_libraries(ogai_opencl PRIVATE dl)
  set(GGML_OPENCL ON CACHE BOOL "" FORCE)
  set(OpenCL_INCLUDE_DIR "${OGAI_SDCPP_BUILD_DIR}/vulkan-header-prefix/include" CACHE PATH "" FORCE)
  set(OpenCL_LIBRARY ogai_opencl CACHE STRING "" FORCE)
endif()
if(NOT EXISTS "${SD_SOURCE}/CMakeLists.txt")
  message(FATAL_ERROR "Run native/sdcpp/build/prepare.sh --android first.")
endif()
set(SPIRV-Headers_DIR "${SD_SOURCE}/../vulkan-header-prefix/share/cmake/SPIRV-Headers")
set(Vulkan_INCLUDE_DIR "${SD_SOURCE}/../vulkan-header-prefix/include" CACHE PATH "Pinned Vulkan headers" FORCE)
string(TOLOWER "${CMAKE_HOST_SYSTEM_NAME}" VIDEO_HOST_OS)
# The NDK shader compiler can be too old for the pinned runtime. Use the host
# shaderc installation, or an explicit -DVulkan_GLSLC_EXECUTABLE path.
find_program(Vulkan_GLSLC_EXECUTABLE NAMES glslc glslc.exe
  HINTS "${SD_SOURCE}/../shaderc/bin" NO_CMAKE_FIND_ROOT_PATH REQUIRED)
if(CMAKE_HOST_SYSTEM_NAME STREQUAL "Darwin")
  # The NDK prepends its compiler directory even for host-program discovery.
  # Its clang cannot compile against the current macOS SDK. Use Xcode's host
  # toolchain for the shader generator; model libraries still use the NDK.
  execute_process(COMMAND xcrun --sdk macosx --find clang
    OUTPUT_VARIABLE VIDEO_HOST_CC OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
  execute_process(COMMAND xcrun --sdk macosx --find clang++
    OUTPUT_VARIABLE VIDEO_HOST_CXX OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
else()
  find_program(VIDEO_HOST_CC NAMES clang gcc cl NO_CMAKE_FIND_ROOT_PATH REQUIRED)
  find_program(VIDEO_HOST_CXX NAMES clang++ g++ cl NO_CMAKE_FIND_ROOT_PATH REQUIRED)
endif()
set(GGML_VULKAN_SHADERS_GEN_TOOLCHAIN "${CMAKE_BINARY_DIR}/video-host-toolchain.cmake")
file(WRITE "${GGML_VULKAN_SHADERS_GEN_TOOLCHAIN}"
  "set(CMAKE_C_COMPILER \"${VIDEO_HOST_CC}\")\nset(CMAKE_CXX_COMPILER \"${VIDEO_HOST_CXX}\")\nset(CMAKE_MAKE_PROGRAM \"${CMAKE_MAKE_PROGRAM}\" CACHE FILEPATH \"Host build tool\" FORCE)\n")
add_subdirectory("${SD_SOURCE}" runtime)
# Keep model execution representative in debug apps. Unoptimized tensor kernels
# make CPU conditioning take minutes even though the app remains responsive.
foreach(VIDEO_RUNTIME_TARGET stable-diffusion ggml-base ggml-cpu ggml-vulkan ggml-hexagon ggml-opencl)
  if(TARGET ${VIDEO_RUNTIME_TARGET})
    target_compile_options(${VIDEO_RUNTIME_TARGET} PRIVATE $<$<CONFIG:Debug>:-O3>)
  endif()
endforeach()
set(OGAI_SDCPP_LINK_OPTIONS "-Wl,--exclude-libs,ALL" "-Wl,-z,max-page-size=16384")
function(ogai_sdcpp_engine NAME)
  add_library(${NAME} SHARED sdcpp-jni.cpp)
  target_include_directories(${NAME} PRIVATE "${SD_SOURCE}/include" "${OGAI_NATIVE}")
  # What comes first wins over the same symbols in the runtime's own archives.
  target_link_libraries(${NAME} PRIVATE ${ARGN} stable-diffusion android log)
  target_link_options(${NAME} PRIVATE ${OGAI_SDCPP_LINK_OPTIONS})
endfunction()
if(ANDROID_ABI STREQUAL "arm64-v8a")
  # Two engines, and SdCppLibrary.kt loads the one this phone's processor can run. ogai_sdcpp computes with
  # the dot-product and half-float instructions; a processor without them (Cortex-A53, A73) stops the app on the
  # first one, so it gets ogai_sdcpp_compat. The GPU shaders and the tokenizers' word lists are most of the
  # size, so both share one copy.
  set_target_properties(ggml-vulkan PROPERTIES CXX_VISIBILITY_PRESET default)
  add_library(ogai_sdcpp_data SHARED "${SD_SOURCE}/src/tokenizers/vocab/vocab.cpp")
  set_target_properties(ogai_sdcpp_data PROPERTIES CXX_VISIBILITY_PRESET default)
  add_dependencies(ogai_sdcpp_data ggml-vulkan)
  target_link_libraries(ogai_sdcpp_data PRIVATE "$<FILTER:$<TARGET_OBJECTS:ggml-vulkan>,INCLUDE,[.]comp[.]cpp[.]o$>")
  target_link_options(ogai_sdcpp_data PRIVATE "-Wl,-z,max-page-size=16384")

  get_target_property(CPU_SOURCE_DIR ggml-cpu SOURCE_DIR)
  get_target_property(CPU_SOURCES ggml-cpu SOURCES)
  list(TRANSFORM CPU_SOURCES PREPEND "${CPU_SOURCE_DIR}/" REGEX "^[^/]")
  add_library(ggml-cpu-dotprod STATIC ${CPU_SOURCES})
  target_include_directories(ggml-cpu-dotprod PRIVATE $<TARGET_PROPERTY:ggml-cpu,INCLUDE_DIRECTORIES>)
  target_compile_definitions(ggml-cpu-dotprod PRIVATE $<TARGET_PROPERTY:ggml-cpu,COMPILE_DEFINITIONS>)
  target_compile_features(ggml-cpu-dotprod PRIVATE c_std_11 cxx_std_17)
  # Without OpenMP's compile flag the runtime still builds, and computes on one core.
  find_package(OpenMP REQUIRED)
  target_link_libraries(ggml-cpu-dotprod PRIVATE OpenMP::OpenMP_C OpenMP::OpenMP_CXX)
  target_compile_options(ggml-cpu-dotprod PRIVATE -march=armv8.2-a+dotprod+fp16 $<$<CONFIG:Debug>:-O3>)
  ogai_sdcpp_engine(ogai_sdcpp "-Wl,--whole-archive" ggml-cpu-dotprod "-Wl,--no-whole-archive" ogai_sdcpp_data)
  ogai_sdcpp_engine(ogai_sdcpp_compat ogai_sdcpp_data)
else()
  ogai_sdcpp_engine(ogai_sdcpp)
endif()
