#!/usr/bin/env bash
# Package dist/ into release/spotifoo-next.zip with the spotifoo-next/ folder prefix.
#
# Usage:
#   bash scripts/package-template.sh              # Typecheck, build dist/, and create ZIP
#   bash scripts/package-template.sh --pack-only  # Verify pre-built dist/ and create ZIP
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BIN="$ROOT/node_modules/.bin"
PACK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --pack-only) PACK_ONLY=1 ;;
    *)
      echo "ERROR: Unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if [ "$PACK_ONLY" -eq 0 ]; then
  echo "Building production bundle..."
  if [ -x "$BIN/tsc" ] && [ -x "$BIN/vite" ]; then
    "$BIN/tsc" --noEmit
    "$BIN/vite" build --logLevel warn
  else
    npx tsc --noEmit
    npx vite build --logLevel warn
  fi
else
  if [ ! -f "dist/index.html" ] || [ ! -d "dist/assets" ]; then
    echo "ERROR: --pack-only requires a pre-built dist/ directory (missing dist/index.html or dist/assets/)." >&2
    exit 1
  fi
  if [ -n "${SPOTIFOO_RELEASE_TAG:-}" ]; then
    python3 - "${SPOTIFOO_RELEASE_TAG}" <<'PY'
import glob, json, sys
tag = sys.argv[1]
needle = json.dumps(tag)
js_files = sorted(glob.glob("dist/assets/*.js"))
if not js_files or not any(needle in open(p, encoding="utf-8", errors="ignore").read() for p in js_files):
    print(f"ERROR: dist/assets/*.js does not contain expected SPOTIFOO_RELEASE_TAG={tag}", file=sys.stderr)
    sys.exit(1)
PY
  fi
fi

cp LICENSE dist/LICENSE

mkdir -p release

python3 - <<'PY'
import os, zipfile

dist_dir = "dist"
out_zip = "release/spotifoo-next.zip"
tmp_zip = "release/spotifoo-next.zip.tmp"
with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for base, _, files in os.walk(dist_dir):
        for fn in sorted(files):
            full = os.path.join(base, fn)
            rel = os.path.relpath(full, dist_dir)
            zf.write(full, os.path.join("spotifoo-next", rel))
os.replace(tmp_zip, out_zip)
print(f"Created {out_zip} ({os.path.getsize(out_zip)} bytes)")
PY
