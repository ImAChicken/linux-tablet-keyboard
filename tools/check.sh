#!/usr/bin/env bash
# Quick sanity checks before committing: JS syntax, schema, Python, shell scripts.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
for f in swipeboard@local/*.js; do cp "$f" "$tmp/c.mjs"; node --check "$tmp/c.mjs"; done
cp swipeboard@local/schemas/*.xml "$tmp/" && glib-compile-schemas --strict --targetdir="$tmp" "$tmp"
python3 -m py_compile swipeboard@local/helper/*.py && rm -rf swipeboard@local/helper/__pycache__
for f in *.sh tools/*.sh; do bash -n "$f"; done
echo "all checks passed"
