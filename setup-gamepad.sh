#!/usr/bin/env bash
# One-time setup for SwipeBoard's on-screen Xbox controller.
#
# The controller is a virtual input device made through /dev/uinput, which
# normally only root can use. This installs the same kind of rule Steam uses
# for controllers: the person logged in at the screen gets access ("uaccess").
# It also makes sure the uinput driver loads at boot.
#
# Note: any program you run can then create virtual input devices too (that's
# what Steam Input relies on as well).
set -euo pipefail

RULE=/etc/udev/rules.d/60-swipeboard-uinput.rules
MODULES=/etc/modules-load.d/swipeboard-uinput.conf

echo "This needs your password once (sudo)."
echo 'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"' \
  | sudo tee "$RULE" >/dev/null
echo uinput | sudo tee "$MODULES" >/dev/null
sudo modprobe uinput
sudo udevadm control --reload-rules
sudo udevadm trigger --action=change /dev/uinput 2>/dev/null || sudo udevadm trigger

sleep 1
if [ -w /dev/uinput ]; then
  echo "Done: you can use /dev/uinput. Log out and back in, then open 🎮 on the keyboard."
else
  echo "Rule installed. Log out and back in (or reboot) so it applies, then open 🎮 on the keyboard."
fi

cat <<'EOF'

To undo later:
  sudo rm /etc/udev/rules.d/60-swipeboard-uinput.rules /etc/modules-load.d/swipeboard-uinput.conf
EOF
