#!/usr/bin/env bash
# Pack the stamped packages, then compile and run consumer/ against the tarballs' contents.
# README.md beside this file owns what that proves and what it does not.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=dist/consumer
rm -rf "$out"
for area in core auth assistant; do
  installed="$out/node_modules/@alexander-shamray/blueprint-$area"
  mkdir -p "$installed"
  npm pack "./dist/packages/$area" --pack-destination "$out" --silent
  tar -xzf "$out/alexander-shamray-blueprint-$area-"*.tgz -C "$installed" --strip-components=1
done
cp tools/packages/consumer/* "$out/"
node node_modules/typescript/bin/tsc -p "$out"
node "$out/consumer.js"
