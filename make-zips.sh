#!/usr/bin/env bash
# Zip every sample folder into dist/<name>.zip, ready for New project → Import an app.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf dist && mkdir dist
for d in */; do
  d="${d%/}"
  [ "$d" = dist ] && continue
  [ -f "$d/pycorner.json" ] || continue
  (cd "$d" && zip -qr "../dist/$d.zip" . -x '.*' '__pycache__/*' 'node_modules/*')
  echo "dist/$d.zip"
done
for d in templates/*/; do
  d="${d%/}"
  [ -f "$d/pycorner.json" ] || continue
  (cd "$d" && zip -qr "../../dist/template-$(basename "$d").zip" . -x '.*' 'tests/*')
  echo "dist/template-$(basename "$d").zip"
done
