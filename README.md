# linux-tablet-keyboard (SwipeBoard)

A Gboard-style on-screen keyboard for GNOME Shell 46 on Wayland (Zorin OS 18).

## Install

```bash
git clone https://github.com/ImAChicken/linux-tablet-keyboard ~/linux-tablet-keyboard
cd ~/linux-tablet-keyboard
./install.sh
```

On first install, log out and back in, then run `gnome-extensions enable swipeboard@local`.

## Update

```bash
~/linux-tablet-keyboard/update.sh
```

This pulls the latest version, reinstalls it (and reruns swipe setup if that changed), then lists what's new.
Log out and back in to load it.

## Something wrong?

```bash
~/linux-tablet-keyboard/doctor.sh
```

This checks every part and says what's wrong. Paste the output to Claude.

## Swipe typing setup (once)

```bash
sudo apt install python3-venv   # if setup-swipe.sh asks for it
./setup-swipe.sh
./install.sh                    # then log out and back in
```

This creates a private Python environment in `~/.local/share/swipeboard` (about 250 MB),
downloads the FUTO Swipe model, and runs a self-test that should print words like
`hello -> ['hello', ...]`. The keyboard starts the swipe helper automatically when you log in.

## Use

- Tap a text field with your finger and the keyboard pops up, pushing windows up.
- Tap the keyboard icon in the top bar to show or hide it at any time.
  Use this for apps that don't trigger it, such as older X11 apps.
- **Shift:** tap once for one capital letter, double-tap for caps lock.
- **Long-press** a, c, e, i, l, n, o, s, u, y, z, `.`, `-`, `$`, `?` or `!` for accents and extras. Slide to choose one, then lift.
- **Slide along the space bar** to move the cursor.
- **Double-tap space** to type ". ".
- **Hold backspace** to repeat.
- **?123** and **=\\<** open the symbol pages. **⌄** hides the keyboard.
- **Swipe** across letters to type a word. The best guess is typed with a space before it
  when needed, and alternatives appear in the suggestion bar. Tap one to swap it in.
- **Backspace right after a swipe** deletes the whole word.
- While you **tap**, the suggestion bar offers word completions. Tap one to finish the word and add a space.

## Settings

Edit the `CONFIG` block at the top of `extension.js`, for example the keyboard height,
auto-show, or whether it should only pop up in tablet mode. Then reinstall.

## Test without logging out

`./test-nested.sh` opens a GNOME Shell inside a window with a text editor. Click keys with the mouse.

## Logs and troubleshooting

```bash
journalctl -f -o cat /usr/bin/gnome-shell | grep -i swipeboard
```

- **Chrome, Chromium or Electron apps don't pop the keyboard:** launch them with
  `--enable-wayland-ime --wayland-text-input-version=3`, or use the top-bar button.
- **GNOME's own keyboard still appears:** check Settings › Accessibility › Typing › Screen Keyboard is off.

- **Swipe says "not set up" or "model missing":** run `./setup-swipe.sh` again and read its output.
- **Swipe guesses are poor:** run `~/.local/share/swipeboard/venv/bin/python3 -I ~/.local/share/gnome-shell/extensions/swipeboard@local/helper/swipeboard_helper.py --selftest`
  and send me the output along with a few examples of what you swiped and what it typed.

## Uninstall

```bash
gnome-extensions disable swipeboard@local
rm -rf ~/.local/share/gnome-shell/extensions/swipeboard@local ~/.local/share/swipeboard
```

