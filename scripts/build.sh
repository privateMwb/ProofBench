#!/usr/bin/env bash
# Builds every .cpp under wasm/ into site/wasm/, keeping the folder layout:
#   wasm/hello.cpp               -> site/wasm/hello.js + hello.wasm
#   wasm/lrucache/lrucache.cpp   -> site/wasm/lrucache/lrucache.js + lrucache.wasm
# An optional wasm/<library>/build.conf adds library sources, a force-included header or exceptions.
# Usage: scripts/build.sh [filter]   (a filter such as 'jsonparser' builds only the matching wasm/**/*.cpp)
set -euo pipefail
cd "$(dirname "$0")/.."
FILTER="${1:-}"

command -v emcc >/dev/null || { echo "emcc not found. Activate emsdk first."; exit 1; }

WANT="$(tr -d '[:space:]' < .emscripten-version)"
HAVE="$(emcc --version | head -n1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1)"
[ "$WANT" = "$HAVE" ] || echo "warning: pinned Emscripten is $WANT but you have $HAVE"

# Every libs/<name>/include directory goes on the include path.
INC=()
for d in libs/*/include; do
  [ -d "$d" ] && INC+=("-I$d")
done

OUT=site/wasm
mkdir -p "$OUT"

while IFS= read -r src; do
  name="$(basename "$src" .cpp)"
  rel="$(dirname "${src#wasm/}")"   # "." for files directly under wasm/
  dest="$OUT"
  [ "$rel" = "." ] || dest="$OUT/$rel"
  mkdir -p "$dest"
  echo "building ${src#wasm/}"
  # Modules named *_verify inject exceptions, so they need C++ exceptions enabled.
  EXTRA=()
  case "$name" in *_verify) EXTRA+=(-fwasm-exceptions) ;; esac
  # A library folder may carry a build.conf (sources=, include=, exceptions=, flags=); see docs/ADDING_A_LIBRARY.md.
  SRCS=()
  if [ "$rel" != "." ] && [ -f "wasm/$rel/build.conf" ]; then
    while IFS='=' read -r key val; do
      case "$key" in
        sources) while IFS= read -r s; do SRCS+=("$s"); done < <(find "$val" -name '*.cpp' | LC_ALL=C sort) ;;
        include) EXTRA+=(-include "$val") ;;
        exceptions) [ "$val" = "true" ] && EXTRA+=(-fwasm-exceptions) ;;
        flags) read -r -a more <<< "$val"; EXTRA+=("${more[@]}") ;;
      esac
    done < <(grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' "wasm/$rel/build.conf")
  fi
  emcc "$src" ${SRCS[@]+"${SRCS[@]}"} -o "$dest/$name.js" \
    -std=c++23 -O2 -Wall -Wextra \
    ${INC[@]+"${INC[@]}"} ${EXTRA[@]+"${EXTRA[@]}"} \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sWASM_BIGINT=1 \
    -sEXPORT_NAME="create_${name}" \
    -sENVIRONMENT=web,worker,node \
    -sEXPORTED_RUNTIME_METHODS=ccall,cwrap \
    -sALLOW_MEMORY_GROWTH=1
done < <(find wasm -name '*.cpp' | LC_ALL=C sort | { if [ -n "$FILTER" ]; then grep -F -- "$FILTER" || true; else cat; fi; })
echo "done -> $OUT"
