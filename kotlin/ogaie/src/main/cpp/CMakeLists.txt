# libogaie.so: the shared OGAI-E engine (native/engine) and the router's JS engine (QuickJS-ng) behind JNI.
# llama.cpp itself is not linked: ogaie_engine.c opens the core library the SDK picked for this phone.
cmake_minimum_required(VERSION 3.22)
project(ogaie C CXX)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

include(FetchContent)
FetchContent_Declare(quickjs
  GIT_REPOSITORY https://github.com/quickjs-ng/quickjs.git
  GIT_TAG v0.10.1
  GIT_SHALLOW TRUE)
set(QJS_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(QJS_BUILD_CLI_STATIC OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(quickjs)

set(ENGINE ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native/engine)
add_library(ogaie SHARED ogaie_jni.cpp ${ENGINE}/ogaie_engine.c)
target_include_directories(ogaie PRIVATE ${ENGINE}/include ${LLAMA_HEADERS})
target_link_libraries(ogaie PRIVATE qjs log dl)
target_compile_options(ogaie PRIVATE -O2 -fvisibility=hidden)
target_link_options(ogaie PRIVATE -Wl,--gc-sections -Wl,-z,max-page-size=16384)
