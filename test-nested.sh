#!/usr/bin/env bash
# Runs a throwaway GNOME Shell in a window so you can test changes
# without logging out. Use the mouse to "tap" keys. Close the window to quit.
set -euo pipefail
"$(dirname "$0")/install.sh" >/dev/null
export MUTTER_DEBUG_DUMMY_MODE_SPECS="1600x1000"
dbus-run-session -- bash -c '
  gnome-shell --nested --wayland &
  sleep 4
  gnome-extensions enable swipeboard@local
  WAYLAND_DISPLAY=wayland-1 gnome-text-editor &
  wait
'
