#!/usr/bin/env bash
# Sets up swipe typing for SwipeBoard:
#  - a private Python environment with ExecuTorch (no PyTorch needed), numpy and wordfreq
#  - the FUTO Swipe encoder model (FUTO Model Weights License — fine for personal use)
# Everything goes in ~/.local/share/swipeboard (about 250 MB). Safe to rerun.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/swipeboard"
VENV="$DATA/venv"
MODELS="$DATA/models"
MODEL="$MODELS/honorable_sturgeon_fp32.pte"
MODEL_URL="https://huggingface.co/futo-org/futo-swipe/resolve/main/honorable_sturgeon/model_fp32.pte"
HELPER="$HERE/swipeboard@local/helper/swipeboard_helper.py"

if ! python3 -c 'import ensurepip' 2>/dev/null; then
  echo "Python's venv module is missing. Install it first:"
  echo "  sudo apt install python3-venv"
  exit 1
fi

if [ ! -x "$VENV/bin/python3" ]; then
  echo "Creating Python environment in $VENV"
  mkdir -p "$DATA"
  python3 -m venv "$VENV"
fi

echo "Installing packages (ExecuTorch runtime, numpy, wordfreq, symspellpy word-pair data)…"
echo "(pip warnings saying torch/torchao are not installed are expected — they aren't needed)"
"$VENV/bin/pip" install -q --upgrade pip
# --no-deps: ExecuTorch normally drags in PyTorch (gigabytes); the runtime alone doesn't need it.
"$VENV/bin/pip" install -q --no-deps "executorch==1.6.0"
"$VENV/bin/pip" install -q numpy wordfreq symspellpy "nvidia-cuda-runtime>=13,<14"

mkdir -p "$MODELS"
if [ ! -s "$MODEL" ]; then
  echo "Downloading the FUTO Swipe model…"
  if curl -fL --progress-bar -o "$MODEL.part" "$MODEL_URL"; then
    mv "$MODEL.part" "$MODEL"
  else
    rm -f "$MODEL.part"
    echo
    echo "Couldn't download the model automatically. Do it by hand:"
    echo "  1. Open https://huggingface.co/futo-org/futo-swipe (accept the license if asked)"
    echo "  2. Download honorable_sturgeon/model_fp32.pte"
    echo "  3. Save it as: $MODEL"
    echo "Then rerun this script."
    exit 1
  fi
fi

echo
echo "Self-test:"
"$VENV/bin/python3" -I "$HELPER" --selftest || true
echo
echo "Done. Reinstall the extension (./install.sh) and log out and back in."
