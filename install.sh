#!/usr/bin/env bash
# Installs (or updates) SwipeBoard for the current user.
set -euo pipefail

UUID="swipeboard@local"
SRC="$(cd "$(dirname "$0")" && pwd)/$UUID"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST"
cp -r "$SRC" "$DEST"
glib-compile-schemas "$DEST/schemas"
echo "Copied to $DEST"

# GNOME's own keyboard is forced on if this accessibility setting is set.
if [ "$(gsettings get org.gnome.desktop.a11y.applications screen-keyboard-enabled)" = "true" ]; then
  echo "Note: GNOME's accessibility 'Screen Keyboard' is ON — turn it off so the two keyboards don't fight:"
  echo "  gsettings set org.gnome.desktop.a11y.applications screen-keyboard-enabled false"
fi

if gnome-extensions info "$UUID" >/dev/null 2>&1; then
  gnome-extensions enable "$UUID" || true
  echo "Enabled. On Wayland, code changes only load after you log out and back in."
else
  echo "First install: log out and back in, then run:"
  echo "  gnome-extensions enable $UUID"
fi
