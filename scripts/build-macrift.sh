#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root=$PWD
cmake=${CMAKE:-cmake}
if ! command -v "$cmake" >/dev/null 2>&1 && [ -x build/tools/cmake/data/bin/cmake ]; then
  cmake="$root/build/tools/cmake/data/bin/cmake"
fi
scripts/fetch-deps.sh --cv1
build_dir=build/native
if [ "${1:-}" = --release ]; then
  build_dir=build/macrift-release/native
  set -- -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DMETALVR_BUILD_TESTS=OFF -DMETALVR_BASALT_LIBRARY_DIR=
else
  set --
fi
"$cmake" -S . -B "$build_dir" -DMETALVR_WITH_ALVR=OFF -DMETALVR_WITH_LIBSURVIVE=OFF \
  -DMETALVR_WITH_RIFT_TRACKING=ON -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 "$@"
"$cmake" --build "$build_dir" --parallel 8
