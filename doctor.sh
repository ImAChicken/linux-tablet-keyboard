#!/usr/bin/env bash
# Checks every part of SwipeBoard and prints what's wrong. Paste the output to Claude.
cd "$(dirname "$0")"
UUID="swipeboard@local"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/swipeboard"
PY="$DATA/venv/bin/python3"
MODEL="$DATA/models/honorable_sturgeon_fp32.pte"
EXT="$HOME/.local/share/gnome-shell/extensions/$UUID"

ok()   { echo "  [ok]   $*"; }
bad()  { echo "  [FAIL] $*"; }

echo "== System"
echo "  $(gnome-shell --version 2>/dev/null), session: ${XDG_SESSION_TYPE:-?}, repo: $(git rev-parse --short HEAD 2>/dev/null || echo 'not a git checkout')"

echo "== Extension"
[ -d "$EXT" ] && ok "installed at $EXT" || bad "not installed — run ./install.sh"
state="$(gnome-extensions info "$UUID" 2>/dev/null | grep -i state | xargs)"
[ -n "$state" ] && echo "  $state" || bad "GNOME doesn't see it yet — log out and back in"
if [ -d "$EXT" ] && ! diff -rq -x gschemas.compiled -x __pycache__ swipeboard@local "$EXT" >/dev/null 2>&1; then
  bad "installed copy differs from this folder — run ./install.sh"
fi

echo "== Swipe engine"
python3 -c 'import ensurepip' 2>/dev/null && ok "python3-venv available" \
  || bad "python3-venv missing — run: sudo apt install python3-venv"
[ -x "$PY" ] && ok "Python environment at $DATA/venv" || bad "no Python environment — run ./setup-swipe.sh"
if [ -x "$PY" ]; then
  "$PY" -I -c 'import os; os.environ["EXECUTORCH_PYBINDINGS_TENSOR_OUTPUT"]="executorch"
from executorch.runtime import Runtime; import numpy, wordfreq, symspellpy' 2>/tmp/sb-doctor.err \
    && ok "packages import fine" || { bad "package import failed:"; tail -3 /tmp/sb-doctor.err | sed 's/^/         /'; }
fi
[ -s "$MODEL" ] && ok "model present ($(du -h "$MODEL" | cut -f1))" || bad "model missing at $MODEL — run ./setup-swipe.sh"
if [ -x "$PY" ] && [ -s "$MODEL" ]; then
  echo "  self-test:"
  timeout 60 "$PY" -I swipeboard@local/helper/swipeboard_helper.py --selftest 2>&1 | sed 's/^/    /'
fi
if pgrep -f swipeboard_helper.py >/dev/null; then ok "helper is running"; else bad "helper not running (normal until you log in again after setup)"; fi

echo "== Game controller"
if [ -w /dev/uinput ]; then ok "/dev/uinput is writable (🎮 will work)"
elif [ -e /dev/uinput ]; then echo "  [info] no access to /dev/uinput — run ./setup-gamepad.sh, then log out and in (only needed for 🎮)"
else echo "  [info] uinput driver not loaded — run ./setup-gamepad.sh (only needed for 🎮)"; fi

echo "== Bitwarden (🔑)"
if command -v rbw >/dev/null; then
  v="$(rbw --version 2>/dev/null | awk '{print $2}')"
  if [ "$(printf '%s\n%s\n' 1.15.0 "$v" | sort -V | head -1)" = 1.15.0 ]; then ok "rbw $v"; else bad "rbw $v is too old (need 1.15+) — run ./setup-vault.sh"; fi
  rbw config show 2>/dev/null | grep -q '"email": *"[^"]' && ok "account set" || bad "no account set — run ./setup-vault.sh"
  rbw config show 2>/dev/null | grep -q '"pinentry": *"pinentry-gnome3"' && ok "uses the GNOME password prompt" \
    || bad "password prompt isn't pinentry-gnome3 — run ./setup-vault.sh"
  dpkg -s pinentry-gnome3 >/dev/null 2>&1 && ok "pinentry-gnome3 installed" || bad "pinentry-gnome3 missing — run ./setup-vault.sh"
  if rbw unlocked >/dev/null 2>&1; then echo "  [info] vault is unlocked"; else echo "  [info] vault is locked"; fi
else
  echo "  [info] rbw not installed — run ./setup-vault.sh (only needed for 🔑)"
fi

echo "== Recent log lines"
journalctl --user -b -o cat --no-pager 2>/dev/null | grep -i swipeboard | tail -15 | sed 's/^/  /'
journalctl -b -o cat --no-pager /usr/bin/gnome-shell 2>/dev/null | grep -i swipeboard | tail -15 | sed 's/^/  /'
