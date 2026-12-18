# On-device AI engine for Deposit Manager: llama.cpp (pinned release) + its mtmd image reader + a small JNI wrapper.
#
# The llama.cpp source is downloaded once at build time from GitHub (the cloud build has internet).
# To build against a local copy instead, pass -DFETCHCONTENT_SOURCE_DIR_LLAMA=/path/to/llama.cpp.

cmake_minimum_required(VERSION 3.22.1)
project(dmllm C CXX)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

# ---- llama.cpp options (only the library and its "common" helpers; no tools, server, tests or network)
set(BUILD_SHARED_LIBS ON CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON ON CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_APP OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_UI OFF CACHE BOOL "" FORCE)
set(LLAMA_OPENSSL OFF CACHE BOOL "" FORCE)
set(LLAMA_SUBPROCESS OFF CACHE BOOL "" FORCE)
set(LLAMA_LLGUIDANCE OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_MTMD ON CACHE BOOL "" FORCE)     # image reading (vision add-on files)
set(MTMD_VIDEO OFF CACHE BOOL "" FORCE)
set(LLAMA_ALL_WARNINGS OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE OFF CACHE BOOL "" FORCE)

if(ANDROID)
    # One build that runs well on every arm64 phone: the CPU backend is built in several variants
    # (plain NEON, dot-product, i8mm, SVE...) and the best one for the phone is picked at run time.
    # The variants are separate .so files, so the APK extracts native libraries (see build.gradle).
    set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
    set(GGML_BACKEND_DL ON CACHE BOOL "" FORCE)
    set(GGML_CPU_ALL_VARIANTS ON CACHE BOOL "" FORCE)
    set(GGML_CPU_KLEIDIAI OFF CACHE BOOL "" FORCE)
    # 16 KB page alignment, required by Android 15+ phones that use 16 KB memory pages.
    set(CMAKE_SHARED_LINKER_FLAGS "${CMAKE_SHARED_LINKER_FLAGS} -Wl,-z,max-page-size=16384")
    set(CMAKE_MODULE_LINKER_FLAGS "${CMAKE_MODULE_LINKER_FLAGS} -Wl,-z,max-page-size=16384")
endif()

include(FetchContent)
FetchContent_Declare(
    llama
    GIT_REPOSITORY https://github.com/ggml-org/llama.cpp.git
    GIT_TAG        b13465
    GIT_SHALLOW    TRUE
    GIT_PROGRESS   TRUE
)
FetchContent_MakeAvailable(llama)

add_library(dmllm SHARED dm_llm.cpp)
target_link_libraries(dmllm PRIVATE llama llama-common mtmd)
if(ANDROID)
    target_link_libraries(dmllm PRIVATE android log)
    target_link_options(dmllm PRIVATE "-Wl,--gc-sections")
else()
    find_package(JNI REQUIRED)
    target_include_directories(dmllm PRIVATE ${JNI_INCLUDE_DIRS})
endif()
