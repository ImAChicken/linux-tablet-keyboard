#!/usr/bin/env bash
# One-time setup for SwipeBoard's 🔑 Bitwarden tab.
#
# Installs rbw (https://github.com/doy/rbw), an unofficial Bitwarden client
# that keeps your unlocked vault in a background agent, and logs it in to your
# account. The keyboard asks rbw for a login only when you tap fill.
#
# Safe to rerun: it skips whatever is already done.
set -euo pipefail

MIN_VERSION=1.15.0      # first version whose login list includes websites
DEB_BASE="https://git.tozt.net/rbw/releases/deb/"
# rbw's release signing key, from its README
MINISIGN_KEY="RWTM0AZ5RpROOfAIWx1HvYQ6pw1+FKwN6526UFTKNImP/Hz3ynCFst3r"

say() { printf '\n== %s\n' "$*"; }
version_ok() {   # version_ok <installed> : is it >= MIN_VERSION?
  [ "$(printf '%s\n%s\n' "$MIN_VERSION" "$1" | sort -V | head -1)" = "$MIN_VERSION" ]
}
rbw_version() { rbw --version 2>/dev/null | awk '{print $2}'; }

# ---------------------------------------------------------------- packages
say "Password prompt and download tools"
NEED=()
for p in pinentry-gnome3 curl minisign; do
  dpkg -s "$p" >/dev/null 2>&1 || NEED+=("$p")
done
if [ ${#NEED[@]} -gt 0 ]; then
  echo "Installing: ${NEED[*]} (asks for your password)"
  sudo apt-get install -y "${NEED[@]}"
else
  echo "Already installed."
fi

# --------------------------------------------------------------------- rbw
say "rbw (Bitwarden client)"
if command -v rbw >/dev/null && version_ok "$(rbw_version)"; then
  echo "rbw $(rbw_version) is installed."
else
  [ -n "$(command -v rbw)" ] && echo "rbw $(rbw_version) is too old (need $MIN_VERSION or newer); updating."
  ARCH="$(dpkg --print-architecture)"
  # Ubuntu's own package (if any) is older than we need, so use rbw's signed releases.
  DEB="$(curl -fsSL "$DEB_BASE" | grep -oE "rbw_[0-9][0-9.]*(-[0-9]+)?_${ARCH}\.deb" | sort -uV | tail -1 || true)"
  if [ -z "$DEB" ]; then
    echo "Couldn't find an rbw package for $ARCH at $DEB_BASE."
    echo "Install it another way (https://github.com/doy/rbw#installation), then rerun this script."
    exit 1
  fi
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  echo "Downloading $DEB…"
  curl -fsSL -o "$TMP/$DEB" "$DEB_BASE$DEB"
  if ! curl -fsSL -o "$TMP/$DEB.minisig" "$DEB_BASE$DEB.minisig"; then
    echo "No signature file was published for $DEB, so it can't be checked. Stopping."
    echo "Install rbw another way (https://github.com/doy/rbw#installation), then rerun this script."
    exit 1
  fi
  if ! minisign -Vm "$TMP/$DEB" -x "$TMP/$DEB.minisig" -P "$MINISIGN_KEY" >/dev/null; then
    echo "The download's signature doesn't match rbw's key. Not installing it."
    exit 1
  fi
  echo "Signature checked. Installing (asks for your password)…"
  sudo apt-get install -y "$TMP/$DEB"
  echo "rbw $(rbw_version) installed."
fi

# ------------------------------------------------------------------ config
say "Your Bitwarden account"
# (rbw config show fails before anything is set; that's fine)
current_email="$(rbw config show 2>/dev/null | sed -n 's/.*"email": *"\([^"]*\)".*/\1/p' || true)"
if [ -n "$current_email" ]; then
  echo "Account: $current_email (to change it: rbw config set email you@example.com)"
else
  read -rp "Your Bitwarden email address: " email
  [ -n "$email" ] || { echo "No email given; stopping."; exit 1; }
  rbw config set email "$email"
  echo "If you use a self-hosted server, set it now with: rbw config set base_url https://your.server"
  read -rp "Press Enter to continue with bitwarden.com, or Ctrl+C to set a server first. " _
fi
# GNOME-style password prompt; the keyboard works inside it.
rbw config set pinentry pinentry-gnome3
# Backstop: rbw forgets the keys after 15 minutes even if the keyboard isn't running.
# (The keyboard locks sooner: after 5 minutes unused, and when the screen locks.)
rbw config set lock_timeout 900

# ------------------------------------------------------------------- login
say "Logging in"
echo "A password window will open. Bitwarden may also ask for your two-step login code."
login_out="$(rbw login 2>&1)" && login_ok=1 || login_ok=0
if [ "$login_ok" = 0 ] && grep -qi register <<<"$login_out"; then
  echo
  echo "Bitwarden wants this device registered first. You'll need your personal API key:"
  echo "  bitwarden.com → log in → Settings → Security → Keys → View API key"
  echo "Paste the client_id and then the client_secret into the windows that open."
  rbw register
  login_out="$(rbw login 2>&1)" && login_ok=1 || login_ok=0
fi
if [ "$login_ok" = 0 ]; then
  echo "Login failed:"
  echo "$login_out" | tail -3 | sed 's/^/  /'
  if grep -q 'error: 400' <<<"$login_out"; then
    echo
    echo "This usually means Bitwarden's \"new device\" email check, which rbw can't answer."
    echo "It only applies to accounts without two-step login. To fix it:"
    echo "  1. vault.bitwarden.com → Settings → Security → Two-step login → Authenticator app"
    echo "  2. Scan the QR code with an authenticator app on your phone, and save the recovery code"
    echo "  3. Run this script again; it will ask for the 6-digit code after your master password"
  fi
  echo "Note: rbw supports authenticator-app, email and YubiKey OTP two-step login, but not passkeys or Duo."
  exit 1
fi

say "Downloading your vault"
rbw sync
count="$(rbw list 2>/dev/null | wc -l || true)"
rbw lock
echo "Done: $count items. Bitwarden is locked again; unlock it from the 🔑 tab."
echo "No logout needed: open 🔑 on the keyboard (one-handed side panel, or ☺ → 🔑)."
