#!/usr/bin/env bash
# Pulls the latest SwipeBoard and installs it. Run from anywhere:
#   ~/linux-tablet-keyboard/update.sh
set -euo pipefail
cd "$(dirname "$0")"

old="$(git rev-parse HEAD)"
git pull --ff-only
new="$(git rev-parse HEAD)"

./install.sh

# Rerun swipe setup if it changed or was never completed.
if ! git diff --quiet "$old" "$new" -- setup-swipe.sh swipeboard@local/helper \
   || [ ! -x "${XDG_DATA_HOME:-$HOME/.local/share}/swipeboard/venv/bin/python3" ]; then
  ./setup-swipe.sh
fi

if [ "$old" != "$new" ]; then
  echo
  echo "Changes:"
  git log --oneline "$old..$new"
  echo
  echo "Log out and back in to load the new version."
else
  echo "Already up to date."
fi
