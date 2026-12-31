#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BIN="$ROOT/node_modules/.bin"

echo "[1/9] Shell script syntax check"
bash -n scripts/check.sh scripts/package-template.sh .githooks/pre-push

echo "[2/9] TypeScript strict check"
"$BIN/tsc" --noEmit

echo "[3/9] Unit & invariant tests (Vitest)"
"$BIN/vitest" run

echo "[4/9] Production Vite build"
"$BIN/vite" build --logLevel warn

echo "[5/9] Font asset boundary check (dist/fonts)"
python3 - <<'PY'
import os, re, sys
txt = open("src/domain/fonts.ts").read()
files = sorted(set(re.findall(r"'([a-z0-9-]+\.css)'", txt)))
if not files:
    print("FAIL: No font CSS files declared in src/domain/fonts.ts", file=sys.stderr)
    sys.exit(1)
missing = [f for f in files if not os.path.isfile(os.path.join("dist", "fonts", f))]
if missing:
    print(f"FAIL: Missing built font CSS files: {missing}", file=sys.stderr)
    sys.exit(1)
missing_woff = []
for f in files:
    css = open(os.path.join("dist", "fonts", f)).read()
    for woff in re.findall(r'url\("([^"]+\.woff2)"\)', css):
        if not os.path.isfile(os.path.join("dist", "fonts", woff)):
            missing_woff.append(f"{f} -> {woff}")
if missing_woff:
    print(f"FAIL: Missing built woff2 files: {missing_woff}", file=sys.stderr)
    sys.exit(1)
dist_css = sorted(f for f in os.listdir(os.path.join("dist", "fonts")) if f.endswith(".css"))
orphans = sorted(set(dist_css) - set(files))
if orphans:
    print(f"FAIL: Unused orphan font stylesheets in dist/fonts/: {orphans}", file=sys.stderr)
    sys.exit(1)
print(f"OK: {len(files)} curated font stylesheets and all woff2 assets verified in dist/fonts/")
PY

echo "[6/9] Scale stability invariant (zero window resize or popover drift on zoom)"
python3 - <<'PY'
import re, sys

app_src = open("src/App.tsx", encoding="utf-8").read()
if "windowResizeForZoom(" in app_src:
    print("FAIL: src/App.tsx must not resize/move the OS window on scale changes", file=sys.stderr)
    sys.exit(1)
m = re.search(r"windowSetMinSize[\s\S]{0,240}\[([^\]]+)\]", app_src)
if not m or re.search(r"\b(metrics|uiScale|fontScale|density|sidebar\w*)\b", m.group(1)):
    print("FAIL: windowSetMinSize effect must be scale-invariant", file=sys.stderr)
    sys.exit(1)
css_src = open("src/ui/styles.css", encoding="utf-8").read()
pop_m = re.search(r"\.sf-scale-popover\s*\{[^}]*\}", css_src)
card_m = re.search(r"\.sf-scale-popover-card\s*\{[^}]*\}", css_src)
if not pop_m or "position: fixed" not in pop_m.group(0) or "position-area" in pop_m.group(0):
    print("FAIL: .sf-scale-popover must use position: fixed (never anchor to shifting TopBar)", file=sys.stderr)
    sys.exit(1)
if not card_m or re.search(r"\brem\b", card_m.group(0)):
    print("FAIL: .sf-scale-popover-card must use fixed px geometry (no rem units)", file=sys.stderr)
    sys.exit(1)
print("OK: Scale stability invariants verified")
PY

echo "[7/9] Global tooltip coherence & zero-raw-title drift-prevention check"
python3 - <<'PY'
import glob, os, re, sys

files = sorted(glob.glob(os.path.join("src", "**", "*.tsx"), recursive=True))
violations = []
total_buttons = 0
total_html = 0

for path in files:
    txt = open(path, encoding="utf-8").read()
    for m in re.finditer(r"<([a-z][a-z0-9-]*)\b", txt):
        tag_name = m.group(1)
        start = m.start()
        prev = txt[max(0, start - 24) : start]
        if re.search(r"[A-Za-z0-9_$\]\)]\s*$", prev):
            continue
        line_no = txt.count("\n", 0, start) + 1
        i = m.end()
        depth = 0
        in_str = None
        while i < len(txt):
            ch = txt[i]
            if in_str:
                if ch == "\\":
                    i += 2
                    continue
                if ch == in_str:
                    in_str = None
            else:
                if ch in ('"', "'", "`"):
                    in_str = ch
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                elif ch == ">" and depth == 0:
                    break
            i += 1
        tag = txt[start : i + 1]
        total_html += 1
        if re.search(r"(?<![A-Za-z0-9_-])title\s*=", tag):
            violations.append(f"{path}:{line_no}: forbidden raw HTML title= on <{tag_name}> (use tooltipProps() or overflowTooltipProps())")
        if tag_name == "button":
            total_buttons += 1
            if not re.search(r"\btooltipProps\s*\(|data-tooltip-kind=", tag):
                violations.append(f"{path}:{line_no}: <button> missing tooltipProps() category declaration")

if violations:
    print("FAIL: Global tooltip policy violations detected:", file=sys.stderr)
    for v in violations:
        print(f"  - {v}", file=sys.stderr)
    sys.exit(1)

print(f"OK: All {total_buttons} <button> elements categorized and 0 raw HTML title= attributes across {total_html} HTML tags")
PY

echo "[8/9] Keyboard shortcuts registry & docs drift check"
node scripts/sync-shortcuts-doc.mjs --check

echo "[9/9] Secret scan on tracked files"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if git grep -I -n -E '(AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-[A-Za-z0-9]{20,}|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----)' -- ':!scripts/check.sh' ':!.githooks/pre-push' >/dev/null 2>&1; then
    echo "FAIL: Potential secret detected in tracked files" >&2
    exit 1
  fi
fi

echo "ALL CHECKS PASSED"
