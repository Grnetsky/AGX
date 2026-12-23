#!/usr/bin/env bash
# Merge docs/technical/*.md into docs/AGX-技术文档.pdf
# Requires: pandoc, python3, Google Chrome (headless print).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/scripts/docs-pdf"
TMP="$(mktemp -d)"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"

python3 - "$ROOT/docs/technical" "$TMP/all.md" <<'PY'
import os, re, sys
src, dst = sys.argv[1], sys.argv[2]
files = ["README.md"] + sorted(f for f in os.listdir(src) if re.match(r"\d\d-.*\.md$", f))
out = []
for f in files:
    s = open(os.path.join(src, f), encoding="utf-8").read()
    s = re.sub(r"\]\((\d\d-[a-z0-9-]+)\.md(#[^)]+)?\)", lambda m: f"]({m.group(2) or '#' + m.group(1)})", s)
    s = re.sub(r"\n下一篇：.*\n?$", "\n", s.rstrip() + "\n")
    anchor = "readme" if f == "README.md" else f[:-3]
    if f == "README.md":
        s = s.replace("# AGX 技术文档", "# 导读", 1)
    s = re.sub(r"^# (.+)$", lambda m: f"# {m.group(1)} {{#{anchor}}}", s, count=1, flags=re.M)
    out.append(s)
open(dst, "w", encoding="utf-8").write("\n\n".join(out))
PY

pandoc "$TMP/all.md" -f markdown+header_attributes-implicit_figures -t html5 -s \
  --toc --toc-depth=2 --metadata title="AGX 技术文档" --metadata lang=zh-CN \
  --highlight-style=pygments -B "$HERE/cover.html" -c "$HERE/style.css" --embed-resources \
  -o "$TMP/agx.html" 2>/dev/null
sed -i.bak 's#</style>#header\#title-block-header{display:none}</style>#' "$TMP/agx.html"
"$CHROME" --headless=new --disable-gpu --no-pdf-header-footer --virtual-time-budget=5000 \
  --print-to-pdf="$ROOT/docs/AGX-技术文档.pdf" "file://$TMP/agx.html" 2>/dev/null
rm -rf "$TMP"
echo "→ docs/AGX-技术文档.pdf"
