// SwipeBoard settings window (opened from the Extensions app).
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class SwipeBoardPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const s = this.getSettings();
        window.set_default_size(640, 760);
        window.search_enabled = true;

        // ---------------------------------------------------------------- Keyboard
        const kb = new Adw.PreferencesPage({title: 'Keyboard', icon_name: 'input-keyboard-symbolic'});
        window.add(kb);

        const look = new Adw.PreferencesGroup({title: 'Look'});
        kb.add(look);
        look.add(this._combo(s, 'theme', 'Theme', [['dark', 'Dark'], ['light', 'Light'], ['black', 'Black (OLED)']]));
        look.add(this._percent(s, 'text-scale', 'Key text size', '100% is normal', 60, 160));
        look.add(this._percent(s, 'height-landscape', 'Height in landscape', 'Share of the screen height', 20, 60));
        look.add(this._percent(s, 'height-portrait', 'Height in portrait', 'Share of the screen height', 12, 50));
        look.add(this._switch(s, 'number-row', 'Number row', 'When off, long-press the top letter row for numbers'));
        look.add(this._switch(s, 'key-preview', 'Key preview', 'Show a bubble above keys as you press them'));
        look.add(this._switch(s, 'show-swipe-trail', 'Swipe trail', 'Draw a line under your finger while swiping'));

        const oneHand = new Adw.PreferencesGroup({
            title: 'One-handed mode',
            description: 'A compact keyboard docked to one side, for swiping with one hand. Toggle it with ◨ at the top left of the keyboard.',
        });
        kb.add(oneHand);
        oneHand.add(this._switch(s, 'one-handed', 'One-handed mode', 'Use the compact docked keyboard'));
        oneHand.add(this._combo(s, 'one-handed-side', 'Dock to', [['right', 'Right side'], ['left', 'Left side']]));
        oneHand.add(this._percent(s, 'one-handed-width', 'Width', 'Share of the screen\'s long side (same size in portrait)', 15, 80));
        oneHand.add(this._combo(s, 'one-handed-panel', 'Beside the keyboard', [
            ['emoji', 'Emoji'], ['emoticon', 'Emoticons'], ['symbols', 'Symbols (?123)'], ['numpad', 'F-keys + number pad'], ['clipboard', 'Clipboard'], ['system', 'System (volume, brightness, media)'],
            ['vault', 'Bitwarden logins (🔑)'],
        ]));

        const padGroup = new Adw.PreferencesGroup({
            title: 'Game controller',
            description: 'The 🎮 page. The Xbox and VoxelRPG controller layouts need ./setup-gamepad.sh once.',
        });
        kb.add(padGroup);
        padGroup.add(this._combo(s, 'pad-layout', 'Layout', [
            ['standard', 'Xbox (standard)'], ['voxelrpg', 'VoxelRPG (controller)'],
            ['voxelkbm', 'VoxelRPG (keyboard & mouse, no setup needed)'],
        ]));
        const lookRow = new Adw.SpinRow({
            title: 'Look speed',
            subtitle: 'Keyboard & mouse layout: how far the camera turns per drag',
            digits: 1,
            adjustment: new Gtk.Adjustment({lower: 0.3, upper: 5, step_increment: 0.1, page_increment: 0.5}),
        });
        s.bind('look-speed', lookRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        padGroup.add(lookRow);

        const behave = new Adw.PreferencesGroup({title: 'Behaviour'});
        kb.add(behave);
        behave.add(this._switch(s, 'auto-show', 'Pop up automatically', 'When you tap a text field with your finger'));
        behave.add(this._switch(s, 'pinned', 'Pin the keyboard', 'Stay open until you hide it with ⌄, even when the app says to close (also the pin button on the keyboard)'));
        behave.add(this._switch(s, 'require-tablet-mode', 'Only in tablet mode', 'Don\'t pop up automatically while the keyboard cover is attached'));
        behave.add(this._switch(s, 'resize-windows', 'Push windows up', 'Instead of covering the bottom of the screen'));
        behave.add(this._switch(s, 'auto-capitalize', 'Auto-capitalisation', 'Capital letter at the start of sentences'));
        behave.add(this._switch(s, 'capitalize-i', 'Capitalise "I"',
            'A lone "i" becomes "I" when you finish the word (also i\'m, i\'ll, i\'ve, i\'d)'));
        behave.add(this._switch(s, 'double-space-period', 'Double-space full stop', 'Tap space twice to type ". "'));
        behave.add(this._switch(s, 'long-press-symbols', 'Hold keys for symbols',
            'Gboard layout: hold a for @, s for #, m for / … (shown in each key\'s corner)'));
        behave.add(this._switch(s, 'backspace-swipe', 'Slide backspace to delete words',
            'Slide left from ⌫ to choose how many words; they go when you let go, slide back to cancel'));
        const lp = new Adw.SpinRow({
            title: 'Long-press delay',
            subtitle: 'Milliseconds before accents appear',
            adjustment: new Gtk.Adjustment({lower: 200, upper: 1000, step_increment: 20, page_increment: 100}),
        });
        s.bind('long-press-ms', lp, 'value', Gio.SettingsBindFlags.DEFAULT);
        behave.add(lp);

        const vault = new Adw.PreferencesGroup({
            title: 'Bitwarden (🔑)',
            description: 'Fill logins from your Bitwarden vault. Needs ./setup-vault.sh once. ' +
                'Passwords are typed straight into the app and never copied, saved or logged; ' +
                'the vault locks when the screen locks.',
        });
        kb.add(vault);
        vault.add(this._switch(s, 'vault-field-chip', 'Suggest logins in password fields',
            'Show this site\'s logins above the keyboard in password and email boxes'));
        const lockRow = new Adw.SpinRow({
            title: 'Lock after',
            subtitle: 'Minutes without using it',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 120, step_increment: 1, page_increment: 5}),
        });
        s.bind('vault-lock-minutes', lockRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        vault.add(lockRow);

        // ---------------------------------------------------------- Suggestions
        const sg = new Adw.PreferencesPage({title: 'Suggestions', icon_name: 'edit-find-symbolic'});
        window.add(sg);

        const sugg = new Adw.PreferencesGroup({
            title: 'Suggestions',
            description: 'Swipe guesses and suggestions use the previous word for context.',
        });
        sg.add(sugg);
        sugg.add(this._switch(s, 'word-completions', 'Word completions', 'Suggest words while you type'));
        sugg.add(this._switch(s, 'next-word', 'Next-word predictions', 'Suggest the next word after a space'));

        const learn = new Adw.PreferencesGroup({
            title: 'Learning',
            description: 'Learned words are saved only on this computer, in ~/.local/share/swipeboard.',
        });
        sg.add(learn);
        learn.add(this._switch(s, 'learn-words', 'Learn my words', 'Rank words you use higher, and add new words after you use them twice'));
        const forget = new Adw.ActionRow({title: 'Forget learned words'});
        const forgetBtn = new Gtk.Button({label: 'Forget', valign: Gtk.Align.CENTER, css_classes: ['destructive-action']});
        forgetBtn.connect('clicked', () => {
            s.set_int('forget-request', s.get_int('forget-request') + 1);
            window.add_toast(new Adw.Toast({title: 'Learned words forgotten'}));
        });
        forget.add_suffix(forgetBtn);
        learn.add(forget);

        // ------------------------------------------------------------- Emoji
        const em = new Adw.PreferencesPage({title: 'Emoji', icon_name: 'face-smile-symbolic'});
        window.add(em);

        const emo = new Adw.PreferencesGroup({
            title: 'My emoticons',
            description: 'Shown first on the emoticon page.',
        });
        em.add(emo);
        const addRow = new Adw.EntryRow({title: 'Add an emoticon, e.g. >///<', show_apply_button: true});
        addRow.connect('apply', () => {
            const text = addRow.text.trim();
            if (!text)
                return;
            const list = s.get_strv('custom-emoticons').filter(x => x !== text);
            s.set_strv('custom-emoticons', [...list, text]);
            addRow.text = '';
        });
        emo.add(addRow);

        let rows = [];
        const refresh = () => {
            rows.forEach(r => emo.remove(r));
            rows = s.get_strv('custom-emoticons').map(text => {
                const row = new Adw.ActionRow({title: GLibMarkupEscape(text)});
                const del = new Gtk.Button({
                    icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
                    css_classes: ['flat'], tooltip_text: 'Remove',
                });
                del.connect('clicked', () => {
                    s.set_strv('custom-emoticons', s.get_strv('custom-emoticons').filter(x => x !== text));
                });
                row.add_suffix(del);
                emo.add(row);
                return row;
            });
        };
        refresh();
        const sigId = s.connect('changed::custom-emoticons', refresh);
        window.connect('close-request', () => {
            s.disconnect(sigId);
            return false;
        });

        const recent = new Adw.ActionRow({title: 'Clear recent emoji'});
        const clearBtn = new Gtk.Button({label: 'Clear', valign: Gtk.Align.CENTER});
        clearBtn.connect('clicked', () => {
            s.set_strv('recent-emoji', []);
            window.add_toast(new Adw.Toast({title: 'Recent emoji cleared'}));
        });
        recent.add_suffix(clearBtn);
        emo.add(recent);
    }

    _switch(s, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        s.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _percent(s, key, title, subtitle, min, max) {
        const row = new Adw.SpinRow({
            title, subtitle,
            adjustment: new Gtk.Adjustment({lower: min, upper: max, step_increment: 1, page_increment: 5}),
        });
        row.value = Math.round(s.get_double(key) * 100);
        row.connect('notify::value', () => s.set_double(key, row.value / 100));
        return row;
    }

    _combo(s, key, title, options) {
        const row = new Adw.ComboRow({
            title,
            model: Gtk.StringList.new(options.map(o => o[1])),
        });
        const sync = () => {
            const i = options.findIndex(o => o[0] === s.get_string(key));
            row.selected = Math.max(0, i);
        };
        sync();
        row.connect('notify::selected', () => {
            const v = options[row.selected]?.[0];
            if (v && v !== s.get_string(key))
                s.set_string(key, v);
        });
        return row;
    }
}

// Adw row titles are Pango markup; emoticons are full of <, > and &.
function GLibMarkupEscape(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
