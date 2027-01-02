# Runs the picture and clip engine on a Mac's own GPU. Not part of `npm test`: it needs a Mac and builds the engine.
#   cmake -S native/sdcpp/metal-tests -B <build> -G Ninja -DSD_SOURCE=<source with the ios patches applied>
#   cmake --build <build> --target GpuFailureTest RuntimeRecoveryTest GpuJobsTest
#   <build>/GpuFailureTest && <build>/RuntimeRecoveryTest && <build>/GpuJobsTest
cmake_minimum_required(VERSION 3.24)
project(OgaiSdCppMetalTests LANGUAGES C CXX OBJC OBJCXX)
set(CMAKE_BUILD_TYPE Release CACHE STRING "")
set(SD_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SD_METAL ON CACHE BOOL "" FORCE)
set(SD_WEBP OFF CACHE BOOL "" FORCE)
set(SD_WEBM OFF CACHE BOOL "" FORCE)
set(GGML_METAL_EMBED_LIBRARY ON CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
add_subdirectory("${SD_SOURCE}" runtime)
# The iPhone includes the engine's header from its framework.
file(MAKE_DIRECTORY "${CMAKE_BINARY_DIR}/include/OgaiSdCpp")
file(CREATE_LINK "${SD_SOURCE}/include/stable-diffusion.h" "${CMAKE_BINARY_DIR}/include/OgaiSdCpp/stable-diffusion.h" SYMBOLIC)
foreach(test GpuFailureTest RuntimeRecoveryTest GpuJobsTest)
  add_executable(${test} ${test}.mm)
  target_compile_features(${test} PRIVATE cxx_std_17)
  target_include_directories(${test} PRIVATE "${SD_SOURCE}/src" "${SD_SOURCE}/include" "${CMAKE_BINARY_DIR}/include")
  target_link_libraries(${test} PRIVATE stable-diffusion "-framework Metal" "-framework Foundation")
endforeach()
