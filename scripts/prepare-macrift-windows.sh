#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
release=0.2.5
name="metalvr-$release-macos-arm64"
archive="build/research/$name.tar.gz"
hash=0c832c8bd97b2cd4bdd4437d27b88f7b59ca88a2c27e5d53e4bddfff138cc13c
mkdir -p build/research build/macrift-pc/bin build/macrift-pc/lib/metalvr
if [ ! -f "$archive" ]; then
  curl -fL --retry 2 "https://github.com/metalsharp/MetalVR/releases/download/v$release/$name.tar.gz" -o "$archive.tmp"
  mv "$archive.tmp" "$archive"
fi
printf '%s  %s\n' "$hash" "$archive" | shasum -a 256 -c -
tar -xf "$archive" -C build/research "$name/lib/metalvr/x86_64-windows" "$name/lib/metalvr/steamvr" \
  "$name/lib/metalvr/OpenComposite" "$name/lib/metalvr/LICENSE" "$name/lib/metalvr/LICENSE.OpenHMD" \
  "$name/lib/metalvr/VERSION"
cp -R build/research/"$name"/lib/metalvr/. build/macrift-pc/lib/metalvr/
sed 's|^CONF=\$MS/metalvr .*|CONF=${MACRIFT_PC_CONFIG:-$MS/metalvr}|' scripts/metalsharp/metalvr > build/macrift-pc/bin/metalvr
chmod +x build/macrift-pc/bin/metalvr
