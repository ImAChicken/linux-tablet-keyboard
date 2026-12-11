# linux-tablet-keyboard (SwipeBoard)

A Gboard-style on-screen keyboard for GNOME Shell 46 on Wayland (Zorin OS 18).

## Tested on

This is a personal project, built and tested on one machine. Other setups may work but haven't been tried.

| | |
|---|---|
| Device | Microsoft Surface Laptop Studio, touchscreen at 200% scaling |
| OS | Zorin OS 18.2 Core |
| Desktop | GNOME Shell 46.0, Wayland session |
| Kernel | 7.3.6-1-surface ([linux-surface](https://github.com/linux-surface/linux-surface)) |
| Swipe helper | Python 3 venv: ExecuTorch 1.6.0 (runtime only, no PyTorch), numpy, wordfreq, symspellpy |
| Swipe model | FUTO Swipe `honorable_sturgeon` fp32, from [futo-org/futo-swipe](https://huggingface.co/futo-org/futo-swipe) |
| Bitwarden | rbw 1.15 or newer (needed for the 🔑 tab only) |

**What to expect elsewhere**
- **Other GNOME versions:** only Shell 46 is supported. The extension patches some GNOME Shell internals: the built-in on-screen keyboard, modal dialogs, and the Activities overview margin. These change between releases, so 45 and 47+ will need code changes.
- **X11:** not supported. Typing goes through GNOME's Wayland input method.
- **Other distros on GNOME 46** (Ubuntu 24.04, for example) should behave the same, but haven't been tested.
- **Without the swipe setup**, tapping, suggestions from the dictionary, emoji and everything else still work; only swipe typing and learned words need the helper.
- **Game controller** needs `./setup-gamepad.sh` (one-time, asks for sudo) so your user can create a virtual Xbox 360 pad.

**Licences:** SwipeBoard's own code is under the [0BSD licence](LICENSE): do anything with it, no credit needed. The FUTO Swipe model is under the FUTO Model Weights License, which allows personal use; it is downloaded by `setup-swipe.sh` and not stored in this repo. Emoji data comes from unicode-emoji-json (see `swipeboard@local/data/EMOJI-DATA-LICENSE`).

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

The keyboard also works in GNOME's own system pop-ups, such as Wi-Fi passwords and authentication prompts.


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

**Typing**
- Tap a text field with your finger and the keyboard pops up, pushing windows up.
  The keyboard icon in the top bar shows or hides it any time (for apps that don't trigger it).
- **Shift:** tap once for one capital, double-tap for caps lock.
- **Hold a letter for its symbol**, shown small in the key's corner. This is Gboard's layout:
  a @ · s # · d & · f * · g - · h + · j = · k ( · l ) · z _ · x $ · c " · v ' · b : · n ; · m /
  and q–p give % ^ ~ | [ ] < > { }, or the digits 1–0 when the number row is off.
  Hold and let go to type the symbol, or slide sideways to accents. You can turn this off in settings.
- **Slide along the space bar** to move the cursor. **Hold the space bar** and it becomes a trackpad for the text cursor:
  slide in any direction, and lift to stop. Hold Shift on the side panel while you do it to select text. **Double-tap space** for ". ".
- **Hold backspace** to delete. After about a second it speeds up to whole words. **Slide left from backspace** to choose how many
  words to delete: the bar shows "Delete 3 words", they go when you let go, and sliding back cancels. You can turn this off in settings.
- **?123** and **=\\<** open the symbol pages. **⌄** hides the keyboard.
- **⚙** (top left) opens the settings.
- **📌 Pin** (next to ⚙) keeps the keyboard open even when the app says to close it, for example while
  you select text with your finger. Tap it again to unpin. ⌄ still hides the keyboard.
- **◨** (next to ⚙) switches to **one-handed mode**: a compact keyboard docked to the right side.
  It's the same physical size in landscape and portrait. In one-handed mode, **📌**, **⚙**, **⇄** (switch sides)
  and **▭** (back to full width) sit in the side panel's tab row, next to the keyboard, so the suggestion bar
  keeps its full width. Set the width (default 25%) and side in settings.
- **Tab** sits at the left end of the A row, like on a laptop.
- **?123 → Fn** opens the laptop-keys page: F1–F12, Esc, Ins/Del, Home/End, PgUp/PgDn, PrtSc, Menu,
  Caps Lock, arrows and sticky **Shift / Ctrl / Super / Alt**. Tap a modifier, then a key, to send a
  shortcut (Ctrl then C = copy). Modifiers work across both keypads: tap Ctrl in the side panel, then C
  on the main keyboard. Double-tap a modifier to lock it on, and tap again to release.
  **Super** is different: tap it to open the Activities overview (the keyboard stays up so you can search),
  or hold it to latch it for shortcuts like Super+→.
  The same keys are on the side panel's **F+NUM** tab in one-handed mode.
- **The space beside the one-handed keyboard** has tabs: **?123** (digits, everyday punctuation, an arrow cluster with PgUp/PgDn, Home/End and Del, which repeat while held,
  and a laptop-style block on its left edge: **Tab**, **Caps**, **Shift**, then **Ctrl · Super · Alt**. Those modifiers work like real keys:
  hold Ctrl and tap C, on either keypad. Tap Super on its own to open the overview), **F+NUM** (F-keys, navigation, modifiers and a number pad), **☺** (full emoji picker),
  **:3** (emoticons), **📋** (the same Tab · Caps · Shift · Ctrl · Super · Alt column, Select all · Cut · Copy · Paste buttons, plus the last 12 things you copied; tap one to paste it),
  **🔊** (volume −/mute/+, mic mute, brightness −/+, screenshot, rotation lock, previous/play/next/stop, and Back / Forward
  for the browser and file manager; volume and brightness
  repeat while held), **🔑** (Bitwarden logins, see below) and **🎮** (the game controller, full width).
  Copied text is kept in memory only, and copies that a password manager marks as secret are skipped.

**Swipe and suggestions**
- **Swipe** across letters to type a word. Alternatives appear in the bar above. Tap one to swap it in.
- **Backspace right after a swipe** deletes the whole word.
- While you tap, the bar shows **completions**. After a space it shows **next-word predictions**.
- Guesses use the previous word for context, and learn the words you use. Learned words stay on
  this computer and are never used in password fields. You can wipe them in settings.
- No autocorrect: what you tap is what you get. The one exception: a lone **i** becomes **I** when you finish the word
  (also i'm, i'll, i've and i'd). You can turn this off with "Capitalise I" in settings.

**Emoji and emoticons**
- **☺** opens emoji. The tabs along the top pick a category, and 🕘 shows your recent ones.
  **Swipe sideways** or use ‹ › to turn pages. **Long-press** an emoji for skin tones.
- **:3** opens emoticons and kaomoji, like >//<, uwu and (╯°□°)╯︵ ┻━┻. ★ holds your own, which you add in settings.
- For GIFs, use the app's own GIF picker (Discord, Telegram and others have one).

**Bitwarden logins 🔑**
- One-time setup: `./setup-vault.sh` (no logout needed). It installs [rbw](https://github.com/doy/rbw), an unofficial
  Bitwarden client, checks the download's signature, and logs in to your account. Bitwarden may ask you to
  register the device first with your personal API key (Settings → Security → Keys on bitwarden.com); the script walks you through it.
  rbw handles authenticator-app, email and YubiKey OTP two-step login, but not passkeys or Duo.
- **🔑** is a tab beside the one-handed keyboard, and a button on the emoji page's bottom row at full width.
  Tap **Unlock Bitwarden** and type your master password in the window that opens (the keyboard works there).
- Logins for the window you're in come first, marked ★: the site is matched from the page title (GitHub, Discord…).
  **🔎 Search logins** filters by name, username or website as you type on the keyboard.
- Tap a login for **Username**, **Password**, **Username ⇥ Password**, **Fill & sign in ⏎** and **2FA code**.
  Put the cursor in the username box first; in a password box, "fill login" types just the password.
- **In a password or email box**, the suggestion bar offers this site's logins (🔑 GitHub). One tap fills the password,
  or the username in an email box. When the vault is locked, it offers 🔑 Unlock Bitwarden instead.
- **Safety:**
  - A login that isn't saved for the current window needs a **second tap**, which shows the window's name, so it can't go to the wrong place by accident.
  - Passwords are typed straight into the app as key presses. They're never put on the clipboard, shown, saved, added to
    suggestions or learned words, or written to the logs, and they're dropped from memory right after.
  - If the window changes while a password is being fetched, nothing is typed.
  - The vault **locks after 5 minutes unused** (change it in settings), whenever the screen locks, and with the 🔒 button.
    rbw itself also forgets the keys after 15 minutes as a backstop.
  - While it's unlocked, other programs running as you could also ask rbw for passwords. That's the trade-off for convenience.
- If Caps Lock is on (on a physical keyboard), filling stops and tells you, so passwords don't come out in the wrong case.

**Game controller 🎮**
- A virtual **Xbox 360 controller**. Games, Steam and Proton see it as a real wired Xbox pad.
  Open it from the emoji page's bottom row (**🎮**) or the side panel's 🎮 tab in one-handed mode. The keyboard hides while
  the controller is up, so it uses the full width. **ABC** brings the keyboard back.
- One-time setup, which asks for your password: `./setup-gamepad.sh`, then log out and back in.
  It installs the same kind of rule Steam uses so you can create virtual input devices.
- Layout: two **floating sticks** that centre wherever your thumb lands, a **D-pad** (slide between
  directions), **A B X Y**, **LB/RB**, **LT/RT**, **Back · Guide · Start**, **L3/R3**. Use as many fingers at once as you like.
- **Layouts:** tap **Layout ⇄** on the controller page to switch between them, or choose one in settings.
  - **Xbox:** the standard pad.
  - **VoxelRPG:** made for VoxelRPG's controls (`src/input/PadLayout.h`). It has a **look pad**: drag to turn the camera,
    faster drags turn faster, and it recentres when you stop. Push the move stick to its edge and hold for a moment to
    **sprint** (it holds LB for you). **Inventory** presses Select+Start together, and you can hold **Quick (Start)** with one
    finger while you tap the D-pad or X/Y/B/A with another. Every button is labelled with the game's meaning
    (A Jump, RB Light, RT Heavy, LT Block, L3 Crouch, R3 Lock on…), and shoulders and triggers sit where they are on a real pad.
  - **VoxelRPG K+M:** uses the game's keyboard-and-mouse controls instead, so there's nothing to set up (no `setup-gamepad.sh`).
    - Every button is a real key or mouse button, held while your finger is on it.
    - The stick presses **W A S D**, and holding it at the edge holds Shift to sprint.
    - The **look pad moves the mouse** directly: drag to turn the camera. Set the speed with "Look speed" in settings.
    - Also: 🖱 Left (attack/use) and 🖱 Right (heavy/break), Space (jump), Shift, Ctrl, Q, E, F and R, I, M, X, Alt (quick, held),
      Esc, 1–0, Tab (lock on), the mouse wheel (previous/next tool) and F5.
    - It follows **combat mode**: tapping **R** switches the layout along with the game.
      - **In combat:** the top row becomes **1–3 Use X/Y/B** and **4–6 Next X/Y/B**, the mouse buttons read Attack and Heavy,
        X (swap set) appears, and Tab (lock on) gets a big button.
      - **Out of combat:** the top row is the 1–0 hotbar, with Use · Place and Break, the wheel buttons, and T (turn piece).
      - If the layout ever gets out of step with the game (after a game-mode change, or an R pressed on a physical keyboard),
        tap the **Explore / ⚔ Combat** indicator. It switches only the on-screen layout, without sending R.
- The keyboard stays pinned automatically while the controller is up, and goes back to normal when you return with **ABC**.

## Settings

Open **Extensions** (or Extension Manager), find SwipeBoard and click the ⚙ button.
You can also run `gnome-extensions prefs swipeboard@local`.
It covers theme (dark, light or black), height, number row, key preview, auto-show, suggestions, learning,
Bitwarden (lock time, logins in password fields) and your own emoticons. Changes apply immediately.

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
- **🔑 says Bitwarden isn't set up or logged in:** run `./setup-vault.sh`. `./doctor.sh` checks rbw too.
- **Swipe guesses are poor:** run `~/.local/share/swipeboard/venv/bin/python3 -I ~/.local/share/gnome-shell/extensions/swipeboard@local/helper/swipeboard_helper.py --selftest`
  and send me the output along with a few examples of what you swiped and what it typed.

## Uninstall

```bash
gnome-extensions disable swipeboard@local
rm -rf ~/.local/share/gnome-shell/extensions/swipeboard@local ~/.local/share/swipeboard
# Bitwarden tab, if you set it up:
rbw purge; sudo apt remove rbw
```

