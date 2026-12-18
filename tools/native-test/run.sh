#!/usr/bin/env bash
# Builds the on-device AI engine (app/src/main/cpp) for this computer and tests it through the same
# Java class the app uses (LlmNative), with a tiny random-weight model. Needs: cmake, a C++ compiler,
# a JDK, Python 3 with numpy, Node.js. Downloads llama.cpp unless LLAMA_DIR points to a copy.
#   tools/native-test/run.sh            or   LLAMA_DIR=/path/to/llama.cpp tools/native-test/run.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="${WORK:-/tmp/dm-native-test}"
mkdir -p "$WORK"

cmake -S "$ROOT/app/src/main/cpp" -B "$WORK/build" -DCMAKE_BUILD_TYPE=Release ${LLAMA_DIR:+-DFETCHCONTENT_SOURCE_DIR_LLAMA="$LLAMA_DIR"}
cmake --build "$WORK/build" -j"$(nproc 2>/dev/null || echo 2)" --target dmllm
LLAMA_SRC="${LLAMA_DIR:-$WORK/build/_deps/llama-src}"

python3 -I "$HERE/make_tiny_model.py" "$LLAMA_SRC/gguf-py" "$LLAMA_SRC/models/ggml-vocab-qwen2.gguf" "$WORK/tiny-qwen2.gguf"
node "$HERE/gen_grammars.js" "$ROOT/web/src/js" "$WORK"
javac -d "$WORK/classes" "$ROOT/app/src/main/java/com/depositmanager/app/LlmNative.java" "$HERE/EngineTest.java"
LIBDIR="$(dirname "$(find "$WORK/build" -name 'libdmllm.so' | head -n 1)")"
LD_LIBRARY_PATH="$WORK/build/bin:$LIBDIR" java -Djava.library.path="$LIBDIR" -cp "$WORK/classes" EngineTest "$WORK/tiny-qwen2.gguf" "$WORK"
