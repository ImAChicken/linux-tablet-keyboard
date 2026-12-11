// SwipeBoard — a Gboard-style on-screen keyboard for GNOME Shell 46 (Wayland).
//
// Tap and swipe typing, context-aware suggestions and next-word
// predictions, emoji / emoticon pages, and a settings window.
// Swipe decoding and suggestions run in a helper process
// (helper/swipeboard_helper.py, see engine.js).

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import IBus from 'gi://IBus';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {SwipeEngine} from './engine.js';
import {Vault} from './vault.js';
import {windowMatches, searchItems, cleanTitle} from './vaultmatch.js';

// ---------------------------------------------------------------------------
// Fixed tuning (user-facing options live in the settings window)
// ---------------------------------------------------------------------------
const TUNING = {
    repeatDelayMs: 400,
    repeatIntervalMs: 55,
    doubleSpaceMs: 450,
    shiftDoubleTapMs: 350,
    swipeMinTravel: 1.0,           // in key widths; less than this counts as a tap
    padding: 5,                    // px around the key grid
    gap: 6,                        // px between keys
    suggestionRowWeight: 0.7,      // top bar height relative to a key row
    maxRecent: 40,
    wordDeleteAfter: 10,           // held backspace: characters this many times, then whole words
    wordRepeatMs: 220,
    maxClips: 12,
};

// Settings key -> config property
const SETTINGS = {
    'height-landscape': ['heightLandscape', 'double'],
    'height-portrait': ['heightPortrait', 'double'],
    'number-row': ['numberRow', 'boolean'],
    'theme': ['theme', 'string'],
    'text-scale': ['textScale', 'double'],
    'one-handed': ['oneHanded', 'boolean'],
    'pinned': ['pinned', 'boolean'],
    'one-handed-side': ['oneHandSide', 'string'],
    'one-handed-width': ['oneHandWidth', 'double'],
    'one-handed-panel': ['oneHandPanel', 'string'],
    'auto-show': ['autoShow', 'boolean'],
    'require-tablet-mode': ['requireTabletMode', 'boolean'],
    'resize-windows': ['resizeWindows', 'boolean'],
    'auto-capitalize': ['autoCapitalize', 'boolean'],
    'capitalize-i': ['capitalizeI', 'boolean'],
    'double-space-period': ['doubleSpacePeriod', 'boolean'],
    'key-preview': ['keyPreview', 'boolean'],
    'long-press-ms': ['longPressMs', 'int'],
    'long-press-symbols': ['longPressSymbols', 'boolean'],
    'backspace-swipe': ['backspaceSwipe', 'boolean'],
    'pad-layout': ['padLayout', 'string'],
    'look-speed': ['lookSpeed', 'double'],
    'show-swipe-trail': ['showSwipeTrail', 'boolean'],
    'word-completions': ['wordCompletions', 'boolean'],
    'next-word': ['nextWord', 'boolean'],
    'learn-words': ['learnWords', 'boolean'],
    'custom-emoticons': ['customEmoticons', 'strv'],
    'vault-lock-minutes': ['vaultLockMinutes', 'int'],
    'vault-field-chip': ['vaultFieldChip', 'boolean'],
};

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------
const SPECIAL = {
    SHIFT:    {type: 'shift', w: 1.5, text: '⇧', cls: 'sb-mod'},
    BKSP:     {type: 'bksp',  w: 1.5, text: '⌫', cls: 'sb-mod'},
    BKSP2:    {type: 'bksp',  w: 2,   text: '⌫', cls: 'sb-mod'},
    SYM:      {type: 'layer', to: 'sym1',    w: 1.5, text: '?123', cls: 'sb-mod', small: true},
    SYM_BACK: {type: 'layer', to: 'sym1',    w: 1.5, text: '?123', cls: 'sb-mod', small: true},
    MORE:     {type: 'layer', to: 'sym2',    w: 1.5, text: '=\\<', cls: 'sb-mod', small: true},
    ABC:      {type: 'layer', to: 'letters', w: 1.5, text: 'ABC',  cls: 'sb-mod', small: true},
    EMOJI:    {type: 'layer', to: 'emoji',    w: 1, text: '☺', cls: 'sb-mod'},
    P_EMOJI:  {type: 'layer', to: 'emoji',    w: 1, text: '☺', cls: 'sb-mod'},
    P_EMOTE:  {type: 'layer', to: 'emoticon', w: 1, text: ':3', cls: 'sb-mod', small: true},
    P_PAD:    {type: 'layer', to: 'gamepad',  w: 1, text: '🎮', cls: 'sb-mod'},
    P_VAULT:  {type: 'layer', to: 'vault',    w: 1, text: '🔑', cls: 'sb-mod'},
    SPACE15:  {type: 'space', w: 1.5, text: '', cls: ''},
    HIDE:     {type: 'hide',  w: 1,   icon: 'go-down-symbolic', cls: 'sb-mod'},
    SPACE:    {type: 'space', w: 3,   text: '', cls: ''},
    SPACE_P:  {type: 'space', w: 2.5, text: '', cls: ''},
    ENTER:    {type: 'enter', w: 1.5, text: '⏎', cls: 'sb-enter'},
    ENTER25:  {type: 'enter', w: 2.5, text: '⏎', cls: 'sb-enter'},
    BKSP25:   {type: 'bksp',  w: 2.5, text: '⌫', cls: 'sb-mod'},
    SPACE2:   {type: 'space', w: 2,   text: '', cls: ''},
    SPACE35:  {type: 'space', w: 3.5, text: '', cls: ''},
    FN:       {type: 'layer', to: 'keys', w: 1, text: 'Fn', cls: 'sb-mod', small: true},
    SYM_K:    {type: 'layer', to: 'sym1', w: 1.5, text: '?123', cls: 'sb-mod', small: true},

    // laptop keys
    TAB:      {type: 'keyval', key: 'Tab', w: 1, text: 'Tab', cls: 'sb-mod', small: true},
    TAB15:    {type: 'keyval', key: 'Tab', w: 1.5, text: 'Tab', cls: 'sb-mod', small: true},
    ESC:      {type: 'keyval', key: 'Escape', w: 1, text: 'Esc', cls: 'sb-mod', small: true},
    INS:      {type: 'keyval', key: 'Insert', w: 1, text: 'Ins', cls: 'sb-mod', small: true},
    DEL:      {type: 'keyval', key: 'Delete', w: 1, text: 'Del', cls: 'sb-mod', small: true, repeat: true},
    DEL15:    {type: 'keyval', key: 'Delete', w: 1.5, text: 'Del', cls: 'sb-mod', small: true, repeat: true},
    HOME15:   {type: 'keyval', key: 'Home', w: 1.5, text: 'Home', cls: 'sb-mod', small: true},
    END15:    {type: 'keyval', key: 'End', w: 1.5, text: 'End', cls: 'sb-mod', small: true},
    PGUP15:   {type: 'keyval', key: 'Page_Up', w: 1.5, text: 'PgUp', cls: 'sb-mod', small: true, repeat: true},
    PGDN15:   {type: 'keyval', key: 'Page_Down', w: 1.5, text: 'PgDn', cls: 'sb-mod', small: true, repeat: true},
    ENTER4:   {type: 'enter', w: 4, text: '⏎', cls: 'sb-enter'},
    GAP:      {type: 'noop', w: 1, text: '', cls: 'sb-gap'},
    HOME:     {type: 'keyval', key: 'Home', w: 1, text: 'Home', cls: 'sb-mod', small: true},
    END:      {type: 'keyval', key: 'End', w: 1, text: 'End', cls: 'sb-mod', small: true},
    PGUP:     {type: 'keyval', key: 'Page_Up', w: 1, text: 'PgUp', cls: 'sb-mod', small: true, repeat: true},
    PGDN:     {type: 'keyval', key: 'Page_Down', w: 1, text: 'PgDn', cls: 'sb-mod', small: true, repeat: true},
    PRTSC:    {type: 'keyval', key: 'Print', w: 1, text: 'PrtSc', cls: 'sb-mod', small: true},
    MENU:     {type: 'keyval', key: 'Menu', w: 1, text: 'Menu', cls: 'sb-mod', small: true},
    CAPS15:   {type: 'capslock', w: 1.5, text: 'Caps', cls: 'sb-mod', small: true},
    UP:       {type: 'keyval', key: 'Up', w: 1, text: '↑', cls: 'sb-mod', repeat: true},
    DOWN:     {type: 'keyval', key: 'Down', w: 1, text: '↓', cls: 'sb-mod', repeat: true},
    LEFT:     {type: 'keyval', key: 'Left', w: 1, text: '←', cls: 'sb-mod', repeat: true},
    RIGHT:    {type: 'keyval', key: 'Right', w: 1, text: '→', cls: 'sb-mod', repeat: true},
    // hold-to-use modifiers: down while your finger is on them, like a real key
    H_CTRL:   {type: 'holdmod', key: 'Control_L', text: 'Ctrl', cls: 'sb-mod', small: true},
    H_ALT:    {type: 'holdmod', key: 'Alt_L', text: 'Alt', cls: 'sb-mod', small: true},
    H_SUPER:  {type: 'holdmod', key: 'Super_L', text: 'Super', cls: 'sb-mod', small: true},
    H_SHIFT:  {type: 'holdmod', key: 'Shift_L', text: 'Shift', cls: 'sb-mod', small: true},
    H_TAB:    {type: 'keyval', key: 'Tab', text: 'Tab', cls: 'sb-mod', small: true},
    CAPSK:    {type: 'capslock', text: 'Caps', cls: 'sb-mod', small: true},
    // sticky modifiers: tap = next key only, double-tap = locked
    M_SHIFT:  {type: 'mod', key: 'Shift_L', w: 2.5, text: 'Shift', cls: 'sb-mod', small: true},
    M_CTRL:   {type: 'mod', key: 'Control_L', w: 2.5, text: 'Ctrl', cls: 'sb-mod', small: true},
    M_SUPER:  {type: 'mod', key: 'Super_L', w: 2.5, text: 'Super', cls: 'sb-mod', small: true},
    M_ALT:    {type: 'mod', key: 'Alt_L', w: 2.5, text: 'Alt', cls: 'sb-mod', small: true},
};
for (let i = 1; i <= 12; i++)
    SPECIAL[`F${i}`] = {type: 'keyval', key: `F${i}`, w: 1, text: `F${i}`, cls: 'sb-mod', small: true};

const keyvalOf = name => Clutter[`KEY_${name}`];

const BOTTOM_LETTERS = ['SYM', 'EMOJI', ',', 'SPACE', '.', 'HIDE', 'ENTER'];
const BOTTOM_SYMBOLS = ['ABC', 'EMOJI', 'FN', ',', 'SPACE2', '.', 'HIDE', 'ENTER'];
const BOTTOM_PANELS = ['ABC', 'P_EMOJI', 'P_EMOTE', 'P_VAULT', 'P_PAD', 'SPACE15', 'HIDE', 'BKSP2'];

const LAYERS = {
    letters: [
        {keys: [...'1234567890'], weight: 0.8, cls: 'sb-num', numberRow: true},
        {keys: [...'qwertyuiop']},
        {keys: ['TAB', ...'asdfghjkl']},
        {keys: ['SHIFT', ...'zxcvbnm', 'BKSP']},
        {keys: BOTTOM_LETTERS},
    ],
    // Fn page: function keys, navigation and sticky modifiers
    keys: [
        {keys: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'], weight: 0.8, keyW: 10 / 12},
        {keys: ['TAB15', 'HOME', 'PGUP', 'INS', 'UP', 'DEL', 'PRTSC', 'MENU', 'BKSP']},
        {keys: ['CAPS15', 'END', 'PGDN', 'LEFT', 'DOWN', 'RIGHT', 'ESC', 'ENTER25']},
        {keys: ['M_SHIFT', 'M_CTRL', 'M_SUPER', 'M_ALT']},
        {keys: ['ABC', 'SYM_K', 'EMOJI', 'SPACE35', 'HIDE', 'ENTER']},
    ],
    sym1: [
        {keys: [...'1234567890'], weight: 0.8, cls: 'sb-num'},
        {keys: [...'@#$_&-+()/']},
        {keys: [...'%*"\':;!?='], indent: 0.5},
        {keys: ['MORE', ...'<>[]{}\\', 'BKSP']},
        {keys: BOTTOM_SYMBOLS},
    ],
    sym2: [
        {keys: [...'~`|•√π÷×¶∆'], weight: 0.8, cls: 'sb-num'},
        {keys: [...'£¥€¢^°©®™✓']},
        {keys: [...'§¤«»¡¿…–—'], indent: 0.5},
        {keys: ['SYM_BACK', ...'½¼¾±≠≤≥', 'BKSP']},
        {keys: BOTTOM_SYMBOLS},
    ],
};
const PANEL_LAYERS = ['emoji', 'emoticon', 'gamepad', 'vault'];

// Virtual Xbox 360 controller (see helper/virtual_pad.py)
const PAD_BTN = {
    A: 0x130, B: 0x131, X: 0x133, Y: 0x134, LB: 0x136, RB: 0x137,
    BACK: 0x13a, START: 0x13b, GUIDE: 0x13c, L3: 0x13d, R3: 0x13e,
};
const PAD_STICK = {L: [0x00, 0x01], R: [0x03, 0x04]};   // [X axis, Y axis]
const EV_KEY = 1, EV_ABS = 3, ABS_HAT0X = 0x10, ABS_HAT0Y = 0x11;

const LONG_PRESS = {
    a: [...'àáâäæãåā'],
    c: [...'çćč'],
    e: [...'èéêëēęė'],
    i: [...'îïíīįì'],
    l: [...'ł'],
    n: [...'ñń'],
    o: [...'ôöòóœøōõ'],
    s: [...'ßśš'],
    u: [...'ûüùúū'],
    y: [...'ÿ'],
    z: [...'žźż'],
    '.': [...',?!\'":;-…'],
    '-': [...'_–—·'],
    '$': [...'€£¥¢₹'],
    '?': [...'¿'],
    '!': [...'¡'],
};
const TOP_ROW_DIGITS = {q: '1', w: '2', e: '3', r: '4', t: '5', y: '6', u: '7', i: '8', o: '9', p: '0'};
// Gboard's "long press for symbols" layout (top row shows digits instead when there's no number row).
const GBOARD_SYMBOLS = {
    q: '%', w: '^', e: '~', r: '|', t: '[', y: ']', u: '<', i: '>', o: '{', p: '}',
    a: '@', s: '#', d: '&', f: '*', g: '-', h: '+', j: '=', k: '(', l: ')',
    z: '_', x: '$', c: '"', v: '\'', b: ':', n: ';', m: '/',
};

const SKIN_TONES = ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'];

const isLetter = ch => ch.toLowerCase() !== ch.toUpperCase();
const nowMs = () => GLib.get_monotonic_time() / 1000;

function sequenceId(seq) {
    if (!seq)
        return 'mouse';
    try {
        if (typeof seq.get_slot === 'function')
            return `t${seq.get_slot()}`;
    } catch (e) {
        // fall through
    }
    return seq;
}

function matchCase(word, typed) {
    if (typed.length > 1 && typed === typed.toUpperCase() && typed !== typed.toLowerCase())
        return word.toUpperCase();
    if (typed && typed[0] !== typed[0].toLowerCase())
        return word[0].toUpperCase() + word.slice(1);
    return word;
}

const SKIN_RE = /[\u{1F3FB}-\u{1F3FF}]/gu;
const baseEmoji = e => e.replace(SKIN_RE, '');

function skinVariants(emoji) {
    const cps = [...baseEmoji(emoji)];
    let rest = cps.slice(1);
    if (rest[0] === '️')
        rest = rest.slice(1);
    return [cps.join(''), ...SKIN_TONES.map(t => cps[0] + t + rest.join(''))];
}

function loadJson(path) {
    try {
        const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
        console.error(`[SwipeBoard] could not load ${path}: ${e.message}`);
        return [];
    }
}


// ---------------------------------------------------------------------------
// The keyboard
// ---------------------------------------------------------------------------
class SwipeBoard {
    constructor(engine, settings, extPath, openPrefs) {
        this._engine = engine;
        this._openPrefs = openPrefs;
        this._settings = settings;
        this.cfg = {};
        this._loadConfig();
        this._settingsId = settings.connect('changed', (_s, key) => this._onSettingChanged(key));

        this._emoji = loadJson(GLib.build_filenamev([extPath, 'data', 'emoji.json']));
        this._skinEmoji = new Set();
        for (const c of this._emoji) {
            for (const e of c.emojis) {
                if (e[2])
                    this._skinEmoji.add(e[0]);
            }
        }
        this._emoticons = loadJson(GLib.build_filenamev([extPath, 'data', 'emoticons.json']));

        this.actor = new St.Widget({
            style_class: 'sb-keyboard',
            reactive: true,
            visible: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        this.actor.connect('touch-event', (_a, ev) => this._onTouchEvent(ev));
        this.actor.connect('button-press-event', (_a, ev) => this._onPointer(ev, 'press'));
        this.actor.connect('motion-event', (_a, ev) => this._onPointer(ev, 'move'));
        this.actor.connect('button-release-event', (_a, ev) => this._onPointer(ev, 'release'));
        this._applyTheme();

        const seat = Clutter.get_default_backend().get_default_seat();
        this._vdev = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        // a virtual mouse, for the keyboard-and-mouse game layout
        this._vptr = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._gameHeld = new Map();     // 'k<keyval>' / 'm<button>' -> held by the game layout

        // Recently copied text, kept in memory only (never saved).
        this._clips = [];
        this._selection = global.display.get_selection();
        this._selectionId = this._selection.connect('owner-changed',
            (_s, type, source) => this._onClipboardChanged(type, source));
        this._focusId = global.display.connect('notify::focus-window', () => {
            this._lastFocus = null;
            this._history = '';
            this._lastSwipe = null;
            this._lastSpace = 0;
            this._vaultConfirm = null;
            if (this._shown)
                this._clearSuggestions();
            if (this._shown && this._vaultVisible() && this._target !== 'vault' && !this._holdingKeys())
                this._buildKeys();
        });

        this._layer = 'letters';
        this._target = 'app';
        this._shift = 'off';           // off | once | lock
        this._lastShiftTap = 0;
        this._mods = new Map();          // modifier keyval -> 'once' | 'lock'
        this._modTaps = new Map();
        this._lastSpace = 0;
        this._history = '';            // what we typed since the field got focus
        this._autoCap = true;
        this._sensitive = false;
        this._lastFocus = null;

        this._sugg = {kind: null, slotWords: ['', '', '']};
        this._suggKeys = [];
        this._lastSwipe = null;
        this._swipeSeq = 0;
        this._flashTimer = 0;
        this._trail = null;
        this._trailPoints = null;

        this._emojiView = {cat: -1, page: 0};       // -1 = recents
        this._sideEmojiView = {cat: -1, page: 0};
        this._sideEmoteView = {cat: -1, page: 0};
        this._emoteView = {cat: -1, page: 0};       // -1 = my emoticons

        this._keys = [];
        this._rows = [];
        this._pointers = new Map();
        this._shown = false;
        this._inChrome = false;
        this._chromeMode = null;
        this._strip = null;
        this._side = null;
        this._stripKeys = [];
        this._sideKeys = [];
        this._zoneKeys = [];
        this._padState = null;
        this._unredirectOff = false;

        // Bitwarden (🔑): see vault.js. Only names / usernames / websites are kept here.
        this._vault = new Vault();
        this._vaultQuery = '';
        this._vaultSel = null;          // id of the login being shown
        this._vaultPage = 0;
        this._vaultConfirm = null;      // {id, what, until}: tap again to fill an unmatched window
        this._vaultNote = '';           // status line on the 🔑 page
        this._vaultLockTimer = 0;
        this._offerSeq = 0;
    }

    get visible() {
        return this._shown;
    }

    // ----- settings --------------------------------------------------------

    _loadConfig() {
        for (const [key, [prop, kind]] of Object.entries(SETTINGS)) {
            switch (kind) {
            case 'double':
                this.cfg[prop] = this._settings.get_double(key);
                break;
            case 'boolean':
                this.cfg[prop] = this._settings.get_boolean(key);
                break;
            case 'int':
                this.cfg[prop] = this._settings.get_int(key);
                break;
            case 'strv':
                this.cfg[prop] = this._settings.get_strv(key);
                break;
            default:
                this.cfg[prop] = this._settings.get_string(key);
            }
        }
    }

    _onSettingChanged(key) {
        if (key === 'forget-request') {
            this._engine?.send({type: 'forget'});
            return;
        }
        if (key === 'recent-emoji')
            return;
        this._loadConfig();
        if (key === 'theme')
            this._applyTheme();
        if (this._shown)
            this.relayout();
    }

    // Sizes are worked out in stage pixels, but St multiplies CSS px and icon
    // sizes by the display scale (2 on a 200% screen), so divide it back out.
    _cssPx(stagePx, text = true) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        const user = text ? (this.cfg.textScale || 1) : 1;
        return Math.max(6, Math.round(stagePx * user / scale));
    }

    _applyTheme() {
        for (const t of ['dark', 'light', 'black'])
            this.actor.remove_style_class_name(`sb-theme-${t}`);
        this.actor.add_style_class_name(`sb-theme-${this.cfg.theme || 'dark'}`);
    }

    // ----- show / hide -----------------------------------------------------

    show() {
        // Some apps (Chromium/Electron) re-announce the same text field on every
        // edit or cursor move. Resetting then would wipe what we just typed, so
        // corrections would stop working. Only reset for a new field.
        let focus = null;
        try {
            focus = Main.inputMethod?.currentFocus ?? null;
        } catch (e) {}
        const full = !this._shown || focus !== this._lastFocus;
        const prevLayer = this._layer;
        this._refreshContext(full);
        this._lastFocus = focus;
        if (this._shown) {
            // Already up (e.g. Tab moved to the next field). Don't rebuild the
            // keys: that would drop fingers still held on Shift / Ctrl etc.
            if (this._layer !== prevLayer && !this._holdingKeys())
                this._buildKeys();
            else
                this._updateShiftVisuals();
            this._renderSuggestions();
            return;
        }
        this._shown = true;
        this.relayout();
        this.actor.show();
    }

    // Windows are pushed up so the keyboard never covers them.
    _syncChrome() {
        const lm = Main.layoutManager;
        const struts = this.cfg.resizeWindows;
        const mode = `${struts}`;
        if (this._inChrome && this._chromeMode === mode)
            return;
        this._removeChrome();
        const add = (lm.addTopChrome ?? lm.addChrome).bind(lm);
        add(this.actor, {affectsStruts: struts, affectsInputRegion: true});
        this._inChrome = true;
        this._chromeMode = mode;
    }

    // The Activities overview lays itself out over the whole screen height
    // (it only allows for the top bar, not space reserved at the bottom), so
    // its bottom — the dash, page dots — ends up behind the keyboard. Give
    // its contents a bottom margin while the keyboard is up.
    _setOverviewInset(px) {
        const controls = Main.overview?._overview?._controls;
        if (!controls || this._overviewInset === px)
            return;
        try {
            controls.margin_bottom = px;
            this._overviewInset = px;
        } catch (e) {
            console.warn(`[SwipeBoard] overview inset: ${e.message}`);
        }
    }

    _removeChrome() {
        const lm = Main.layoutManager;
        if (this._inChrome) {
            lm.removeChrome(this.actor);
            this._inChrome = false;
        }
    }

    hide() {
        if (!this._shown)
            return;
        this._shown = false;
        this._cancelAll();
        this._clearSuggestions();
        this._lastSwipe = null;
        this._target = 'app';
        this._releaseAllMods();
        this._releaseGameHeld();
        this._syncUnredirect(false);
        this._setOverviewInset(0);
        this.actor.hide();
        this._removeChrome();
    }

    toggle() {
        if (this._shown)
            this.hide();
        else
            this.show();
    }

    destroy() {
        this.hide();
        if (this._flashTimer) {
            GLib.Source.remove(this._flashTimer);
            this._flashTimer = 0;
        }
        if (this._modalCheck)
            GLib.Source.remove(this._modalCheck);
        if (this._vaultLockTimer)
            GLib.Source.remove(this._vaultLockTimer);
        this._vaultLockTimer = 0;
        for (const t of ['_vaultNoteTimer', '_vaultConfirmTimer']) {
            if (this[t])
                GLib.Source.remove(this[t]);
            this[t] = 0;
        }
        // also runs when the screen locks (GNOME turns extensions off then)
        this._vault.destroy();
        this._vault = null;
        this._settings.disconnect(this._settingsId);
        this._selection.disconnect(this._selectionId);
        global.display.disconnect(this._focusId);
        this._vdev = null;
        this._vptr = null;
        this.actor.destroy();
        this.actor = null;
    }

    // Look at the focused text field: what kind of input it wants and
    // whether we're at the start of a sentence.
    // full = false: same text field announced again — update the field type
    // but keep what we know about the text just typed.
    _refreshContext(full = true) {
        // GNOME keeps the field's purpose and hints as IBus values (see
        // js/misc/inputMethod.js), not Clutter ones.
        const im = Main.inputMethod;
        const P = IBus.InputPurpose;
        const H = IBus.InputHints;
        let purpose, hints = 0;
        try {
            purpose = im?._purpose;
            hints = im?._hints ?? 0;
        } catch (e) {}

        const noCapPurposes = [P.DIGITS, P.NUMBER, P.PHONE, P.URL, P.EMAIL,
            P.PASSWORD, P.PIN, P.TERMINAL].filter(v => v !== undefined);
        const numericPurposes = [P.DIGITS, P.NUMBER, P.PHONE].filter(v => v !== undefined);
        const secretPurposes = [P.PASSWORD, P.PIN].filter(v => v !== undefined);

        this._sensitive = secretPurposes.includes(purpose) || !!(hints & (H.PRIVATE ?? 0));
        this._passwordField = purpose === P.PASSWORD || purpose === P.PIN;
        this._loginField = this._passwordField || purpose === P.EMAIL;
        this._autoCap = this.cfg.autoCapitalize && !noCapPurposes.includes(purpose);
        this._capIAllowed = !noCapPurposes.includes(purpose);
        if (!full)
            return;
        if (this._target === 'app' && !PANEL_LAYERS.includes(this._layer))
            this._layer = numericPurposes.includes(purpose) ? 'sym1' : 'letters';
        this._history = '';
        this._lastSpace = 0;
        this._lastSwipe = null;
        this._clearSuggestions();

        const before = this._textBefore();
        if (this._shift !== 'lock') {
            const sentenceStart = before === null || /^\s*$|[.!?]\s+$/.test(before);
            this._shift = this._autoCap && sentenceStart ? 'once' : 'off';
        }
        this._offerVault();
    }

    // ----- layout ----------------------------------------------------------

    relayout() {
        const lm = Main.layoutManager;
        const mon = lm.keyboardMonitor ?? lm.primaryMonitor;
        if (!mon || !this.actor)
            return;
        const landscape = mon.width >= mon.height;
        const longSide = Math.max(mon.width, mon.height);
        const shortSide = Math.min(mon.width, mon.height);
        let h = Math.round(mon.height * (landscape ? this.cfg.heightLandscape : this.cfg.heightPortrait));
        let x = mon.x, w = mon.width;
        this._strip = null;
        this._side = null;
        this._kbX = 0;
        this._kbW = mon.width;
        // The controller always uses the whole width (the keyboard is hidden).
        if (this.cfg.oneHanded && this._layer !== 'gamepad') {
            // Same physical size in landscape and portrait, so it fits your thumb either way.
            h = Math.round(shortSide * this.cfg.heightLandscape);
            const kbW = Math.round(Math.min(mon.width * 0.9, longSide * this.cfg.oneHandWidth));
            const right = this.cfg.oneHandSide !== 'left';
            w = mon.width;
            x = mon.x;
            this._kbW = kbW;
            if (right) {
                this._kbX = w - kbW;
                this._side = {x: 0, w: w - kbW};
            } else {
                this._kbX = 0;
                this._side = {x: kbW, w: w - kbW};
            }
        }
        if (this._shown)
            this._syncChrome();
        this.actor.set_position(x, mon.y + mon.height - h);
        this.actor.set_size(w, h);
        this._width = w;
        this._height = h;
        this._setOverviewInset(this._shown ? h : 0);
        this._buildKeys();
    }

    _clearKeys() {
        this._cancelAll();
        for (const k of this._keys)
            k.actor?.destroy();
        this._trail?.destroy();
        this._trail = null;
        this._keys = [];
        this._rows = [];
        this._suggKeys = [];
        this._stripKeys = [];
        this._sideKeys = [];
        this._zoneKeys = [];
    }

    // Creates the actor for a key and registers it.
    _addKey(key, rowInfo, {fontScale = 0.4, gap = TUNING.gap, iconScale = 0.32} = {}) {
        const bin = new St.Bin({style_class: `sb-key ${key.cls ?? ''}`.trim()});
        if (key.icon && key.text) {
            // icon with a caption underneath
            const box = new St.BoxLayout({vertical: true, x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER});
            box.add_child(new St.Icon({
                icon_name: key.icon,
                style_class: 'sb-key-icon',
                icon_size: this._cssPx(Math.min(key.h * 0.34, key.w * 0.3), false),
                x_align: Clutter.ActorAlign.CENTER,
            }));
            key.label = new St.Label({
                text: key.text,
                style: `font-size: ${this._cssPx(key.h * fontScale)}px; margin-top: 4px;`,
                x_align: Clutter.ActorAlign.CENTER,
            });
            box.add_child(key.label);
            bin.set_child(box);
        } else if (key.icon) {
            bin.set_child(new St.Icon({
                icon_name: key.icon,
                style_class: 'sb-key-icon',
                icon_size: this._cssPx(Math.min(key.h, key.w) * iconScale, false),
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        } else {
            key.label = new St.Label({
                text: key.text ?? '',
                style: `font-size: ${this._cssPx(key.h * fontScale)}px;`,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            // Emoji must never collapse to "…"
            if (key.type === 'emoji' || key.type === 'tab')
                key.label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            bin.set_child(key.label);
        }
        bin.set_position(Math.round(key.x + gap / 2), Math.round(key.y + gap / 2));
        bin.set_size(Math.max(1, Math.round(key.w - gap)), Math.max(1, Math.round(key.h - gap)));
        key.actor = bin;
        this.actor.add_child(bin);
        this._keys.push(key);
        rowInfo?.keys.push(key);
        return key;
    }

    _buildKeys() {
        this._clearKeys();
        const pad = TUNING.padding;
        const unit = (this._kbW - 2 * pad) / 10;
        this._unit = unit;
        this._innerW = this._kbW - 2 * pad;
        this._left = this._kbX + pad;

        const textLayer = !PANEL_LAYERS.includes(this._layer);
        let rows = textLayer ? LAYERS[this._layer] : null;
        if (textLayer && this._layer === 'letters' && !this.cfg.numberRow)
            rows = rows.filter(r => !r.numberRow);

        // Row height is the same on every page so the keyboard doesn't jump around.
        const sw = TUNING.suggestionRowWeight;
        const fullRows = this.cfg.numberRow ? 4.8 : 4;
        const rowUnit = (this._height - 2 * pad) / (sw + fullRows);
        this._rowUnit = rowUnit;

        const topH = rowUnit * sw;
        const topRow = {y: pad, h: topH, keys: []};
        this._rows.push(topRow);
        let y = pad + topH;

        if (textLayer) {
            this._buildSuggestionBar(topRow);
            // stretch rows to fill the space
            const weight = rows.reduce((s, r) => s + (r.weight ?? 1), 0);
            const scale = fullRows / weight;
            for (const row of rows)
                y = this._buildKeyRow(row, y, rowUnit * (row.weight ?? 1) * scale);
        } else {
            const bottomH = rowUnit;
            const contentH = this._height - pad - y - bottomH;
            if (this._layer === 'gamepad')
                this._buildGamepad(this._left, pad, this._innerW, this._height - 2 * pad, true);
            else if (this._layer === 'emoji')
                this._buildEmojiPanel(topRow, y, contentH);
            else if (this._layer === 'vault')
                this._buildVault(this._left, y, this._innerW, contentH, false, topRow);
            else
                this._buildEmoticonPanel(topRow, y, contentH);
            if (this._layer !== 'gamepad')
                this._buildKeyRow({keys: BOTTOM_PANELS}, y + contentH, bottomH);
            for (const k of this._keys) {
                if (k.type === 'layer' && k.to === this._layer)
                    k.actor.add_style_class_name('sb-active');
            }
        }

        // Frame of the letter keys, used to normalise swipe coordinates.
        const letterKeys = this._keys.filter(k => k.type === 'char' && /^[a-z]$/.test(k.ch));
        if (letterKeys.length === 26) {
            const x0 = Math.min(...letterKeys.map(k => k.x));
            const x1 = Math.max(...letterKeys.map(k => k.x + k.w));
            const y0 = Math.min(...letterKeys.map(k => k.y));
            const y1 = Math.max(...letterKeys.map(k => k.y + k.h));
            this._letterFrame = {x: x0, y: y0, w: x1 - x0, h: y1 - y0};
        } else {
            this._letterFrame = null;
        }

        if (this.cfg.showSwipeTrail && textLayer) {
            this._trail = new St.DrawingArea({reactive: false});
            this._trail.set_position(0, 0);
            this._trail.set_size(this._width, this._height);
            this._trail.connect('repaint', area => this._paintTrail(area));
            this.actor.add_child(this._trail);
        }

        if (this._side)
            this._buildSidePanel();

        this._updateShiftVisuals();
        this._updateModVisuals();
        this._renderSuggestions();
        this._syncUnredirect(this._shown && this._gamepadVisible());
    }

    // ----- one-handed side panel -------------------------------------------

    _addSideKey(key, opts) {
        const k = this._addKey(key, null, opts);
        this._sideKeys.push(k);
        return k;
    }

    _sidePanel() {
        const p = this.cfg.oneHandPanel;
        return ['symbols', 'numpad', 'emoji', 'emoticon', 'clipboard', 'system', 'vault'].includes(p) ? p : 'emoji';
    }

    _buildSidePanel() {
        const pad = TUNING.padding;
        const sx = this._side.x + pad;
        const sw = this._side.w - 2 * pad;
        const topH = this._rowUnit * TUNING.suggestionRowWeight;
        const panel = this._sidePanel();

        const tabs = [['symbols', '?123'], ['numpad', 'F+NUM'], ['emoji', '☺'], ['emoticon', ':3'],
            ['clipboard', '📋'], ['system', '🔊'], ['vault', '🔑'], ['gamepad', '🎮']];
        // layout tools at the outer end of the tab row: ⚙ settings, ⇄ switch side, ▭ full width
        // Tools sit at the panel's inner edge, next to the keyboard.
        const toolW = Math.min(topH * 1.6, sw * 0.08);
        const toolsW = toolW * 4 + 12;
        const tabW = (sw - toolsW) / tabs.length;
        const right = this.cfg.oneHandSide !== 'left';   // keyboard on the right -> panel on the left
        const tabsX = right ? sx : sx + toolsW;
        const toolsX = right ? sx + sw - toolsW + 12 : sx;
        tabs.forEach(([value, text], i) => {
            this._addSideKey({type: 'sidetab', panel: value, text, x: tabsX + i * tabW, y: pad, w: tabW, h: topH,
                cls: `sb-tab ${value === panel ? 'sb-active' : ''}`}, {fontScale: 0.4, gap: 4});
        });
        [
            this._pinSpec(),
            {type: 'settings', icon: 'emblem-system-symbolic'},
            {type: 'onehand-swap', text: '⇄'},
            {type: 'onehand-full', text: '▭'},
        ].forEach((t, i) => {
            this._addSideKey({...t, x: toolsX + i * toolW, y: pad, w: toolW, h: topH,
                cls: `sb-tool ${t.active ? 'sb-active' : ''}`}, {fontScale: 0.5, iconScale: 0.5, gap: 4});
        });

        const y = pad + topH;
        const contentH = this._height - pad - y;
        if (panel === 'numpad')
            this._buildSideKeys(sx, y, sw, contentH);
        else if (panel === 'symbols')
            this._buildSideSymbols(sx, y, sw, contentH);
        else if (panel === 'clipboard')
            this._buildClipboard(sx, y, sw, contentH);
        else if (panel === 'system')
            this._buildSystem(sx, y, sw, contentH);
        else if (panel === 'vault')
            this._buildVault(sx, y, sw, contentH, true);
        else if (panel === 'gamepad')
            this._buildGamepad(sx, y, sw, contentH, false);
        else
            this._buildSidePage(panel, sx, y, sw, contentH);
    }

    // Runs a page builder inside the side panel's area and claims the keys it makes.
    _inSideRegion(left, innerW, build) {
        const saved = [this._left, this._innerW, this._rows, this._unit];
        const start = this._keys.length;
        this._left = left;
        this._innerW = innerW;
        this._unit = innerW / 10;
        this._rows = [];
        try {
            build();
        } finally {
            for (const k of this._keys.slice(start)) {
                if (k.type === 'deco')
                    continue;
                k.side = true;
                this._sideKeys.push(k);
            }
            [this._left, this._innerW, this._rows, this._unit] = saved;
        }
    }

    // Emoji or emoticon page inside the side panel (with its own tab row).
    _buildSidePage(kind, x, y, w, h) {
        const tabsH = this._rowUnit * TUNING.suggestionRowWeight;
        this._sideGeom = {contentH: h - tabsH, innerW: w};
        const top = {y, h: tabsH, keys: []};
        this._inSideRegion(x, w, () => {
            if (kind === 'emoji')
                this._buildEmojiPanel(top, y + tabsH, h - tabsH, this._sideEmojiView);
            else
                this._buildEmoticonPanel(top, y + tabsH, h - tabsH, this._sideEmoteView);
        });
    }

    // ?123 tab: the everyday stuff — digits, punctuation, brackets, Tab and arrows.
    _buildSideSymbols(x, y, w, h) {
        const rows = [
            {keys: [...'1234567890']},
            {keys: [...'@#$_&-+()/']},
            {keys: [...'%*"\':;!?=~']},
            // navigation: inverted-T arrows with PgUp / PgDn, Home / End, Del around them
            {keys: ['PGUP15', 'HOME15', 'GAP', 'UP', 'GAP', 'END15', 'BKSP25']},
            {keys: ['PGDN15', 'DEL15', 'LEFT', 'DOWN', 'RIGHT', 'ENTER4']},
        ];
        const rh = h / rows.length;

        const colW = this._buildModColumn(x, y, w, h, rh);

        // Symbols to the right; don't let keys get absurdly wide on a big panel.
        const restX = x + colW + 8;
        const restW = w - colW - 8;
        const kw = Math.min(restW, rh * 1.6 * 10);
        this._inSideRegion(restX + (restW - kw) / 2, kw, () => {
            rows.forEach((row, i) => this._buildKeyRow(row, y + i * rh, rh));
        });
    }

    // F+NUM tab: function keys, navigation and modifiers on the left, number pad on the right.
    _buildSideKeys(x, y, w, h) {
        const numW = Math.min(w * 0.42, h * 1.6);
        const keysW = w - numW - 8;
        const rows = [
            {keys: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'], keyW: 10 / 6},
            {keys: ['F7', 'F8', 'F9', 'F10', 'F11', 'F12'], keyW: 10 / 6},
            {keys: ['ESC', 'TAB', 'INS', 'HOME', 'UP', 'END', 'PGUP', 'DEL'], keyW: 10 / 8},
            {keys: ['CAPS15', 'PRTSC', 'MENU', 'LEFT', 'DOWN', 'RIGHT', 'PGDN', 'BKSP'], keyW: 10 / 8},
            {keys: ['M_SHIFT', 'M_CTRL', 'M_SUPER', 'M_ALT']},
        ];
        const rh = h / rows.length;
        this._inSideRegion(x, keysW, () => {
            rows.forEach((row, i) => this._buildKeyRow(row, y + i * rh, rh));
        });
        this._buildNumpad(x + keysW + 8, y, numW, h);
        this._updateModVisuals();
    }

    // 🔊 tab: volume, brightness, media and screenshot. These are
    // the standard media keys, so GNOME shows its usual volume / brightness
    // pop-ups. Volume and brightness repeat while held.
    _buildSystem(x, y, w, h) {
        const rows = [
            [['@back', 'go-previous-symbolic', 'Back'],
                ['@forward', 'go-next-symbolic', 'Forward']],
            [['AudioLowerVolume', 'audio-volume-low-symbolic', 'Volume −', true],
                ['AudioMute', 'audio-volume-muted-symbolic', 'Mute'],
                ['AudioRaiseVolume', 'audio-volume-high-symbolic', 'Volume +', true],
                ['AudioMicMute', 'microphone-sensitivity-muted-symbolic', 'Mic mute']],
            [['MonBrightnessDown', 'display-brightness-symbolic', 'Brightness −', true],
                ['MonBrightnessUp', 'display-brightness-symbolic', 'Brightness +', true],
                ['@screenshot', 'camera-photo-symbolic', 'Screenshot'],
                this._rotationLocked()
                    ? ['@rotation', 'rotation-locked-symbolic', 'Rotation locked', false, true]
                    : ['@rotation', 'rotation-allowed-symbolic', 'Rotation auto']],
            [['AudioPrev', 'media-skip-backward-symbolic', 'Previous'],
                ['AudioPlay', 'media-playback-start-symbolic', 'Play / Pause'],
                ['AudioNext', 'media-skip-forward-symbolic', 'Next'],
                ['AudioStop', 'media-playback-stop-symbolic', 'Stop']],
        ];
        const gw = Math.min(w, h / rows.length * 2.4 * 4);
        const gx = x + (w - gw) / 2;
        const ch = h / rows.length;
        rows.forEach((row, r) => {
            const cw = gw / row.length;   // each row fills the width
            row.forEach(([action, icon, text, repeat, active], c) => {
                this._addSideKey({type: 'sysk', action, icon, text, repeat: !!repeat,
                    x: gx + c * cw, y: y + r * ch, w: cw, h: ch,
                    cls: `sb-mod sb-pad ${active ? 'sb-pad-on' : ''}`}, {fontScale: 0.14});
            });
        });
    }

    // GNOME's rotation lock (the same switch as in quick settings)
    _rotationSettings() {
        if (this._rotSettings === undefined) {
            const id = 'org.gnome.settings-daemon.peripherals.touchscreen';
            const src = Gio.SettingsSchemaSource.get_default();
            this._rotSettings = src?.lookup(id, true) ? new Gio.Settings({schema_id: id}) : null;
        }
        return this._rotSettings;
    }

    _rotationLocked() {
        return this._rotationSettings()?.get_boolean('orientation-lock') ?? false;
    }

    _systemAction(action) {
        if (action === '@rotation') {
            const rs = this._rotationSettings();
            if (!rs) {
                this._flash('Rotation lock isn\'t available on this system');
                return;
            }
            rs.set_boolean('orientation-lock', !rs.get_boolean('orientation-lock'));
            this._buildKeys();
            return;
        }
        if (action === '@back' || action === '@forward') {
            this._holdOpen();
            this._sendCombo(Clutter.KEY_Alt_L, action === '@back' ? Clutter.KEY_Left : Clutter.KEY_Right);
            return;
        }
        if (action === '@screenshot') {
            // get the keyboard out of the picture first
            this.hide();
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                this._sendKeyval(Clutter.KEY_Print);
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        this._holdOpen();
        this._sendKeyval(keyvalOf(action));
    }

    _buildNumpad(x, y, w, h) {
        const rows = [
            ['7', '8', '9', '/', '⌫'],
            ['4', '5', '6', '*', '('],
            ['1', '2', '3', '-', ')'],
            ['0', '.', '=', '+', '⏎'],
        ];
        // keep keys roughly square-ish on a wide panel
        const cellH = h / rows.length;
        const gridW = Math.min(w, cellH * 2.2 * rows[0].length);
        const x0 = x + (w - gridW) / 2;
        const cellW = gridW / rows[0].length;
        rows.forEach((row, r) => row.forEach((t, c) => {
            const base = {x: x0 + c * cellW, y: y + r * cellH, w: cellW, h: cellH};
            let key;
            if (t === '⌫')
                key = {...base, type: 'bksp', text: t, cls: 'sb-mod'};
            else if (t === '⏎')
                key = {...base, type: 'enter', text: t, cls: 'sb-enter'};
            else
                key = {...base, type: 'char', ch: t, text: t, cls: /\d/.test(t) ? '' : 'sb-mod'};
            this._addSideKey(key, {fontScale: 0.38});
        }));
    }

    // Left edge, laid out like a laptop's: Tab on top, then Caps, Shift, and
    // Ctrl · Super · Alt along the bottom (modifiers are held like real keys).
    // Returns its width.
    _buildModColumn(x, y, w, h, rh = h / 5) {
        const colW = Math.min(w * 0.2, rh * 2.7);
        const colRows = [['H_TAB'], ['CAPSK'], ['H_SHIFT'], ['H_CTRL', 'H_SUPER', 'H_ALT']];
        const ch = h / colRows.length;
        colRows.forEach((row, r) => {
            const kw = colW / row.length;
            row.forEach((t, c) => {
                this._addSideKey({...SPECIAL[t], x: x + c * kw, y: y + r * ch, w: kw, h: ch},
                    {fontScale: row.length > 1 ? 0.22 : 0.26});
            });
        });
        this._updateShiftVisuals();
        return colW;
    }

    _buildClipboard(x, y, w, h) {
        // modifier column on the left, like the ?123 tab
        const modW = this._buildModColumn(x, y, w, h);
        x += modW + 8;
        w -= modW + 8;

        // action row: work on whatever is selected in the app
        const barH = this._rowUnit * 0.85;
        const actions = [['a', 'Select all'], ['x', 'Cut'], ['c', 'Copy'], ['v', 'Paste']];
        const bw = Math.min(w / actions.length, barH * 4);
        const bx = x + (w - bw * actions.length) / 2;
        actions.forEach(([k, text], i) => {
            this._addSideKey({type: 'shortcut', mod: 'Control_L', ch: k, text, x: bx + i * bw, y, w: bw, h: barH,
                cls: k === 'c' ? 'sb-enter' : 'sb-mod'}, {fontScale: 0.32});
        });
        y += barH + 4;
        h -= barH + 4;

        if (!this._clips.length) {
            this._addSideKey({type: 'noop', x, y, w, h, cls: 'sb-message',
                text: 'Text you copy shows up here.\nTap it to paste.'}, {fontScale: Math.min(0.08, 26 / h)});
            return;
        }
        // two columns of recently copied text
        const cols = w > this._rowUnit * 8 ? 2 : 1;
        const perCol = Math.max(2, Math.floor(h / (this._rowUnit * 0.75)));
        const rowH = h / perCol;
        const colW = w / cols;
        this._clips.slice(0, perCol * cols).forEach((text, i) => {
            const c = Math.floor(i / perCol), r = i % perCol;
            const k = this._addSideKey({type: 'clip', clip: text, x: x + c * colW, y: y + r * rowH, w: colW, h: rowH,
                cls: 'sb-clip', text: text.replace(/\s+/g, ' ').trim()}, {fontScale: 0.34, gap: 4});
            k.label.x_align = Clutter.ActorAlign.START;
        });
    }

    _onClipboardChanged(type, source) {
        if (type !== Meta.SelectionType.SELECTION_CLIPBOARD || !source)
            return;
        let mimes = [];
        try {
            mimes = source.get_mimetypes();
        } catch (e) {}
        // Password managers flag secrets; never keep those.
        if (mimes.some(m => /password|secret|x-kde-passwordManagerHint/i.test(m)))
            return;
        if (!mimes.some(m => m.startsWith('text/plain') || ['UTF8_STRING', 'STRING', 'TEXT'].includes(m)))
            return;
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_c, text) => {
            if (!text || !text.trim() || text.length > 5000)
                return;
            this._clips = [text, ...this._clips.filter(t => t !== text)].slice(0, TUNING.maxClips);
            if (this._shown && this._side && this._sidePanel() === 'clipboard' && !this._pointers.size)
                this._buildKeys();
        });
    }

    // ----- on-screen gamepad -----------------------------------------------

    _gamepadVisible() {
        return this._layer === 'gamepad' || (!!this._side && this._sidePanel() === 'gamepad');
    }

    // Fullscreen games can bypass the compositor ("unredirect"), which would
    // hide the controller; keep compositing while it's on screen.
    _syncUnredirect(want) {
        if (want === this._unredirectOff)
            return;
        try {
            if (want)
                global.compositor.disable_unredirect();
            else
                global.compositor.enable_unredirect();
            this._unredirectOff = want;
        } catch (e) {
            console.warn(`[SwipeBoard] unredirect: ${e.message}`);
        }
    }

    _ensurePad() {
        // Only (re)try when we haven't asked yet or the helper wasn't running.
        // A real failure (no permission / no driver) needs setup + a new login.
        if (this._padState !== null && this._padState !== 'noengine')
            return;
        if (!this._engine?.ready) {
            this._padState = 'noengine';
            return;
        }
        this._padState = 'opening';
        const ok = this._engine.request({type: 'pad_open'}, msg => {
            this._padState = msg.ok ? 'ok' : msg.error || 'error';
            if (this._shown && this._gamepadVisible() && !this._pointers.size)
                this._buildKeys();
        });
        if (!ok)
            this._padState = 'noengine';
    }

    _padProblem() {
        switch (this._padState) {
        case 'ok':
        case 'opening':
            return null;
        case 'permission':
            return 'One-time setup needed:\nrun ./setup-gamepad.sh, then log out and in';
        case 'missing':
            return 'Controller driver not loaded:\nrun ./setup-gamepad.sh';
        case 'noengine':
            return 'The controller needs the helper:\nrun ./doctor.sh';
        default:
            return `Controller error: ${this._padState}`;
        }
    }

    _padSend(events) {
        this._engine?.send({type: 'pad', ev: events});
    }

    _deco(actor) {
        this.actor.add_child(actor);
        this._keys.push({type: 'deco', actor, x: 0, y: 0, w: 0, h: 0});
        return actor;
    }

    _circle(cx, cy, d, cls) {
        const a = new St.Widget({
            style_class: cls,
            reactive: false,
            width: Math.round(d),
            height: Math.round(d),
            style: `border-radius: ${this._cssPx(d / 2, false)}px;`,
        });
        a.set_position(Math.round(cx - d / 2), Math.round(cy - d / 2));
        return this._deco(a);
    }

    // withNav: main page (adds ABC / hide); otherwise it lives in the side panel.
    _buildGamepad(x, y, w, h, withNav) {
        if (this.cfg.padLayout === 'voxelkbm') {
            this._buildVoxelKbm(x, y, w, h, withNav);   // plain keys + mouse: no uinput needed
            return;
        }
        this._ensurePad();
        if (this.cfg.padLayout === 'voxelrpg') {
            this._buildVoxelPad(x, y, w, h, withNav);
            return;
        }
        const add = withNav
            ? (k, o) => {
                const key = this._addKey(k, null, o);
                this._zoneKeys.push(key);
                return key;
            }
            : (k, o) => this._addSideKey(k, o);
        const round = (key, d) => {
            key.actor.style = `border-radius: ${this._cssPx(d / 2, false)}px;`;
            return key;
        };

        // shoulder row: LT LB ··· Back Guide Start ··· RB RT
        const sh = Math.max(h * 0.2, 36);
        const sw = w * 0.12;
        add({type: 'pad-trig', axis: 0x02, text: 'LT', x, y, w: sw, h: sh, cls: 'sb-mod sb-pad'}, {fontScale: 0.38});
        add({type: 'pad-btn', btn: 'LB', text: 'LB', x: x + sw, y, w: sw, h: sh, cls: 'sb-mod sb-pad'}, {fontScale: 0.38});
        add({type: 'pad-btn', btn: 'RB', text: 'RB', x: x + w - 2 * sw, y, w: sw, h: sh, cls: 'sb-mod sb-pad'}, {fontScale: 0.38});
        add({type: 'pad-trig', axis: 0x05, text: 'RT', x: x + w - sw, y, w: sw, h: sh, cls: 'sb-mod sb-pad'}, {fontScale: 0.38});
        const midW = Math.min(w * 0.3, sh * 6);
        const midX = x + (w - midW) / 2;
        [['BACK', '⧉'], ['GUIDE', '⊗'], ['START', '≡']].forEach(([btn, text], i) => {
            add({type: 'pad-btn', btn, text, x: midX + i * midW / 3, y, w: midW / 3, h: sh, cls: 'sb-mod sb-pad'},
                {fontScale: 0.45});
        });

        // main area: L stick | D-pad | centre | ABXY | R stick
        const zy = y + sh + 6;
        const zh = y + h - zy;
        const stickW = w * 0.25;
        const padW = w * 0.15;
        const centreW = w - 2 * stickW - 2 * padW;
        let cx = x;
        for (const [stick, zx] of [['L', x], ['R', x + w - stickW]]) {
            const key = add({type: 'pad-stick', stick, x: zx, y: zy, w: stickW, h: zh, cls: 'sb-pad-zone'}, {});
            key.baseD = Math.min(stickW, zh) * 0.85;
            key.knobD = key.baseD * 0.45;
            key.homeX = zx + stickW / 2;
            key.homeY = zy + zh / 2;
            key.base = this._circle(key.homeX, key.homeY, key.baseD, 'sb-stick-base');
            key.knob = this._circle(key.homeX, key.homeY, key.knobD, 'sb-stick-knob');
        }
        cx += stickW;

        // D-pad (one zone, 8 directions; slide between them)
        const dpad = add({type: 'pad-dpad', x: cx, y: zy, w: padW, h: zh, cls: 'sb-pad-zone'}, {});
        const dc = [cx + padW / 2, zy + zh / 2];
        const arm = Math.min(padW, zh) * 0.3;
        const bar = (bx, by, bw, bh) => {
            const a = new St.Widget({style_class: 'sb-dpad-bar', reactive: false,
                width: Math.round(bw), height: Math.round(bh)});
            a.set_position(Math.round(bx), Math.round(by));
            return this._deco(a);
        };
        bar(dc[0] - arm * 1.6, dc[1] - arm * 0.5, arm * 3.2, arm);
        bar(dc[0] - arm * 0.5, dc[1] - arm * 1.6, arm, arm * 3.2);
        dpad.arm = arm;
        cx += padW;

        // centre: L3 R3 (+ ABC / hide on the main page), or a setup message
        const problem = this._padProblem();
        if (problem) {
            add({type: 'noop', x: cx, y: zy, w: centreW, h: withNav ? zh * 0.6 : zh, cls: 'sb-message', text: problem},
                {fontScale: Math.min(0.09, 22 / zh)});
        } else {
            const bh = Math.min(zh / 3, sh);
            add({type: 'pad-btn', btn: 'L3', text: 'L3', x: cx, y: zy, w: centreW / 2, h: bh, cls: 'sb-mod sb-pad'}, {fontScale: 0.38});
            add({type: 'pad-btn', btn: 'R3', text: 'R3', x: cx + centreW / 2, y: zy, w: centreW / 2, h: bh, cls: 'sb-mod sb-pad'}, {fontScale: 0.38});
            add({type: 'padlayout', text: 'Layout: Xbox  ⇄', x: cx, y: zy + bh + 4, w: centreW, h: bh * 0.8,
                cls: 'sb-tool'}, {fontScale: 0.3});
        }
        if (withNav) {
            const bh = Math.min(zh / 3, sh);
            add({...SPECIAL.ABC, x: cx, y: zy + zh - bh, w: centreW / 2, h: bh}, {fontScale: 0.3});
            add({...SPECIAL.HIDE, x: cx + centreW / 2, y: zy + zh - bh, w: centreW / 2, h: bh}, {});
        }
        cx += centreW;

        // ABXY diamond, Xbox colours
        const b = Math.min(padW, zh) / 3.1;
        const ac = [cx + padW / 2, zy + zh / 2];
        [['Y', 0, -1], ['A', 0, 1], ['X', -1, 0], ['B', 1, 0]].forEach(([btn, ox, oy]) => {
            const kx = ac[0] + ox * b * 1.05 - b / 2;
            const ky = ac[1] + oy * b * 1.05 - b / 2;
            round(add({type: 'pad-btn', btn, text: btn, x: kx, y: ky, w: b, h: b,
                cls: `sb-pad-face sb-pad-${btn.toLowerCase()}`}, {fontScale: 0.42, gap: 4}), b - 4);
        });
    }

    // VoxelRPG (src/input/PadLayout.h): labelled buttons where a real pad has
    // them, a drag-to-look camera pad, auto-sprint, one-press Inventory
    // (Select+Start) and a hold-able Quick (Start).
    _buildVoxelPad(x, y, w, h, withNav) {
        const add = withNav
            ? (k, o) => {
                const key = this._addKey(k, null, o);
                this._zoneKeys.push(key);
                return key;
            }
            : (k, o) => this._addSideKey(k, o);
        const btn = (b, label, kx, ky, kw, kh, extra = '') =>
            add({type: 'pad-btn', btn: b, text: label, x: kx, y: ky, w: kw, h: kh, cls: `sb-mod sb-pad ${extra}`},
                {fontScale: 0.22});

        // top strip: shoulders where a real pad has them, menus in the middle
        const sh = Math.max(h * 0.22, 40);
        const qw = w * 0.13;
        add({type: 'pad-trig', axis: 0x02, text: 'LT\nBlock · Use L', x, y, w: qw, h: sh, cls: 'sb-mod sb-pad'}, {fontScale: 0.22});
        btn('LB', 'LB\nSprint · Dodge', x + qw, y, qw, sh);
        btn('RB', 'RB\nLight', x + w - 2 * qw, y, qw, sh);
        add({type: 'pad-trig', axis: 0x05, text: 'RT\nHeavy · Use R', x: x + w - qw, y, w: qw, h: sh, cls: 'sb-mod sb-pad'}, {fontScale: 0.22});
        const mw = Math.min((w - 4 * qw) / 4, sh * 2.6);
        const mx = x + (w - 4 * mw) / 2;
        btn('BACK', 'Select\nDraw ⚔', mx, y, mw, sh);
        add({type: 'pad-combo', btns: ['BACK', 'START'], text: 'Inventory\nSel+Start', x: mx + mw, y, w: mw, h: sh,
            cls: 'sb-mod sb-pad'}, {fontScale: 0.22});
        btn('START', 'Start (hold)\nQuick', mx + 2 * mw, y, mw, sh);
        add({type: 'padlayout', text: 'Layout:\nVoxelRPG ⇄', x: mx + 3 * mw, y, w: mw, h: sh, cls: 'sb-tool'}, {fontScale: 0.2});

        // main area: move stick | D-pad | Crouch/Lock | look pad | A B X Y
        const zy = y + sh + 6;
        const zh = y + h - zy;
        const stickW = w * 0.26, dpadW = w * 0.12, midW = w * 0.11, faceW = w * 0.2;
        const lookW = w - stickW - dpadW - midW - faceW;
        let cx = x;

        const stick = add({type: 'pad-stick', stick: 'L', autoSprint: true, x: cx, y: zy, w: stickW, h: zh, cls: 'sb-pad-zone'}, {});
        stick.baseD = Math.min(stickW, zh) * 0.85;
        stick.knobD = stick.baseD * 0.45;
        stick.homeX = cx + stickW / 2;
        stick.homeY = zy + zh / 2;
        stick.base = this._circle(stick.homeX, stick.homeY, stick.baseD, 'sb-stick-base');
        stick.knob = this._circle(stick.homeX, stick.homeY, stick.knobD, 'sb-stick-knob');
        const hint = new St.Label({text: 'push to the edge to sprint', style_class: 'sb-pad-hint',
            style: `font-size: ${this._cssPx(zh * 0.06)}px;`});
        hint.set_position(Math.round(cx + 8), Math.round(zy + zh - zh * 0.1));
        this._deco(hint);
        cx += stickW;

        const dpad = add({type: 'pad-dpad', x: cx, y: zy, w: dpadW, h: zh, cls: 'sb-pad-zone'}, {});
        const dc = [cx + dpadW / 2, zy + zh / 2];
        const arm = Math.min(dpadW, zh) * 0.3;
        for (const [bx, by, bw, bh] of [[dc[0] - arm * 1.6, dc[1] - arm * 0.5, arm * 3.2, arm],
            [dc[0] - arm * 0.5, dc[1] - arm * 1.6, arm, arm * 3.2]]) {
            const a = new St.Widget({style_class: 'sb-dpad-bar', reactive: false, width: Math.round(bw), height: Math.round(bh)});
            a.set_position(Math.round(bx), Math.round(by));
            this._deco(a);
        }
        dpad.arm = arm;
        cx += dpadW;

        const problem = this._padProblem();
        const cellH = zh / (withNav ? 3 : 2);
        if (problem) {
            add({type: 'noop', x: cx, y: zy, w: midW, h: cellH * 2, cls: 'sb-message', text: problem},
                {fontScale: Math.min(0.07, 18 / zh)});
        } else {
            btn('L3', 'L3\nCrouch', cx, zy, midW, cellH);
            btn('R3', 'R3\nLock on', cx, zy + cellH, midW, cellH);
        }
        if (withNav) {
            add({...SPECIAL.ABC, x: cx, y: zy + 2 * cellH, w: midW / 2, h: cellH}, {fontScale: 0.3});
            add({...SPECIAL.HIDE, x: cx + midW / 2, y: zy + 2 * cellH, w: midW / 2, h: cellH}, {});
        }
        cx += midW;

        add({type: 'pad-look', x: cx, y: zy, w: lookW, h: zh, cls: 'sb-pad-look', text: 'drag to look'},
            {fontScale: Math.min(0.08, 20 / zh), gap: 8});
        cx += lookW;

        // face buttons: A big at the bottom (jump), X / Y / B around it
        const b = Math.min(faceW / 2.4, zh / 2.6);
        const fc = [cx + faceW / 2, zy + zh / 2];
        const face = (id, label, ox, oy, size) => {
            const key = add({type: 'pad-btn', btn: id, text: label, x: fc[0] + ox - size / 2, y: fc[1] + oy - size / 2,
                w: size, h: size, cls: `sb-pad-face sb-pad-${id.toLowerCase()}`}, {fontScale: 0.2, gap: 4});
            key.actor.style = `border-radius: ${this._cssPx((size - 4) / 2, false)}px;`;
        };
        face('Y', 'Y\nslot', 0, -b * 1.05, b);
        face('X', 'X\nslot · rotate', -b * 1.05, 0, b);
        face('B', 'B\nslot · cancel', b * 1.05, 0, b);
        face('A', 'A\nJump', 0, b * 1.1, b * 1.2);
    }

    // VoxelRPG with its keyboard-and-mouse controls (src/input/InputManager.h):
    // every button is a real key or mouse button, held while your finger is on
    // it; the stick presses W A S D; the look pad moves the mouse 1:1.
    _buildVoxelKbm(x, y, w, h, withNav) {
        const add = withNav
            ? (k, o) => {
                const key = this._addKey(k, null, o);
                this._zoneKeys.push(key);
                return key;
            }
            : (k, o) => this._addSideKey(k, o);
        const key = (name, label, kx, ky, kw, kh, extra = 'sb-mod sb-pad', fs = 0.22, props = {}) =>
            add({type: 'pad-key', key: name, text: label, x: kx, y: ky, w: kw, h: kh, cls: extra, ...props},
                {fontScale: fs});
        // Follows the game's combat stance (R toggles it in Survival; see
        // entity/PlayerController.h). The ⇄ chip resyncs without sending R.
        const combat = !!this._kbmCombat;
        const mouse = (button, label, kx, ky, kw, kh) =>
            add({type: 'pad-mouse', button, text: label, x: kx, y: ky, w: kw, h: kh, cls: 'sb-mod sb-pad sb-pad-mouse'},
                {fontScale: 0.2});
        const grid = (cells, gx, gy, gw, gh, cols) => {
            const rowsN = Math.ceil(cells.length / cols);
            const cw = gw / cols, ch = gh / rowsN;
            cells.forEach((c, i) => c && c(gx + (i % cols) * cw, gy + Math.floor(i / cols) * ch, cw, ch));
        };

        // top strip: Esc · number keys (hotbar, or the combat slots) · Tab · mode · layout
        const sh = Math.max(h * 0.18, 36);
        const escW = w * 0.07, tabW = w * 0.09, modeW = w * 0.1, layW = w * 0.1;
        key('Escape', 'Esc', x, y, escW, sh, 'sb-mod sb-pad', 0.3);
        const nums = combat
            ? [['1', '1\nUse X'], ['2', '2\nUse Y'], ['3', '3\nUse B'], ['4', '4\nNext X'], ['5', '5\nNext Y'], ['6', '6\nNext B']]
            : [...'1234567890'].map(d => [d, d]);
        const numW = (w - escW - tabW - modeW - layW) / nums.length;
        nums.forEach(([d, label], i) => key(d, label, x + escW + i * numW, y, numW, sh,
            combat ? 'sb-mod sb-pad sb-pad-combat' : 'sb-mod sb-pad', combat ? 0.22 : 0.38));
        key('Tab', 'Tab\nLock on', x + w - tabW - modeW - layW, y, tabW, sh);
        add({type: 'kbmmode', text: combat ? '⚔ Combat\n⇄' : 'Explore\n⇄', x: x + w - modeW - layW, y, w: modeW, h: sh,
            cls: combat ? 'sb-tool sb-active' : 'sb-tool'}, {fontScale: 0.2});
        add({type: 'padlayout', text: 'Layout:\nK+M ⇄', x: x + w - layW, y, w: layW, h: sh, cls: 'sb-tool'},
            {fontScale: 0.2});

        // main area: WASD stick | actions | menus | look pad | mouse + jump
        const zy = y + sh + 6;
        const zh = y + h - zy;
        const stickW = w * 0.24, actW = w * 0.15, menuW = w * 0.1, rightW = w * 0.25;
        const lookW = w - stickW - actW - menuW - rightW;
        let cx = x;

        const stick = add({type: 'pad-wasd', x: cx, y: zy, w: stickW, h: zh, cls: 'sb-pad-zone'}, {});
        stick.baseD = Math.min(stickW, zh) * 0.85;
        stick.knobD = stick.baseD * 0.45;
        stick.homeX = cx + stickW / 2;
        stick.homeY = zy + zh / 2;
        stick.base = this._circle(stick.homeX, stick.homeY, stick.baseD, 'sb-stick-base');
        stick.knob = this._circle(stick.homeX, stick.homeY, stick.knobD, 'sb-stick-knob');
        const hint = new St.Label({text: 'W A S D  ·  push to the edge to sprint', style_class: 'sb-pad-hint',
            style: `font-size: ${this._cssPx(zh * 0.055)}px;`});
        hint.set_position(Math.round(cx + 8), Math.round(zy + zh - zh * 0.1));
        this._deco(hint);
        cx += stickW;

        grid([
            (a, b, c, d) => key('Shift_L', 'Shift\nSprint · Roll', a, b, c, d),
            (a, b, c, d) => key('Control_L', 'Ctrl\nCrouch', a, b, c, d),
            (a, b, c, d) => key('q', 'Q\nBlock', a, b, c, d),
            (a, b, c, d) => key('e', 'E\nInteract', a, b, c, d),
            (a, b, c, d) => key('f', 'F\nLedge', a, b, c, d),
            (a, b, c, d) => key('r', combat ? 'R\nSheathe' : 'R\nDraw ⚔', a, b, c, d,
                combat ? 'sb-mod sb-pad sb-pad-combat' : 'sb-mod sb-pad', 0.22, {toggleCombat: true}),
        ], cx, zy, actW, zh, 2);
        cx += actW;

        grid([
            (a, b, c, d) => key('i', 'I\nInventory', a, b, c, d),
            (a, b, c, d) => key('m', 'M\nMap', a, b, c, d),
            combat ? (a, b, c, d) => key('x', 'X\nSwap set', a, b, c, d)
                : (a, b, c, d) => key('t', 'T\nTurn piece', a, b, c, d),
            (a, b, c, d) => key('Alt_L', 'Alt (hold)\nQuick', a, b, c, d),
            withNav ? (a, b, c, d) => add({...SPECIAL.ABC, x: a, y: b, w: c, h: d}, {fontScale: 0.3})
                : (a, b, c, d) => key('F5', 'F5\nView', a, b, c, d),
            withNav ? (a, b, c, d) => add({...SPECIAL.HIDE, x: a, y: b, w: c, h: d}, {})
                : (a, b, c, d) => key('c', 'C\nWalls', a, b, c, d),
        ], cx, zy, menuW, zh, 2);
        cx += menuW;

        add({type: 'pad-mlook', x: cx, y: zy, w: lookW, h: zh, cls: 'sb-pad-look', text: 'drag to look'},
            {fontScale: Math.min(0.08, 20 / zh), gap: 8});
        cx += lookW;

        // right: mouse buttons, wheel (prev / next tool), view, and a big Jump
        const r1 = zh * 0.4, r2 = zh * 0.22, r3 = zh - r1 - r2;
        mouse(Clutter.BUTTON_PRIMARY, combat ? '🖱 Left\nAttack' : '🖱 Left\nUse · Place', cx, zy, rightW / 2, r1);
        mouse(Clutter.BUTTON_SECONDARY, combat ? '🖱 Right\nHeavy' : '🖱 Right\nBreak', cx + rightW / 2, zy, rightW / 2, r1);
        if (combat) {
            key('Tab', 'Tab · Lock on', cx, zy + r1, rightW * 2 / 3, r2, 'sb-mod sb-pad sb-pad-combat');
        } else {
            add({type: 'pad-wheel', dir: -1, text: '▲ prev tool', x: cx, y: zy + r1, w: rightW / 3, h: r2,
                cls: 'sb-mod sb-pad'}, {fontScale: 0.22});
            add({type: 'pad-wheel', dir: 1, text: '▼ next tool', x: cx + rightW / 3, y: zy + r1, w: rightW / 3, h: r2,
                cls: 'sb-mod sb-pad'}, {fontScale: 0.22});
        }
        key('F5', 'F5 view', cx + 2 * rightW / 3, zy + r1, rightW / 3, r2);
        key('space', 'Space\nJump', cx, zy + r1 + r2, rightW, r3, 'sb-pad-face sb-pad-a', 0.22);
    }

    // Held game keys / mouse buttons (down while the finger is down).
    _gameKey(id, down) {
        const now = GLib.get_monotonic_time();
        if (id.startsWith('m')) {
            this._vptr?.notify_button(now, Number(id.slice(1)),
                down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        } else {
            this._vdev?.notify_keyval(now, Number(id.slice(1)),
                down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        }
        const n = this._gameHeld.get(id) ?? 0;
        if (down)
            this._gameHeld.set(id, n + 1);
        else if (n <= 1)
            this._gameHeld.delete(id);
        else
            this._gameHeld.set(id, n - 1);
    }

    _gameKeyId(name) {
        const kv = name.length === 1 ? Clutter.unicode_to_keysym(name.codePointAt(0)) : keyvalOf(name);
        return `k${kv}`;
    }

    // Nothing may stay pressed once every finger is up (or the keyboard hides).
    _releaseGameHeld() {
        for (const id of [...this._gameHeld.keys()]) {
            this._gameHeld.set(id, 1);
            this._gameKey(id, false);
        }
    }

    _wasdUpdate(p, nx, ny, mag) {
        const want = new Set();
        if (mag > 0.3) {
            if (ny < -0.38)
                want.add('w');
            if (ny > 0.38)
                want.add('s');
            if (nx < -0.38)
                want.add('a');
            if (nx > 0.38)
                want.add('d');
        }
        p.wasd ??= new Set();
        for (const k of p.wasd) {
            if (!want.has(k))
                this._gameKey(this._gameKeyId(k), false);
        }
        for (const k of want) {
            if (!p.wasd.has(k))
                this._gameKey(this._gameKeyId(k), true);
        }
        p.wasd = want;
        // edge of the stick for a moment = hold Shift (sprint)
        const now = nowMs();
        if (mag > 0.92) {
            p.edgeSince ||= now;
            if (!p.sprinting && now - p.edgeSince > 300) {
                p.sprinting = true;
                this._gameKey(this._gameKeyId('Shift_L'), true);
                p.key.knob?.add_style_class_name('sb-sprint');
            }
        } else if (mag < 0.8) {
            p.edgeSince = 0;
            if (p.sprinting) {
                p.sprinting = false;
                this._gameKey(this._gameKeyId('Shift_L'), false);
                p.key.knob?.remove_style_class_name('sb-sprint');
            }
        }
    }

    _padPress(p, x, y) {
        const k = p.key;
        switch (k.type) {
        case 'pad-key':
            p.gameId = this._gameKeyId(k.key);
            this._gameKey(p.gameId, true);
            break;
        case 'pad-mouse':
            p.gameId = `m${k.button}`;
            this._gameKey(p.gameId, true);
            break;
        case 'pad-wheel':
            this._vptr?.notify_discrete_scroll(GLib.get_monotonic_time(),
                k.dir < 0 ? Clutter.ScrollDirection.UP : Clutter.ScrollDirection.DOWN,
                Clutter.ScrollSource.WHEEL);
            break;
        case 'pad-mlook':
            p.lx = x;
            p.ly = y;
            break;
        case 'pad-wasd':
            p.cx = x;
            p.cy = y;
            k.base.set_position(Math.round(x - k.baseD / 2), Math.round(y - k.baseD / 2));
            k.knob.set_position(Math.round(x - k.knobD / 2), Math.round(y - k.knobD / 2));
            k.knob.add_style_class_name('sb-active');
            break;
        case 'pad-combo':
            this._padSend(k.btns.map(b => [EV_KEY, PAD_BTN[b], 1]));
            break;
        case 'pad-look':
            p.lx = x;
            p.ly = y;
            p.lt = GLib.get_monotonic_time();
            p.look = [0, 0];
            break;
        case 'pad-btn':
            this._padSend([[EV_KEY, PAD_BTN[k.btn], 1]]);
            break;
        case 'pad-trig':
            this._padSend([[EV_ABS, k.axis, 255]]);
            break;
        case 'pad-stick':
            // floating stick: it centres wherever your thumb lands
            p.cx = x;
            p.cy = y;
            p.last = [0, 0];
            k.base.set_position(Math.round(x - k.baseD / 2), Math.round(y - k.baseD / 2));
            k.knob.set_position(Math.round(x - k.knobD / 2), Math.round(y - k.knobD / 2));
            k.knob.add_style_class_name('sb-active');
            break;
        case 'pad-dpad':
            p.hat = [0, 0];
            this._padDpad(p, x, y);
            break;
        }
    }

    _padMove(p, x, y) {
        const k = p.key;
        if (k.type === 'pad-dpad') {
            this._padDpad(p, x, y);
            return;
        }
        if (k.type === 'pad-look') {
            this._padLook(p, x, y);
            return;
        }
        if (k.type === 'pad-mlook') {
            // drag = mouse movement, like a touchpad
            const g = this.cfg.lookSpeed || 1.5;
            const dx = (x - p.lx) * g, dy = (y - p.ly) * g;
            p.lx = x;
            p.ly = y;
            if (dx || dy)
                this._vptr?.notify_relative_motion(GLib.get_monotonic_time(), dx, dy);
            return;
        }
        if (k.type === 'pad-wasd') {
            const r = k.baseD / 2;
            let dx = x - p.cx, dy = y - p.cy;
            const len = Math.hypot(dx, dy);
            if (len > r) {
                dx *= r / len;
                dy *= r / len;
            }
            k.knob.set_position(Math.round(p.cx + dx - k.knobD / 2), Math.round(p.cy + dy - k.knobD / 2));
            this._wasdUpdate(p, dx / r, dy / r, Math.min(1, len / r));
            return;
        }
        if (k.type !== 'pad-stick')
            return;
        const r = k.baseD / 2;
        let dx = x - p.cx, dy = y - p.cy;
        const len = Math.hypot(dx, dy);
        if (k.autoSprint)
            this._padAutoSprint(p, Math.min(1, len / r));
        if (len > r) {
            dx *= r / len;
            dy *= r / len;
        }
        k.knob.set_position(Math.round(p.cx + dx - k.knobD / 2), Math.round(p.cy + dy - k.knobD / 2));
        const vx = Math.round(dx / r * 32767);
        const vy = Math.round(dy / r * 32767);   // evdev: down is positive, like the screen
        if (Math.abs(vx - p.last[0]) + Math.abs(vy - p.last[1]) < 400)
            return;
        p.last = [vx, vy];
        const [ax, ay] = PAD_STICK[k.stick];
        this._padSend([[EV_ABS, ax, vx], [EV_ABS, ay, vy]]);
    }

    // Drag-to-look: finger speed -> right-stick deflection; recentres when the finger stops.
    _padLook(p, x, y) {
        const now = GLib.get_monotonic_time();
        const dt = Math.max(1, (now - p.lt) / 1000);           // ms
        const vx = (x - p.lx) / dt, vy = (y - p.ly) / dt;      // stage px per ms
        p.lx = x;
        p.ly = y;
        p.lt = now;
        const full = Math.max(1, this._rowUnit * 0.02);         // speed for full deflection
        // start just past the game's 0.18 deadzone, so slow drags still turn
        const shape = v => {
            const m = Math.min(1, Math.abs(v) / full);
            return m < 0.02 ? 0 : Math.sign(v) * (0.2 + 0.8 * m);
        };
        // light smoothing so it doesn't jitter between touch events
        const sx = p.look[0] * 0.4 + shape(vx) * 0.6;
        const sy = p.look[1] * 0.4 + shape(vy) * 0.6;
        this._padLookSend(p, sx, sy);
        if (p.lookTimer)
            GLib.Source.remove(p.lookTimer);
        p.lookTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            p.lookTimer = 0;
            this._padLookSend(p, 0, 0);
            return GLib.SOURCE_REMOVE;
        });
    }

    _padLookSend(p, sx, sy) {
        p.look = [sx, sy];
        const vx = Math.round(sx * 32767), vy = Math.round(sy * 32767);
        if (p.lookSent && Math.abs(vx - p.lookSent[0]) + Math.abs(vy - p.lookSent[1]) < 300)
            return;
        p.lookSent = [vx, vy];
        this._padSend([[EV_ABS, PAD_STICK.R[0], vx], [EV_ABS, PAD_STICK.R[1], vy]]);
    }

    // Holding the move stick at its edge for a moment holds LB (sprint).
    _padAutoSprint(p, mag) {
        const now = nowMs();
        if (mag > 0.92) {
            if (!p.edgeSince)
                p.edgeSince = now;
            if (!p.sprinting && now - p.edgeSince > 300) {
                p.sprinting = true;
                this._padSend([[EV_KEY, PAD_BTN.LB, 1]]);
                p.key.knob?.add_style_class_name('sb-sprint');
            }
        } else if (mag < 0.8) {
            p.edgeSince = 0;
            this._padStopSprint(p);
        }
    }

    _padStopSprint(p) {
        if (!p.sprinting)
            return;
        p.sprinting = false;
        this._padSend([[EV_KEY, PAD_BTN.LB, 0]]);
        try {
            p.key.knob?.remove_style_class_name('sb-sprint');
        } catch (e) {}
    }

    _padDpad(p, x, y) {
        const k = p.key;
        const dx = x - (k.x + k.w / 2);
        const dy = y - (k.y + k.h / 2);
        const dead = k.arm * 0.35;
        const hx = Math.abs(dx) > dead && Math.abs(dx) > Math.abs(dy) * 0.45 ? Math.sign(dx) : 0;
        const hy = Math.abs(dy) > dead && Math.abs(dy) > Math.abs(dx) * 0.45 ? Math.sign(dy) : 0;
        if (hx === p.hat[0] && hy === p.hat[1])
            return;
        p.hat = [hx, hy];
        this._padSend([[EV_ABS, ABS_HAT0X, hx], [EV_ABS, ABS_HAT0Y, hy]]);
    }

    _padRelease(p) {
        const k = p.key;
        switch (k.type) {
        case 'pad-key':
        case 'pad-mouse':
            if (p.gameId && this._gameHeld.has(p.gameId))
                this._gameKey(p.gameId, false);
            if (k.toggleCombat && p.mode === 'gpad') {
                this._kbmCombat = !this._kbmCombat;
                this._kbmDirty = true;     // relabel once no finger is down
            }
            break;
        case 'pad-wasd':
            this._wasdUpdate(p, 0, 0, 0);
            try {
                k.base.set_position(Math.round(k.homeX - k.baseD / 2), Math.round(k.homeY - k.baseD / 2));
                k.knob.set_position(Math.round(k.homeX - k.knobD / 2), Math.round(k.homeY - k.knobD / 2));
                k.knob.remove_style_class_name('sb-active');
            } catch (e) {}
            break;
        case 'pad-combo':
            this._padSend(k.btns.map(b => [EV_KEY, PAD_BTN[b], 0]));
            break;
        case 'pad-look':
            if (p.lookTimer) {
                GLib.Source.remove(p.lookTimer);
                p.lookTimer = 0;
            }
            this._padSend([[EV_ABS, PAD_STICK.R[0], 0], [EV_ABS, PAD_STICK.R[1], 0]]);
            break;
        case 'pad-btn':
            this._padSend([[EV_KEY, PAD_BTN[k.btn], 0]]);
            break;
        case 'pad-trig':
            this._padSend([[EV_ABS, k.axis, 0]]);
            break;
        case 'pad-stick': {
            this._padStopSprint(p);
            const [ax, ay] = PAD_STICK[k.stick];
            this._padSend([[EV_ABS, ax, 0], [EV_ABS, ay, 0]]);
            try {
                k.base.set_position(Math.round(k.homeX - k.baseD / 2), Math.round(k.homeY - k.baseD / 2));
                k.knob.set_position(Math.round(k.homeX - k.knobD / 2), Math.round(k.homeY - k.knobD / 2));
                k.knob.remove_style_class_name('sb-active');
            } catch (e) {} // keys may have been rebuilt
            break;
        }
        case 'pad-dpad':
            this._padSend([[EV_ABS, ABS_HAT0X, 0], [EV_ABS, ABS_HAT0Y, 0]]);
            break;
        }
        p.mode = 'gpad-done';
    }

    // Pin: keep the keyboard up even when the app says to hide (e.g. while
    // selecting text with your finger).
    _pinSpec() {
        return {type: 'pin', icon: 'view-pin-symbolic', active: this.cfg.pinned};
    }

    _buildKeyRow(row, y, rh) {
        const unit = this._unit;
        const rowInfo = {y, h: rh, keys: []};
        let x = this._left + (row.indent ?? 0) * unit;
        for (const token of row.keys) {
            const spec = SPECIAL[token] ?? {type: 'char', ch: token, text: token, w: 1, cls: row.cls ?? ''};
            const w = (row.keyW ?? spec.w) * unit;
            const scale = spec.small ? 0.26 : spec.cls === 'sb-num' ? 0.36 : 0.4;
            const key = this._addKey({...spec, x, y, w, h: rh}, rowInfo, {fontScale: scale});
            const hint = this._symbolHint(key);
            if (hint) {
                const label = new St.Label({
                    text: hint,
                    style_class: 'sb-hint',
                    style: `font-size: ${this._cssPx(rh * 0.2)}px;`,
                });
                label.set_position(Math.round(x + w - TUNING.gap / 2 - rh * 0.24), Math.round(y + TUNING.gap / 2 + rh * 0.04));
                this.actor.add_child(label);
                this._keys.push({type: 'deco', actor: label, x: 0, y: 0, w: 0, h: 0});
            }
            x += w;
        }
        this._rows.push(rowInfo);
        return y + rh;
    }

    _buildSuggestionBar(topRow) {
        // Tools on the left: settings, then layout controls.
        //   full width:  ◨ / ◧ = go one-handed (docks right / left)
        //   one-handed:  ⇄ = switch side, ▭ = back to full width
        const toolW = Math.min(this._unit * 0.8, topRow.h * 1.6);
        let x = this._left;
        const tool = (spec, opts = {}) => {
            this._addKey({...spec, x, y: topRow.y, w: toolW, h: topRow.h, cls: 'sb-tool'}, topRow,
                {gap: 4, fontScale: 0.5, ...opts});
            x += toolW;
        };
        if (!this._side) {
            tool({type: 'settings', icon: 'emblem-system-symbolic'}, {iconScale: 0.5});
            tool({type: 'onehand', text: this.cfg.oneHandSide === 'left' ? '◧' : '◨'});
            const pin = this._pinSpec();
            this._addKey({...pin, x, y: topRow.y, w: toolW, h: topRow.h,
                cls: `sb-tool ${pin.active ? 'sb-active' : ''}`}, topRow, {gap: 4, iconScale: 0.5});
            x += toolW;
        }
        const slotW = (this._left + this._innerW - x) / 3;
        for (let i = 0; i < 3; i++) {
            const key = this._addKey({
                type: 'suggest', slot: i, x: x + i * slotW, y: topRow.y, w: slotW, h: topRow.h,
                cls: i === 1 ? 'sb-sugg sb-sugg-best' : 'sb-sugg', text: '',
            }, topRow, {fontScale: 0.42, gap: 0});
            this._suggKeys.push(key);
        }
    }

    // A row of tabs followed by ‹ page › controls.
    _buildTabs(topRow, tabs, active, pageText) {
        const navW = this._unit * 0.9;
        const infoW = this._unit * 0.9;
        const tabsW = this._innerW - 2 * navW - infoW;
        let x = this._left;
        const total = tabs.reduce((s, t) => s + (t.w ?? 1), 0);
        tabs.forEach((t, i) => {
            const w = tabsW * (t.w ?? 1) / total;
            this._addKey({...t, x, y: topRow.y, w, h: topRow.h,
                cls: `sb-tab ${i === active ? 'sb-active' : ''} ${t.cls ?? ''}`}, topRow,
            {fontScale: t.fontScale ?? 0.45, gap: 4});
            x += w;
        });
        this._addKey({type: 'pageprev', x, y: topRow.y, w: navW, h: topRow.h, cls: 'sb-tab', text: '‹'},
            topRow, {fontScale: 0.55, gap: 4});
        x += navW;
        this._addKey({type: 'noop', x, y: topRow.y, w: infoW, h: topRow.h, cls: 'sb-tab sb-pageinfo', text: pageText},
            topRow, {fontScale: 0.32, gap: 4});
        x += infoW;
        this._addKey({type: 'pagenext', x, y: topRow.y, w: navW, h: topRow.h, cls: 'sb-tab', text: '›'},
            topRow, {fontScale: 0.55, gap: 4});
    }

    // Lays items out in a grid page; returns [pageCount].
    _buildGrid(items, y, contentH, rowsN, colsN, page, makeKey) {
        const perPage = rowsN * colsN;
        const pages = Math.max(1, Math.ceil(items.length / perPage));
        const cellW = this._innerW / colsN;
        const cellH = contentH / rowsN;
        const slice = items.slice(page * perPage, (page + 1) * perPage);
        for (let r = 0; r < rowsN; r++) {
            const rowInfo = {y: y + r * cellH, h: cellH, keys: []};
            for (let c = 0; c < colsN; c++) {
                const item = slice[r * colsN + c];
                if (item === undefined)
                    continue;
                makeKey(item, {x: this._left + c * cellW, y: rowInfo.y, w: cellW, h: cellH}, rowInfo);
            }
            this._rows.push(rowInfo);
        }
        return pages;
    }

    _buildMessage(y, contentH, text) {
        const rowInfo = {y, h: contentH, keys: []};
        this._addKey({type: 'noop', x: this._left, y, w: this._innerW, h: contentH, cls: 'sb-message', text},
            rowInfo, {fontScale: Math.min(0.16, 44 / contentH)});
        this._rows.push(rowInfo);
    }

    // ----- emoji page ------------------------------------------------------

    _recentEmoji() {
        return this._settings.get_strv('recent-emoji');
    }

    _emojiItems(cat) {
        if (cat < 0)
            return this._recentEmoji().map(e => [e, '', this._skinEmoji.has(baseEmoji(e)) ? 1 : 0]);
        return this._emoji[cat]?.emojis ?? [];
    }

    _emojiGrid(contentH, innerW = this._innerW) {
        const rowsN = Math.max(2, Math.round(contentH / (this._rowUnit * 0.95)));
        const cell = contentH / rowsN;
        const colsN = Math.max(4, Math.floor(innerW / cell));
        return [rowsN, colsN];
    }

    _buildEmojiPanel(topRow, y, contentH, v = this._emojiView) {
        if (v.cat < 0 && this._recentEmoji().length === 0)
            v.cat = 0;
        const [rowsN, colsN] = this._emojiGrid(contentH);
        const items = this._emojiItems(v.cat);
        const pages = Math.max(1, Math.ceil(items.length / (rowsN * colsN)));
        v.page = Math.min(v.page, pages - 1);

        const tabs = [{type: 'tab', cat: -1, text: '🕘'},
            ...this._emoji.map((c, i) => ({type: 'tab', cat: i, text: c.icon}))];
        this._buildTabs(topRow, tabs, v.cat + 1, `${v.page + 1}/${pages}`);

        this._buildGrid(items, y, contentH, rowsN, colsN, v.page, (it, r, rowInfo) => {
            this._addKey({type: 'emoji', ch: it[0], skin: !!it[2], text: it[0], cls: 'sb-cell', ...r},
                rowInfo, {fontScale: 0.5, gap: 2});
        });
    }

    // ----- emoticon page ---------------------------------------------------

    _emoteItems(cat) {
        if (cat < 0)
            return this.cfg.customEmoticons;
        return this._emoticons[cat]?.items ?? [];
    }

    _emoteGrid(contentH, innerW = this._innerW) {
        const rowsN = Math.max(2, Math.round(contentH / (this._rowUnit * 0.95)));
        const colsN = Math.max(2, Math.floor(innerW / (this._rowUnit * 2.6)));
        return [rowsN, colsN];
    }

    _buildEmoticonPanel(topRow, y, contentH, v = this._emoteView) {
        if (v.cat < 0 && this.cfg.customEmoticons.length === 0)
            v.cat = 0;
        const [rowsN, colsN] = this._emoteGrid(contentH);
        const items = this._emoteItems(v.cat);
        const pages = Math.max(1, Math.ceil(items.length / (rowsN * colsN)));
        v.page = Math.min(v.page, pages - 1);

        const tabs = [{type: 'tab', cat: -1, text: '★', fontScale: 0.45},
            ...this._emoticons.map((c, i) => ({type: 'tab', cat: i, text: c.icon, fontScale: 0.3, w: 1.6}))];
        this._buildTabs(topRow, tabs, v.cat + 1, `${v.page + 1}/${pages}`);

        if (v.cat < 0 && !items.length) {
            this._buildMessage(y, contentH, 'Add your own emoticons in SwipeBoard settings');
            return;
        }
        this._buildGrid(items, y, contentH, rowsN, colsN, v.page, (text, r, rowInfo) => {
            this._addKey({type: 'emoticon', text, cls: 'sb-cell', ...r}, rowInfo,
                {fontScale: text.length > 8 ? 0.26 : 0.34, gap: 3});
        });
    }

    // ----- page turning (emoji / emoticon) ---------------------------------

    _turnPage(dir, side = false) {
        const layer = side ? this._sidePanel() : this._layer;
        const contentH = side ? this._sideGeom.contentH : this._contentHeight();
        const innerW = side ? this._sideGeom.innerW : this._innerW;
        if (layer === 'emoji' || layer === 'emoticon') {
            const v = layer === 'emoji'
                ? side ? this._sideEmojiView : this._emojiView
                : side ? this._sideEmoteView : this._emoteView;
            const cats = layer === 'emoji' ? this._emoji.length : this._emoticons.length;
            const [rowsN, colsN] = layer === 'emoji'
                ? this._emojiGrid(contentH, innerW) : this._emoteGrid(contentH, innerW);
            const count = cat => (layer === 'emoji' ? this._emojiItems(cat) : this._emoteItems(cat)).length;
            const pagesOf = cat => Math.max(1, Math.ceil(count(cat) / (rowsN * colsN)));
            v.page += dir;
            // flow into the next / previous category, like a continuous scroll
            if (v.page >= pagesOf(v.cat)) {
                if (v.cat + 1 < cats) {
                    v.cat += 1;
                    v.page = 0;
                } else {
                    v.page = pagesOf(v.cat) - 1;
                }
            } else if (v.page < 0) {
                const minCat = layer === 'emoji'
                    ? (this._recentEmoji().length ? -1 : 0)
                    : (this.cfg.customEmoticons.length ? -1 : 0);
                if (v.cat - 1 >= minCat) {
                    v.cat -= 1;
                    v.page = pagesOf(v.cat) - 1;
                } else {
                    v.page = 0;
                }
            }
        }
        this._buildKeys();
    }

    _contentHeight() {
        const pad = TUNING.padding;
        return this._height - 2 * pad - this._rowUnit * TUNING.suggestionRowWeight - this._rowUnit;
    }

    _pushRecent(emoji) {
        const list = this._recentEmoji().filter(e => e !== emoji);
        list.unshift(emoji);
        this._settings.set_strv('recent-emoji', list.slice(0, TUNING.maxRecent));
    }

    // ----- swipe trail -----------------------------------------------------

    _paintTrail(area) {
        const cr = area.get_context();
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);
        const pts = this._trailPoints;
        if (pts && pts.length > 1) {
            const tail = pts.slice(-80);
            const light = this.cfg.theme === 'light';
            cr.setSourceRGBA(light ? 0.10 : 0.54, light ? 0.45 : 0.71, light ? 0.91 : 0.97, 0.75);
            cr.setLineWidth(Math.max(4, this._unit * 0.07));
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.moveTo(tail[0].x, tail[0].y);
            for (const p of tail.slice(1))
                cr.lineTo(p.x, p.y);
            cr.stroke();
        }
        cr.$dispose();
    }

    _setTrail(points) {
        this._trailPoints = points;
        this._trail?.queue_repaint();
    }

    // ----- hit testing -----------------------------------------------------

    _hit(x, y) {
        const inside = k => x >= k.x && x < k.x + k.w && y >= k.y && y < k.y + k.h;
        const zone = this._zoneKeys.find(inside);
        if (zone)
            return zone;
        if (this._strip && x >= this._strip.x && x < this._strip.x + this._strip.w)
            return this._stripKeys.find(inside) ?? null;
        if (this._side && x >= this._side.x && x < this._side.x + this._side.w)
            return this._sideKeys.find(inside) ?? null;
        if (!this._rows.length)
            return null;
        let row = this._rows.find(r => y >= r.y && y < r.y + r.h);
        if (!row)
            row = y < this._rows[0].y ? this._rows[0] : this._rows[this._rows.length - 1];
        let best = null, bestDist = Infinity;
        for (const k of row.keys) {
            const d = x < k.x ? k.x - x : x > k.x + k.w ? x - (k.x + k.w) : 0;
            if (d < bestDist) {
                bestDist = d;
                best = k;
            }
        }
        // in grids, a touch on an empty cell shouldn't hit the nearest item
        if (best && bestDist > 0 && ['emoji', 'emoticon'].includes(best.type))
            return null;
        return best;
    }

    // ----- shift -----------------------------------------------------------

    _setShift(state) {
        this._shift = state;
        this._updateShiftVisuals();
    }

    _updateShiftVisuals() {
        const upper = this._shift !== 'off';
        for (const k of this._keys) {
            if (k.type === 'char' && k.label && isLetter(k.ch))
                k.label.text = upper ? k.ch.toUpperCase() : k.ch;
            if (k.type === 'capslock') {
                if (this._shift === 'lock')
                    k.actor.add_style_class_name('sb-shift-lock');
                else
                    k.actor.remove_style_class_name('sb-shift-lock');
            }
            if (k.type === 'shift') {
                k.actor.remove_style_class_name('sb-shift-once');
                k.actor.remove_style_class_name('sb-shift-lock');
                if (this._shift === 'once')
                    k.actor.add_style_class_name('sb-shift-once');
                else if (this._shift === 'lock')
                    k.actor.add_style_class_name('sb-shift-lock');
                if (k.label)
                    k.label.text = this._shift === 'lock' ? '⇪' : '⇧';
            }
        }
    }

    // ----- input events ----------------------------------------------------

    _localCoords(event) {
        const [sx, sy] = event.get_coords();
        const [, x, y] = this.actor.transform_stage_point(sx, sy);
        return [x, y];
    }

    _onTouchEvent(event) {
        const id = sequenceId(event.get_event_sequence());
        const [x, y] = this._localCoords(event);
        const t = event.get_time();
        switch (event.type()) {
        case Clutter.EventType.TOUCH_BEGIN:
            this._press(id, x, y, t);
            break;
        case Clutter.EventType.TOUCH_UPDATE:
            this._move(id, x, y, t);
            break;
        case Clutter.EventType.TOUCH_END:
            this._release(id, x, y, t);
            break;
        case Clutter.EventType.TOUCH_CANCEL:
            this._cancel(id);
            break;
        }
        return Clutter.EVENT_STOP;
    }

    _onPointer(event, phase) {
        if (phase !== 'move' && event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_STOP;
        if (phase === 'move' && !this._pointers.has('mouse'))
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = this._localCoords(event);
        const t = event.get_time();
        if (phase === 'press')
            this._press('mouse', x, y, t);
        else if (phase === 'move')
            this._move('mouse', x, y, t);
        else
            this._release('mouse', x, y, t);
        return Clutter.EVENT_STOP;
    }

    ownsEvent(event) {
        const type = event.type();
        const E = Clutter.EventType;
        if (type === E.TOUCH_UPDATE || type === E.TOUCH_END || type === E.TOUCH_CANCEL)
            return this._getPointer(sequenceId(event.get_event_sequence()))[1] !== null;
        if (type === E.MOTION || type === E.BUTTON_RELEASE)
            return this._pointers.has('mouse');
        return false;
    }

    _getPointer(id) {
        if (this._pointers.has(id))
            return [id, this._pointers.get(id)];
        if (this._pointers.size === 1 && id !== 'mouse') {
            const [onlyId, p] = this._pointers.entries().next().value;
            if (onlyId !== 'mouse')
                return [onlyId, p];
        }
        return [id, null];
    }

    _longPressChars(key) {
        if (key.type === 'emoji')
            return key.skin ? skinVariants(key.ch) : null;
        if (key.type !== 'char')
            return null;
        let chars = LONG_PRESS[key.ch] ?? [];
        const hint = this._symbolHint(key);
        if (hint)
            chars = [hint, ...chars.filter(c => c !== hint)];
        if (!chars.length)
            return null;
        if (this._shift !== 'off')
            chars = chars.map(c => (isLetter(c) ? c.toUpperCase() : c));
        return chars;
    }

    // The symbol a held key types (shown small in the key's corner).
    _symbolHint(key) {
        if (key.type !== 'char' || this._layer !== 'letters' || key.side)
            return null;
        if (!this.cfg.numberRow && TOP_ROW_DIGITS[key.ch])
            return TOP_ROW_DIGITS[key.ch];
        return this.cfg.longPressSymbols ? GBOARD_SYMBOLS[key.ch] ?? null : null;
    }

    _press(id, x, y, t) {
        const key = this._hit(x, y);
        if (!key || key.type === 'noop' || key.type === 'deco')
            return;
        const p = {key, startX: x, startY: y, x, y, path: [{x, y, t}], mode: 'tap', timer: 0};
        this._pointers.set(id, p);

        key.actor.add_style_class_name('sb-pressed');

        if (key.type === 'bksp') {
            this._backspace(true);
            // Hold: delete characters, then speed up to whole words.
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TUNING.repeatDelayMs, () => {
                p.mode = 'repeat';
                p.repeats = 0;
                p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TUNING.repeatIntervalMs, () => {
                    p.repeats++;
                    if (p.repeats > TUNING.wordDeleteAfter && this._target === 'app') {
                        this._deleteWordBack();
                        p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TUNING.wordRepeatMs, () => {
                            this._deleteWordBack();
                            return GLib.SOURCE_CONTINUE;
                        });
                        return GLib.SOURCE_REMOVE;
                    }
                    this._backspace();
                    return GLib.SOURCE_CONTINUE;
                });
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        if (key.type === 'char')
            this._showPreview(p);

        // Hold the space bar: it becomes a trackpad for the text cursor.
        if (key.type === 'space') {
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this.cfg.longPressMs, () => {
                p.timer = 0;
                if (p.mode === 'tap') {
                    p.mode = 'cursorpad';
                    p.padX = p.x;
                    p.padY = p.y;
                    key.actor.add_style_class_name('sb-active');
                    this._history = '';
                    this._lastSwipe = null;
                    this._showMessage('✥  Cursor — slide to move, lift to stop');
                }
                return GLib.SOURCE_REMOVE;
            });
        }

        if (key.type === 'keyval' && key.repeat) {
            p.mode = 'sysrepeat';
            const fire = () => {
                this._holdOpen();
                this._sendKeyval(keyvalOf(key.key));
            };
            fire();
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TUNING.repeatDelayMs, () => {
                p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
                    fire();
                    return GLib.SOURCE_CONTINUE;
                });
                return GLib.SOURCE_REMOVE;
            });
            this._history = '';
            this._lastSwipe = null;
            this._clearSuggestions();
            return;
        }

        if (key.type === 'sysk' && key.repeat) {
            p.mode = 'sysrepeat';
            this._systemAction(key.action);
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TUNING.repeatDelayMs, () => {
                p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
                    this._systemAction(key.action);
                    return GLib.SOURCE_CONTINUE;
                });
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        if (key.type.startsWith('pad-')) {
            p.mode = 'gpad';
            this._padPress(p, x, y);
            return;
        }

        // Held modifier: down now, up when the finger lifts.
        if (key.type === 'holdmod') {
            const kv = keyvalOf(key.key);
            p.mode = 'holdmod';
            p.keyCount = this._keyCount ?? 0;
            p.downAt = nowMs();
            if (!this._mods.has(kv)) {
                this._mods.set(kv, 'held');
                this._modKey(kv, true);
            }
            return;
        }

        // Super: tap opens the overview, hold latches it for shortcuts (Super+→ …).
        if (key.type === 'mod' && key.key === 'Super_L') {
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this.cfg.longPressMs, () => {
                p.timer = 0;
                p.mode = 'latched';
                if (!this._mods.has(Clutter.KEY_Super_L))
                    this._toggleMod(Clutter.KEY_Super_L);
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        const chars = this._longPressChars(key);
        if (chars) {
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this.cfg.longPressMs, () => {
                p.timer = 0;
                if (p.mode === 'tap') {
                    this._hidePreview(p);
                    this._openPopup(p, chars);
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _move(id, x, y, t) {
        const [, p] = this._getPointer(id);
        if (!p)
            return;
        p.x = x;
        p.y = y;
        p.path.push({x, y, t});
        const dx = x - p.startX;
        const dy = y - p.startY;

        if (p.mode === 'gpad') {
            this._padMove(p, x, y);
            return;
        }
        if (p.mode === 'popup') {
            this._updatePopup(p);
            return;
        }
        if (p.mode === 'swipe') {
            this._trail?.queue_repaint();
            return;
        }

        // Slide on the space bar to move the cursor (Gboard trick).
        if (p.key.type === 'space') {
            const step = this._unit * 0.35;
            if (p.mode === 'cursorpad') {
                // both directions: arrow keys per step travelled
                const vstep = this._rowUnit * 0.55;
                const fire = (n, pos, neg) => {
                    for (let i = 0; i < Math.abs(n); i++)
                        this._sendKeyval(n > 0 ? pos : neg);
                };
                const nx = Math.trunc((x - p.padX) / step);
                const ny = Math.trunc((y - p.padY) / vstep);
                if (nx) {
                    fire(nx, Clutter.KEY_Right, Clutter.KEY_Left);
                    p.padX += nx * step;
                }
                if (ny) {
                    fire(ny, Clutter.KEY_Down, Clutter.KEY_Up);
                    p.padY += ny * vstep;
                }
                return;
            }
            if (p.mode === 'tap' && Math.abs(dx) > step) {
                this._clearTimer(p);
                p.mode = 'cursor';
                p.cursorBase = p.startX;
                this._history = '';
                this._lastSwipe = null;
                this._clearSuggestions();
            }
            if (p.mode === 'cursor') {
                let n = Math.trunc((x - p.cursorBase) / step);
                while (n > 0) {
                    this._sendKeyval(Clutter.KEY_Right);
                    p.cursorBase += step;
                    n--;
                }
                while (n < 0) {
                    this._sendKeyval(Clutter.KEY_Left);
                    p.cursorBase -= step;
                    n++;
                }
            }
            return;
        }

        // Slide left on backspace to pick how many words to delete (like Gboard).
        // Nothing is deleted until the finger lifts; slide back to cancel.
        if (p.key.type === 'bksp' && this._target === 'app') {
            if (!this.cfg.backspaceSwipe)
                return;
            const start = this._unit * 1.0;
            const step = this._unit * 0.7;
            if ((p.mode === 'tap' || p.mode === 'repeat') && dx < -start) {
                this._clearTimer(p);
                p.mode = 'worddel';
                p.words = -1;
            }
            if (p.mode === 'worddel') {
                const n = dx < -start ? 1 + Math.floor((-dx - start) / step) : 0;
                if (n !== p.words) {
                    p.words = n;
                    this._showMessage(n
                        ? `⌫  Delete ${n} word${n > 1 ? 's' : ''}  ·  slide back to cancel`
                        : 'Cancelled — let go to keep your text');
                }
            }
            return;
        }

        // Horizontal drag on a grid page turns the page.
        if (['emoji', 'emoticon'].includes(p.key.type) && p.mode === 'tap' &&
            Math.abs(dx) > this._rowUnit * 0.8 && Math.abs(dx) > Math.abs(dy)) {
            this._clearTimer(p);
            p.mode = 'page';
            p.key.actor.remove_style_class_name('sb-pressed');
            return;
        }

        // Dragging across letters = a swipe.
        if (p.mode === 'tap' && p.key.type === 'char' && this._layer === 'letters' &&
            isLetter(p.key.ch)) {
            const travel = Math.hypot(dx, dy);
            if (travel > this._unit * TUNING.swipeMinTravel) {
                this._clearTimer(p);
                this._hidePreview(p);
                p.mode = 'swipe';
                p.key.actor.remove_style_class_name('sb-pressed');
                this._setTrail(p.path);
            }
        }
    }

    _release(id, x, y, t) {
        const [realId, p] = this._getPointer(id);
        if (!p)
            return;
        this._pointers.delete(realId);
        this._clearTimer(p);
        this._hidePreview(p);
        p.key.actor?.remove_style_class_name('sb-pressed');
        p.path.push({x, y, t});

        switch (p.mode) {
        case 'gpad':
            this._padRelease(p);
            break;
        case 'popup':
            this._commitPopup(p);
            break;
        case 'swipe':
            this._setTrail(null);
            this._onSwipe(p.path);
            break;
        case 'page':
            this._turnPage(x < p.startX ? 1 : -1, !!p.key.side);
            break;
        case 'holdmod':
            this._releaseHeld(p);
            break;
        case 'cursorpad':
            p.key.actor?.remove_style_class_name('sb-active');
            this._hideMessage();
            break;
        case 'worddel':
            for (let i = 0; i < (p.words ?? 0); i++)
                this._sendCombo(Clutter.KEY_Control_L, Clutter.KEY_BackSpace);
            if (p.words > 0) {
                this._history = '';
                this._lastSwipe = null;
            }
            this._hideMessage();
            break;
        case 'cursor':
        case 'repeat':
        case 'sysrepeat':
        case 'latched':
        case 'dropped':
            break;
        default:
            this._activate(p.key);
        }
        if (!this._pointers.size)
            this._releaseStrayHeld();
        if (this._kbmDirty && !this._pointers.size) {
            this._kbmDirty = false;
            this._buildKeys();
        }
    }

    _cancel(id) {
        const [realId, p] = this._getPointer(id);
        if (!p)
            return;
        this._pointers.delete(realId);
        this._clearTimer(p);
        this._closePopup(p);
        this._hidePreview(p);
        p.key.actor?.remove_style_class_name('sb-pressed');
        if (p.mode === 'swipe')
            this._setTrail(null);
        if (p.mode === 'holdmod')
            this._releaseHeld(p, false);
        if (p.mode === 'gpad')
            this._padRelease(p);
        if (p.mode === 'worddel' || p.mode === 'cursorpad')
            this._hideMessage();
        if (!this._pointers.size)
            this._releaseStrayHeld();
        if (this._kbmDirty && !this._pointers.size) {
            this._kbmDirty = false;
            this._buildKeys();
        }
    }

    _holdingKeys() {
        for (const p of this._pointers.values()) {
            if (p.mode === 'holdmod')
                return true;
        }
        return false;
    }

    // Lifting the last finger always releases held modifiers, even if a
    // release event went missing.
    _releaseStrayHeld() {
        if (!this._pointers.size)
            this._releaseGameHeld();
        if (this._holdingKeys())
            return;
        let changed = false;
        for (const [k, v] of this._mods) {
            if (v === 'held') {
                this._mods.delete(k);
                this._modKey(k, false);
                changed = true;
            }
        }
        if (changed)
            this._updateModVisuals();
    }

    // GNOME's Alt+Tab switcher (and other popups) grab all touch input, so we
    // never see the finger lift off Alt. If one opened while a modifier was
    // down, let go of every modifier — the switcher then picks the next window.
    _checkModalAfterShortcut() {
        if (this._modalCheck)
            GLib.Source.remove(this._modalCheck);
        this._modalCheck = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            this._modalCheck = 0;
            if (Main.modalCount > 0 && this._mods.size) {
                for (const p of this._pointers.values()) {
                    if (p.mode === 'holdmod')
                        p.mode = 'dropped';
                }
                this._releaseAllMods();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _releaseHeld(p, allowTap = true) {
        const kv = keyvalOf(p.key.key);
        if (this._mods.get(kv) === 'held') {
            this._mods.delete(kv);
            this._modKey(kv, false);
        }
        // Super tapped on its own (no other key while held): open the overview.
        if (allowTap && p.key.key === 'Super_L' && (this._keyCount ?? 0) === p.keyCount &&
            nowMs() - p.downAt < 500) {
            this._holdOpen(2000);
            Main.overview.toggle();
        }
    }

    _cancelAll() {
        for (const p of this._pointers.values()) {
            if (p.mode === 'holdmod')
                this._releaseHeld(p, false);
            if (p.mode === 'gpad')
                this._padRelease(p);
            this._clearTimer(p);
            this._closePopup(p);
            this._hidePreview(p);
        }
        this._pointers.clear();
        this._trailPoints = null;
    }

    _clearTimer(p) {
        if (p.timer) {
            GLib.Source.remove(p.timer);
            p.timer = 0;
        }
    }

    // ----- key preview bubble ---------------------------------------------

    _showPreview(p) {
        if (!this.cfg.keyPreview || this._layer !== 'letters' && !this._layer.startsWith('sym'))
            return;
        const k = p.key;
        let text = k.ch;
        if (this._shift !== 'off' && isLetter(text))
            text = text.toUpperCase();
        const h = Math.round(k.h * 1.05);
        const w = Math.round(k.w - TUNING.gap);
        const bubble = new St.Bin({
            style_class: 'sb-preview',
            width: w,
            height: h,
            child: new St.Label({
                text,
                style: `font-size: ${this._cssPx(h * 0.5)}px;`,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        });
        bubble.set_position(Math.round(k.x + TUNING.gap / 2), Math.round(k.y - h - 2));
        this.actor.add_child(bubble);
        p.preview = bubble;
    }

    _hidePreview(p) {
        if (p.preview) {
            p.preview.destroy();
            p.preview = null;
        }
    }

    // ----- key actions -----------------------------------------------------

    _activate(key) {
        switch (key.type) {
        case 'suggest':
            this._applySuggestion(key.slot);
            return;
        case 'emoji':
            this._commit(key.ch);
            this._pushRecent(key.ch);
            return;
        case 'emoticon':
            this._commit(key.text);
            return;
        case 'tab':
            if (key.side && this._sidePanel() === 'emoji')
                this._sideEmojiView = {cat: key.cat, page: 0};
            else if (key.side)
                this._sideEmoteView = {cat: key.cat, page: 0};
            else if (this._layer === 'emoji')
                this._emojiView = {cat: key.cat, page: 0};
            else
                this._emoteView = {cat: key.cat, page: 0};
            this._buildKeys();
            return;
        case 'pageprev':
            this._turnPage(-1, !!key.side);
            return;
        case 'settings':
            this._openPrefs?.();
            return;
        case 'sidetab':
            if (key.panel !== 'vault')
                this._target = 'app';
            if (key.panel === 'gamepad') {
                this._layer = 'gamepad';
                this.relayout();
                return;
            }
            this._settings.set_string('one-handed-panel', key.panel);
            return;
        case 'clip':
            this._commit(key.clip);
            return;
        case 'vault':
            this._vaultAction(key);
            return;
        case 'onehand':
            this._settings.set_boolean('one-handed', true);
            return;
        case 'shortcut':
            this._holdOpen();
            this._sendCombo(keyvalOf(key.mod), Clutter.unicode_to_keysym(key.ch.codePointAt(0)));
            if (key.ch === 'v' || key.ch === 'x') {
                this._history = '';
                this._lastSwipe = null;
                this._clearSuggestions();
            }
            return;
        case 'capslock':
            this._setShift(this._shift === 'lock' ? 'off' : 'lock');
            return;
        case 'sysk':
            this._systemAction(key.action);
            return;
        case 'kbmmode':
            this._kbmCombat = !this._kbmCombat;   // resync only: no key is sent
            this._buildKeys();
            return;
        case 'padlayout': {
            const order = ['standard', 'voxelrpg', 'voxelkbm'];
            const i = order.indexOf(this.cfg.padLayout);
            this._settings.set_string('pad-layout', order[(i + 1) % order.length]);
            return;
        }
        case 'pin':
            this._settings.set_boolean('pinned', !this.cfg.pinned);
            return;
        case 'keyval':
            // Tab / arrows / shortcuts can move focus out of the text box;
            // stay open through that, like Gboard (Esc may close as normal).
            if (key.key !== 'Escape')
                this._holdOpen();
            this._sendKeyval(keyvalOf(key.key));
            this._history = '';
            this._lastSwipe = null;
            this._clearSuggestions();
            return;
        case 'mod':
            if (key.key === 'Super_L' && !this._mods.has(Clutter.KEY_Super_L)) {
                // stay up so you can type into the overview's search
                this._holdOpen(2000);
                Main.overview.toggle();
                return;
            }
            this._toggleMod(keyvalOf(key.key));
            return;
        case 'onehand-full':
            this._settings.set_boolean('one-handed', false);
            return;
        case 'onehand-swap':
            this._settings.set_string('one-handed-side', this.cfg.oneHandSide === 'left' ? 'right' : 'left');
            return;
        case 'pagenext':
            this._turnPage(1, !!key.side);
            return;
        }

        if (key.type !== 'space')
            this._lastSpace = 0;
        const swiped = this._lastSwipe;
        if (key.type !== 'shift' && key.type !== 'layer')
            this._lastSwipe = null;

        if (this._modsActive() && (key.type === 'char' || key.type === 'space' || key.type === 'enter')) {
            const keyval = key.type === 'space' ? Clutter.KEY_space
                : key.type === 'enter' ? Clutter.KEY_Return
                    : Clutter.unicode_to_keysym(key.ch.toLowerCase().codePointAt(0));
            this._holdOpen();
            this._sendKeyval(keyval);
            this._history = '';
            this._clearSuggestions();
            return;
        }

        switch (key.type) {
        case 'char': {
            let ch = key.ch;
            if (this._shift !== 'off' && isLetter(ch))
                ch = ch.toUpperCase();
            if (!/[\p{L}']/u.test(ch))
                this._learnCurrentWord();
            // Typing a letter straight after a swiped word starts a new word (like Gboard).
            // Sent as one commit so GNOME doesn't merge away the space.
            if (swiped && /[\p{L}\p{N}]/u.test(ch) && this._history.endsWith(swiped.word))
                this._commit(` ${ch}`);
            else if (!(/[.,!?;:)\]}"]/.test(ch) && this._fixLoneI(ch)))
                this._commit(ch);
            if (this._shift === 'once')
                this._setShift('off');
            this._requestCompletions();
            break;
        }
        case 'space':
            this._typeSpace();
            break;
        case 'enter':
            if (this._target === 'vault') {
                this._endVaultSearch(this._vaultResults()[0]?.id ?? null);
                break;
            }
            this._learnCurrentWord();
            this._fixLoneI('');
            this._sendKeyval(Clutter.KEY_Return);
            this._history = '\n';
            this._clearSuggestions();
            if (this._autoCap && this._shift === 'off')
                this._setShift('once');
            break;
        case 'shift': {
            const now = nowMs();
            if (now - this._lastShiftTap < TUNING.shiftDoubleTapMs)
                this._setShift('lock');
            else
                this._setShift(this._shift === 'off' ? 'once' : 'off');
            this._lastShiftTap = now;
            break;
        }
        case 'layer': {
            if (this._target === 'vault' && !['letters', 'sym1', 'sym2'].includes(key.to))
                this._target = 'app';
            // entering / leaving the controller changes the keyboard's shape
            const reshape = key.to === 'gamepad' || this._layer === 'gamepad';
            this._layer = key.to;
            if (reshape)
                this.relayout();
            else
                this._buildKeys();
            break;
        }
        case 'hide':
            this.hide();
            break;
        case 'bksp':
            // handled on press
            break;
        }
    }

    _typeSpace() {
        if (this._target === 'vault') {
            this._commit(' ');
            return;
        }
        this._learnCurrentWord();
        const now = nowMs();
        if (this._fixLoneI(' ')) {
            this._lastSpace = now;
            this._requestPredictions();
            return;
        }
        if (this.cfg.doubleSpacePeriod && this._lastSpace && now - this._lastSpace < TUNING.doubleSpaceMs &&
            /[\p{L}\p{N}] $/u.test(this._history)) {
            // double space -> ". "
            this._replaceBefore(1, '. ');
            this._lastSpace = 0;
        } else {
            this._commit(' ');
            this._lastSpace = now;
        }
        if (this._autoCap && this._shift === 'off' && /[.!?] $/.test(this._history))
            this._setShift('once');
        this._requestPredictions();
    }

    // A lone "i" (or i'm / i'll / i've / i'd) typed by tapping becomes "I"
    // when the word ends. Replaces it together with the space / punctuation
    // that ended it, as one set of key presses so nothing arrives out of order.
    _fixLoneI(boundary) {
        if (!this.cfg.capitalizeI || !this._capIAllowed || this._sensitive || this._target !== 'app')
            return false;
        const m = this._history.match(/(?:^|[^\p{L}\p{N}'’])(i(?:['’](?:m|ll|ve|d))?)$/u);
        if (!m)
            return false;
        const word = m[1];
        // Typed at the very start of what we know about: make sure the app's text
        // doesn't continue a longer word (e.g. history reset in the middle of "hi").
        if (this._history.length === word.length) {
            const before = this._textBefore();
            if (before !== null && /[\p{L}\p{N}]$/u.test(before.slice(0, before.length - word.length)))
                return false;
        }
        this._replaceBefore([...word].length, `I${word.slice(1)}${boundary}`);
        return true;
    }

    _backspace(first = false) {
        // Right after a swipe, backspace removes the whole swiped word (like Gboard).
        const sw = this._lastSwipe;
        this._lastSwipe = null;
        if (this._target === 'vault') {
            this._setVaultQuery([...this._vaultQuery].slice(0, -1).join(''));
            return;
        }
        if (first && sw && this._history.endsWith(sw.word)) {
            this._deleteBefore([...sw.word].length);
            this._clearSuggestions();
            return;
        }
        this._sendKeyval(Clutter.KEY_BackSpace);
        this._history = this._history.slice(0, -1);
        this._requestCompletions();
    }

    _deleteWordBack() {
        if (this._target === 'vault') {
            this._setVaultQuery(this._vaultQuery.replace(/\S*\s*$/u, ''));
            return;
        }
        this._sendCombo(Clutter.KEY_Control_L, Clutter.KEY_BackSpace);
        this._history = '';
        this._lastSwipe = null;
        this._clearSuggestions();
    }

    // ----- sending text to apps -------------------------------------------

    _hasImFocus() {
        const im = Main.inputMethod;
        try {
            return !!(im?.currentFocus ?? im?._currentFocus);
        } catch (e) {
            return false;
        }
    }

    _commit(text) {
        if (this._target === 'vault') {
            this._setVaultQuery(this._vaultQuery + text);
            return;
        }
        this._releaseOnceMods();
        if (this._hasImFocus()) {
            Main.inputMethod.commit(text);
        } else {
            for (const ch of text)
                this._sendKeyval(Clutter.unicode_to_keysym(ch.codePointAt(0)));
        }
        this._history = (this._history + text).slice(-64);
    }

    // Replaces the last n characters with `text`. Done with real key presses
    // (backspace, then the characters) so it works in every app and stays in
    // order: the input-method delete call is unreliable on some GNOME versions,
    // and mixing it with key presses can reorder.
    _replaceBefore(n, text = '') {
        if (this._target === 'vault') {
            const q = [...this._vaultQuery];
            this._setVaultQuery(q.slice(0, n ? -n : undefined).join('') + text);
            return;
        }
        this._releaseOnceMods();
        for (let i = 0; i < n; i++)
            this._sendKeyval(Clutter.KEY_BackSpace);
        for (const ch of text)
            this._sendKeyval(ch === '\n' ? Clutter.KEY_Return : Clutter.unicode_to_keysym(ch.codePointAt(0)));
        const hist = [...this._history];
        this._history = (hist.slice(0, n ? -n : undefined).join('') + text).slice(-64);
    }

    _deleteBefore(n) {
        this._replaceBefore(n, '');
    }

    // Latched modifiers are already held down (see _toggleMod), so any key sent
    // here — from either keypad — becomes a shortcut.
    _sendKeyval(keyval) {
        if (!this._vdev)
            return;
        this._keyCount = (this._keyCount ?? 0) + 1;
        if (this._mods.size)
            this._checkModalAfterShortcut();
        this._vdev.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
        this._vdev.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
        if (this._mods.size)
            this._releaseOnceMods();
    }

    _modKey(keyval, down) {
        this._vdev?.notify_keyval(GLib.get_monotonic_time(), keyval,
            down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    }

    _holdOpen(ms = 1000) {
        this._holdOpenUntil = nowMs() + ms;
    }

    // Pinned by the user, or showing the controller (games have no text box,
    // so the "hide" signal would otherwise close it).
    get stayOpen() {
        return this.cfg.pinned || this._layer === 'gamepad';
    }

    // True right after we sent a key that may move focus (see _holdOpen).
    get holdingOpen() {
        return nowMs() < (this._holdOpenUntil ?? 0);
    }

    _modsActive() {
        return this._mods.size > 0;
    }

    _toggleMod(keyval) {
        const now = nowMs();
        const last = this._modTaps.get(keyval) ?? 0;
        this._modTaps.set(keyval, now);
        const state = this._mods.get(keyval);
        if (state === 'once' && now - last < TUNING.shiftDoubleTapMs) {
            this._mods.set(keyval, 'lock');
        } else if (state) {
            this._mods.delete(keyval);
            this._modKey(keyval, false);
        } else {
            this._mods.set(keyval, 'once');
            this._modKey(keyval, true);
        }
        this._updateModVisuals();
    }

    _releaseOnceMods() {
        let changed = false;
        for (const [k, v] of this._mods) {
            if (v === 'once') {
                this._mods.delete(k);
                this._modKey(k, false);
                changed = true;
            }
        }
        if (changed)
            this._updateModVisuals();
    }

    _releaseAllMods() {
        for (const k of this._mods.keys())
            this._modKey(k, false);
        this._mods.clear();
        this._updateModVisuals();
    }

    _updateModVisuals() {
        for (const k of this._keys) {
            if (k.type !== 'mod' || !k.actor)
                continue;
            const state = this._mods.get(keyvalOf(k.key));
            k.actor.remove_style_class_name('sb-shift-once');
            k.actor.remove_style_class_name('sb-shift-lock');
            if (state === 'once')
                k.actor.add_style_class_name('sb-shift-once');
            else if (state === 'lock')
                k.actor.add_style_class_name('sb-shift-lock');
        }
    }

    _sendCombo(modifier, keyval) {
        if (this._mods.has(modifier)) {
            this._sendKeyval(keyval);
            return;
        }
        if (!this._vdev)
            return;
        const t = GLib.get_monotonic_time();
        this._vdev.notify_keyval(t, modifier, Clutter.KeyState.PRESSED);
        this._vdev.notify_keyval(t, keyval, Clutter.KeyState.PRESSED);
        this._vdev.notify_keyval(t, keyval, Clutter.KeyState.RELEASED);
        this._vdev.notify_keyval(t, modifier, Clutter.KeyState.RELEASED);
    }

    // ----- long-press popup ------------------------------------------------

    _openPopup(p, chars) {
        const key = p.key;
        p.mode = 'popup';
        key.actor.remove_style_class_name('sb-pressed');

        const cellW = Math.round(Math.min(this._unit * 0.85, key.type === 'emoji' ? key.h * 1.1 : 1e9));
        const cellH = Math.round(Math.min(key.h * 0.95, this._rowUnit * 0.95));
        const inner = 4;
        const box = new St.BoxLayout({style_class: 'sb-popup'});
        const cells = chars.map(c => {
            const cell = new St.Bin({
                style_class: 'sb-popup-key',
                width: cellW,
                height: cellH,
                child: new St.Label({
                    text: c,
                    style: `font-size: ${this._cssPx(cellH * (key.type === 'emoji' ? 0.5 : 0.42))}px;`,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
            });
            box.add_child(cell);
            return cell;
        });

        const popupW = chars.length * cellW + inner * 2;
        const centre = key.x + key.w / 2;
        const px = Math.max(4, Math.min(this._width - popupW - 4, centre - popupW / 2));
        const py = key.y - cellH - inner * 2 - 4;
        box.set_position(Math.round(px), Math.round(py));
        this.actor.add_child(box);

        p.popup = {box, cells, chars, x0: px + inner, cellW, sel: 0};
        this._updatePopup(p);
    }

    _updatePopup(p) {
        const pop = p.popup;
        if (!pop)
            return;
        let idx = Math.floor((p.x - pop.x0) / pop.cellW);
        idx = Math.max(0, Math.min(pop.chars.length - 1, idx));
        pop.sel = idx;
        pop.cells.forEach((c, i) => {
            if (i === idx)
                c.add_style_class_name('sb-selected');
            else
                c.remove_style_class_name('sb-selected');
        });
    }

    _commitPopup(p) {
        const pop = p.popup;
        if (!pop)
            return;
        const ch = pop.chars[pop.sel];
        this._closePopup(p);
        if (p.key.type === 'emoji') {
            this._commit(ch);
            this._pushRecent(ch);
            return;
        }
        this._lastSwipe = null;
        this._lastSpace = 0;
        this._commit(ch);
        if (this._shift === 'once')
            this._setShift('off');
        this._requestCompletions();
    }

    _closePopup(p) {
        if (p.popup) {
            p.popup.box.destroy();
            p.popup = null;
        }
    }

    // ----- what's before the cursor ---------------------------------------

    // Text before the cursor as reported by the app, or null if unknown.
    _textBefore() {
        // Apps that don't talk to the input method (many Chromium/Electron apps)
        // leave GNOME holding the previous app's text: ignore it then.
        if (!this._hasImFocus())
            return null;
        try {
            const im = Main.inputMethod;
            const text = im?._surroundingText;
            const cursor = im?._surroundingTextCursor;
            if (typeof text === 'string')
                return text.slice(0, typeof cursor === 'number' ? cursor : text.length);
        } catch (e) {}
        return null;
    }

    _contextText() {
        return this._history.length ? this._history : this._textBefore() ?? '';
    }

    _charBefore() {
        const t = this._contextText();
        return t ? t.slice(-1) : null;
    }

    // The word before the cursor (skipping a half-typed one), if it's in the same sentence.
    _prevWord(skipCurrent) {
        let t = this._contextText();
        if (skipCurrent)
            t = t.replace(/[\p{L}']+$/u, '');
        const m = t.match(/([\p{L}']+)[ \t]*$/u);
        return m ? m[1].toLowerCase() : null;
    }

    _learnCurrentWord() {
        if (!this.cfg.learnWords || this._sensitive || this._target !== 'app')
            return;
        const m = this._history.match(/[\p{L}']+$/u);
        if (!m || m[0].length < 2)
            return;
        this._engine?.send({type: 'learn', word: m[0], prev: this._prevWord(true)});
    }

    // ----- swipe -----------------------------------------------------------

    // `path` is a list of {x, y, t} in keyboard-local pixels.
    _onSwipe(path) {
        if (!this._engine || !this._letterFrame)
            return;
        if (!this._engine.ready || !this._engine.hasModel) {
            this._engine.request({type: 'ping'}, () => {}); // restarts a dead helper
            this._flash(this._engine.statusText() || 'Swipe engine not ready');
            return;
        }

        const f = this._letterFrame;
        const norm = (x, y) => [(x - f.x) / f.w, (y - f.y) / f.h];
        const keys = {};
        for (const k of this._keys) {
            if (k.type === 'char' && /^[a-z]$/.test(k.ch))
                keys[k.ch] = norm(k.x + k.w / 2, k.y + k.h / 2);
        }
        const t0 = path[0].t;
        const points = path.map(p => [...norm(p.x, p.y), p.t - t0]);

        const shift = this._shift;
        if (this._shift === 'once')
            this._setShift('off');
        this._lastSpace = 0;

        const seq = ++this._swipeSeq;
        const prev = this._target === 'app' ? this._prevWord(false) : null;
        this._engine.request({type: 'swipe', points, keys, prev, n: 3}, msg => {
            if (!this._shown || seq !== this._swipeSeq)
                return;
            const words = (msg.words ?? []).map(w => {
                if (shift === 'lock')
                    return w.toUpperCase();
                if (shift === 'once')
                    return w[0].toUpperCase() + w.slice(1);
                return w;
            });
            if (!words.length) {
                this._flash(msg.error ? `Swipe error: ${msg.error}` : 'No match');
                return;
            }
            const before = this._target === 'vault' ? this._vaultQuery.slice(-1) || null : this._charBefore();
            const sep = before && !/[\s([{"'“‘/-]/.test(before) ? ' ' : '';
            if (sep)
                this._learnCurrentWord();
            this._commit(sep + words[0]);
            if (this._target !== 'app')
                return;
            this._lastSwipe = {word: words[0]};
            this._setSuggestions('swipe', words);
        });
    }

    // ----- Bitwarden (🔑) --------------------------------------------------
    //
    // Logins come from rbw (see vault.js). Only names, usernames and websites
    // are kept in memory; a password or 2FA code is fetched when you tap fill,
    // typed straight into the app with key presses, and dropped. It never goes
    // into the clipboard, the suggestion history, learned words or the logs.

    _vaultVisible() {
        if (this._layer === 'vault')
            return true;
        return !!this._side && this._layer !== 'gamepad' && this._sidePanel() === 'vault';
    }

    _focusInfo() {
        const win = global.display.focus_window;
        let title = '', wmClass = '';
        try {
            title = win?.get_title() ?? '';
            wmClass = win?.get_wm_class() ?? '';
        } catch (e) {}
        return {win, title, wmClass};
    }

    // Logins whose website or name fits the window you're typing in.
    _vaultMatches() {
        if (this._vault?.state !== 'unlocked')
            return [];
        const {title, wmClass} = this._focusInfo();
        return windowMatches(this._vault.items, title, wmClass);
    }

    // What the 🔑 list shows: search results, or this window's logins first.
    _vaultResults() {
        const items = this._vault?.items ?? [];
        if (this._vaultQuery.trim())
            return searchItems(items, this._vaultQuery);
        const matches = this._vaultMatches();
        const ids = new Set(matches.map(m => m.id));
        return [...matches, ...items.filter(i => !ids.has(i.id))];
    }

    _setVaultQuery(q) {
        if (!this._vaultQuery)
            q = q.trimStart();
        this._vaultQuery = q.slice(0, 60);
        this._vaultPage = 0;
        this._vaultSel = null;
        this._renderSuggestions();
        if (this._side && this._layer !== 'vault' && this._sidePanel() === 'vault')
            this._rebuildSidePanel();    // live results beside the keyboard
    }

    _endVaultSearch(openId) {
        this._target = 'app';
        if (openId)
            this._vaultSel = openId;
        if (this._side) {
            this._buildKeys();
        } else {
            this._layer = 'vault';
            this._buildKeys();
        }
    }

    // Rebuild just the side panel (cheap, and doesn't cancel fingers on the keys).
    _rebuildSidePanel() {
        if (!this._side) {
            this._buildKeys();
            return;
        }
        if ([...this._pointers.values()].some(p => p.key?.side))
            return;
        const gone = new Set(this._sideKeys);
        for (const k of this._sideKeys)
            k.actor?.destroy();
        this._keys = this._keys.filter(k => !gone.has(k));
        this._sideKeys = [];
        this._buildSidePanel();
    }

    _vaultRebuild() {
        if (!this._shown || !this.actor)
            return;
        if (this._side && this._layer !== 'vault' && this._sidePanel() === 'vault')
            this._rebuildSidePanel();
        else if (this._layer === 'vault')
            this._buildKeys();
    }

    // A status line on the 🔑 page (and in the suggestion bar), for a few seconds.
    _vaultSay(text) {
        this._vaultNote = text;
        this._flash(text);
        if (this._vaultNoteTimer)
            GLib.Source.remove(this._vaultNoteTimer);
        this._vaultNoteTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4000, () => {
            this._vaultNoteTimer = 0;
            this._vaultNote = '';
            this._vaultRebuild();
            return GLib.SOURCE_REMOVE;
        });
        this._vaultRebuild();
    }

    // Lock again after this many minutes without using it.
    _vaultTouch() {
        if (this._vaultLockTimer)
            GLib.Source.remove(this._vaultLockTimer);
        const mins = Math.max(1, this.cfg.vaultLockMinutes || 5);
        this._vaultLockTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, mins * 60, () => {
            this._vaultLockTimer = 0;
            this._vaultLock();
            return GLib.SOURCE_REMOVE;
        });
    }

    _vaultLock() {
        if (this._vaultLockTimer) {
            GLib.Source.remove(this._vaultLockTimer);
            this._vaultLockTimer = 0;
        }
        this._vault?.lock();
        this._vaultSel = null;
        this._vaultQuery = '';
        this._vaultConfirm = null;
        if (this._target === 'vault')
            this._target = 'app';
        if (this._sugg.kind === 'vault')
            this._clearSuggestions();
        this._vaultRebuild();
    }

    async _vaultRefresh() {
        const v = this._vault;
        if (!v)
            return;
        const before = `${v.state}:${v.items.length}`;
        try {
            await v.refresh();
        } catch (e) {
            console.warn('[SwipeBoard] Bitwarden check failed');
            return;
        }
        if (this._vault !== v)
            return;
        if (v.state === 'unlocked' && !this._vaultLockTimer)
            this._vaultTouch();
        if (`${v.state}:${v.items.length}` !== before)
            this._vaultRebuild();
    }

    // Runs a slow vault job (unlock / sync) with a "working" note on the page.
    async _vaultBusy(note, job) {
        const v = this._vault;
        this._vaultNote = note;
        v.state = 'busy';
        this._vaultRebuild();
        let err = null;
        try {
            err = await job();
        } catch (e) {
            err = 'Bitwarden error — run ./doctor.sh';
        }
        if (this._vault !== v)
            return;
        if (v.state === 'busy')
            v.state = 'unknown';
        this._vaultNote = '';
        if (err)
            this._vaultSay(err);
        else
            this._vaultRebuild();
        if (v.state === 'unlocked') {
            this._vaultTouch();
            this._offerVault();
        }
    }

    _vaultUnlock() {
        return this._vaultBusy('Type your master password in the Bitwarden window…', () => this._vault.unlock());
    }

    _openVaultPage() {
        this._target = 'app';
        if (this._side) {
            if (this._sidePanel() === 'vault')
                this._buildKeys();
            else
                this._settings.set_string('one-handed-panel', 'vault');
        } else {
            this._layer = 'vault';
            this._buildKeys();
        }
    }

    _vaultAction(key) {
        if (this._vault?.state === 'unlocked')
            this._vaultTouch();
        switch (key.act) {
        case 'search':
            this._target = 'vault';
            this._vaultSel = null;
            if (PANEL_LAYERS.includes(this._layer))
                this._layer = 'letters';
            this._buildKeys();
            break;
        case 'sync':
            this._vaultBusy('Syncing with Bitwarden…', () => this._vault.sync());
            break;
        case 'lock':
            this._vaultLock();
            this._vaultSay('🔒 Bitwarden locked');
            break;
        case 'unlock':
            this._vaultUnlock();
            break;
        case 'open':
            this._vaultSel = key.id;
            this._vaultConfirm = null;
            this._vaultRebuild();
            break;
        case 'back':
            this._vaultSel = null;
            this._vaultConfirm = null;
            this._vaultRebuild();
            break;
        case 'page':
            this._vaultPage += key.dir;
            this._vaultRebuild();
            break;
        case 'fill':
            this._vaultFill(key.id, key.what, false);
            break;
        }
    }

    // A tap on a 🔑 chip in the suggestion bar of a login field.
    _vaultChip(act) {
        if (act.kind === 'unlock')
            this._vaultUnlock();
        else if (act.kind === 'open')
            this._openVaultPage();
        else if (act.kind === 'fill')
            this._vaultFill(act.id, act.what, true);
    }

    // In a password or email field: offer this window's logins above the keyboard.
    async _offerVault() {
        const v = this._vault;
        if (!v || !this.cfg.vaultFieldChip || !this._loginField || this._target !== 'app' ||
            v.state === 'busy' || !v.configured)
            return;
        const seq = ++this._offerSeq;
        try {
            await v.refresh();
        } catch (e) {
            return;
        }
        if (seq !== this._offerSeq || this._vault !== v || !this._shown || !this._loginField ||
            this._history || this._target !== 'app' || (this._sugg.kind && this._sugg.kind !== 'vault'))
            return;
        let words, actions;
        if (v.state === 'locked') {
            words = ['', '🔑 Unlock Bitwarden', ''];
            actions = [null, {kind: 'unlock'}, null];
        } else if (v.state === 'unlocked') {
            if (!this._vaultLockTimer)
                this._vaultTouch();
            const m = this._vaultMatches();
            const what = this._passwordField ? 'pass' : 'user';
            const label = it => {
                const twin = m.filter(o => o.name === it.name).length > 1;
                return `🔑 ${it.name}${twin && it.user ? ` · ${it.user}` : ''}`;
            };
            if (m.length) {
                words = [m[1] ? label(m[1]) : '', label(m[0]), '🔑 More…'];
                actions = [m[1] ? {kind: 'fill', id: m[1].id, what} : null,
                    {kind: 'fill', id: m[0].id, what}, {kind: 'open'}];
            } else {
                words = ['', '🔑 Bitwarden', ''];
                actions = [null, {kind: 'open'}, null];
            }
        } else {
            return;
        }
        this._sugg = {kind: 'vault', slotWords: words, actions};
        this._renderSuggestions();
    }

    _capsLockOn() {
        try {
            return Clutter.get_default_backend().get_default_seat().get_keymap().get_caps_lock_state();
        } catch (e) {
            return false;
        }
    }

    // Types text as key presses, bypassing everything that remembers or
    // changes typing (history, suggestions, auto-capitals).
    _typeSecret(text) {
        for (const ch of text) {
            if (ch === '\n' || ch === '\r')
                continue;
            const kv = ch === '\t' ? Clutter.KEY_Tab : Clutter.unicode_to_keysym(ch.codePointAt(0));
            this._vdev?.notify_keyval(GLib.get_monotonic_time(), kv, Clutter.KeyState.PRESSED);
            this._vdev?.notify_keyval(GLib.get_monotonic_time(), kv, Clutter.KeyState.RELEASED);
        }
    }

    _tapKey(keyval) {
        this._vdev?.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
        this._vdev?.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    }

    // what: 'user' | 'pass' | 'login' (username ⇥ password) | 'signin' (… ⏎) | 'code'
    // A login that doesn't match the window needs a second tap to confirm.
    async _vaultFill(id, what, matchedOnly) {
        const v = this._vault;
        if (!v)
            return;
        if (v.state !== 'unlocked') {
            await this._vaultRefresh();
            if (v.state !== 'unlocked') {
                this._vaultSay('Bitwarden is locked');
                return;
            }
        }
        const it = v.items.find(i => i.id === id);
        if (!it)
            return;
        const {win, title, wmClass} = this._focusInfo();
        const matched = windowMatches([it], title, wmClass).length > 0;
        if (!matched && !matchedOnly) {
            const c = this._vaultConfirm;
            if (!c || c.id !== id || c.what !== what || c.until < nowMs()) {
                this._vaultConfirm = {id, what, until: nowMs() + 5000, title: cleanTitle(title)};
                // the "tap again" offer runs out
                if (this._vaultConfirmTimer)
                    GLib.Source.remove(this._vaultConfirmTimer);
                this._vaultConfirmTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5100, () => {
                    this._vaultConfirmTimer = 0;
                    this._vaultConfirm = null;
                    this._vaultRebuild();
                    return GLib.SOURCE_REMOVE;
                });
                this._vaultRebuild();
                return;
            }
        }
        this._vaultConfirm = null;
        if (this._capsLockOn()) {
            this._vaultSay('Caps Lock is on — turn it off first');
            return;
        }

        // In a password box, "fill login" means just the password.
        const both = what === 'login' || what === 'signin';
        const wantUser = what === 'user' || (both && !this._passwordField);
        const wantPass = what === 'pass' || both;
        const user = wantUser ? it.user : '';
        if (what === 'user' && !user) {
            this._vaultSay('No username saved for this login');
            return;
        }
        let secret = '';
        if (what === 'code' || wantPass) {
            const r = what === 'code' ? await v.code(id) : await v.get(id, 'password');
            if (r.error || !r.value) {
                this._vaultSay(r.error ?? 'No password saved for this login');
                return;
            }
            secret = r.value;
        }
        if (this._vault !== v)
            return;
        // Don't type into something else if focus moved while we fetched it.
        if (global.display.focus_window !== win) {
            this._vaultSay('The window changed — nothing was filled');
            return;
        }

        this._releaseAllMods();
        this._holdOpen(1500);
        if (user)
            this._typeSecret(user);
        if (user && secret)
            this._tapKey(Clutter.KEY_Tab);
        if (secret)
            this._typeSecret(secret);
        if (what === 'signin')
            this._tapKey(Clutter.KEY_Return);
        secret = '';

        this._history = '';
        this._lastSwipe = null;
        this._sugg = {kind: null, slotWords: ['', '', '']};
        this._renderSuggestions();
        this._vaultTouch();
        this._vaultRebuild();
    }

    // The 🔑 page. side = in the one-handed side panel; topRow = the full-width
    // page's top bar (the search row goes there).
    _buildVault(x, y, w, h, side, topRow = null) {
        const v = this._vault;
        // Full width: keys are hit exactly (like the controller's), and a blank
        // row under them makes a touch between keys do nothing.
        const add = (key, opts = {}) => {
            if (side)
                return this._addSideKey(key, opts);
            const k = this._addKey(key, null, opts);
            this._zoneKeys.push(k);
            return k;
        };
        if (!side) {
            const blank = {type: 'noop', x, y, w, h};
            this._rows.push({y, h, keys: [blank]});
        }
        const left = k => {
            if (k.label)
                k.label.x_align = Clutter.ActorAlign.START;
            return k;
        };
        const msg = (text, my, mh) => add({type: 'noop', x, y: my, w, h: mh, cls: 'sb-message', text},
            {fontScale: Math.min(0.1, 24 / mh)});

        if (v.state === 'unknown' || v.state === 'locked' || v.state === 'unlocked')
            this._vaultRefresh();

        // search box, sync, lock / unlock
        let hy, hh;
        if (topRow) {
            hy = topRow.y;
            hh = topRow.h;
        } else {
            hh = this._rowUnit * 0.8;
            hy = y;
            y += hh;
            h -= hh;
        }
        const bw = Math.min(hh * 2.2, w * 0.16);
        const searching = this._target === 'vault';
        const q = this._vaultQuery;
        left(add({type: 'vault', act: 'search', x, y: hy, w: w - 2 * bw, h: hh,
            cls: `sb-clip ${searching ? 'sb-active' : ''}`,
            text: searching ? `🔎 ${q}▏` : `🔎 ${q || 'Search logins'}`}, {fontScale: 0.42, gap: 4}));
        add({type: 'vault', act: 'sync', x: x + w - 2 * bw, y: hy, w: bw, h: hh, cls: 'sb-mod',
            icon: 'view-refresh-symbolic'}, {iconScale: 0.45, gap: 4});
        const unlocked = v.state === 'unlocked';
        add({type: 'vault', act: unlocked ? 'lock' : 'unlock', x: x + w - bw, y: hy, w: bw, h: hh,
            cls: 'sb-mod', icon: unlocked ? 'changes-prevent-symbolic' : 'changes-allow-symbolic'},
        {iconScale: 0.45, gap: 4});

        // a status line along the bottom
        if (this._vaultNote && v.state !== 'busy') {
            const nh = this._rowUnit * 0.55;
            msg(this._vaultNote, y + h - nh, nh);
            h -= nh;
        }

        switch (v.state) {
        case 'missing':
            msg('Bitwarden isn\'t set up yet.\nRun ./setup-vault.sh in the linux-tablet-keyboard folder.', y, h);
            break;
        case 'nosetup':
            msg('Bitwarden needs logging in.\nRun ./setup-vault.sh in the linux-tablet-keyboard folder.', y, h);
            break;
        case 'busy':
            msg(this._vaultNote || 'Working…', y, h);
            break;
        case 'locked': {
            const uw = Math.min(w * 0.7, this._rowUnit * 6);
            const uh = Math.min(h * 0.45, this._rowUnit * 1.2);
            add({type: 'vault', act: 'unlock', x: x + (w - uw) / 2, y: y + (h - uh) / 2, w: uw, h: uh,
                cls: 'sb-enter', text: '🔓  Unlock Bitwarden'}, {fontScale: 0.3});
            break;
        }
        case 'unlocked': {
            const sel = this._vaultSel && v.items.find(i => i.id === this._vaultSel);
            if (sel)
                this._buildVaultLogin(sel, x, y, w, h, add, left, msg);
            else
                this._buildVaultList(x, y, w, h, add, left, msg);
            break;
        }
        default:
            msg('Checking Bitwarden…', y, h);
        }
    }

    _buildVaultList(x, y, w, h, add, left, msg) {
        const items = this._vaultResults();
        if (!items.length) {
            msg(this._vaultQuery ? 'No logins match your search.' : 'No logins in your vault yet.', y, h);
            return;
        }
        const matchIds = new Set(this._vaultQuery ? [] : this._vaultMatches().map(m => m.id));
        const rowH = this._rowUnit * 0.75;
        const cols = w > this._rowUnit * 9 ? 2 : 1;
        let perCol = Math.max(1, Math.floor(h / rowH));
        let pages = Math.ceil(items.length / (perCol * cols));
        if (pages > 1) {
            perCol = Math.max(1, Math.floor((h - rowH) / rowH));
            pages = Math.ceil(items.length / (perCol * cols));
        }
        const per = perCol * cols;
        this._vaultPage = Math.max(0, Math.min(this._vaultPage, pages - 1));
        const cw = w / cols;
        items.slice(this._vaultPage * per, (this._vaultPage + 1) * per).forEach((it, i) => {
            const c = Math.floor(i / perCol), r = i % perCol;
            const star = matchIds.has(it.id);
            left(add({type: 'vault', act: 'open', id: it.id, x: x + c * cw, y: y + r * rowH, w: cw, h: rowH,
                cls: `sb-clip ${star ? 'sb-sugg-best' : ''}`,
                text: `${star ? '★ ' : ''}${it.name || '(no name)'}${it.user ? `   ·  ${it.user}` : ''}`},
            {fontScale: 0.34, gap: 4}));
        });
        if (pages > 1) {
            const py = y + h - rowH;
            const pw = Math.min(w / 3, rowH * 2.5);
            const px = x + (w - 3 * pw) / 2;
            if (this._vaultPage > 0)
                add({type: 'vault', act: 'page', dir: -1, x: px, y: py, w: pw, h: rowH, cls: 'sb-tab', text: '‹'}, {fontScale: 0.5, gap: 4});
            add({type: 'noop', x: px + pw, y: py, w: pw, h: rowH, cls: 'sb-tab sb-pageinfo',
                text: `${this._vaultPage + 1}/${pages}`}, {fontScale: 0.3, gap: 4});
            if (this._vaultPage < pages - 1)
                add({type: 'vault', act: 'page', dir: 1, x: px + 2 * pw, y: py, w: pw, h: rowH, cls: 'sb-tab', text: '›'}, {fontScale: 0.5, gap: 4});
        }
    }

    // One login: what to fill.
    _buildVaultLogin(it, x, y, w, h, add, left, msg) {
        const {title, wmClass} = this._focusInfo();
        const matched = windowMatches([it], title, wmClass).length > 0;
        const th = this._rowUnit * 0.7;
        left(add({type: 'vault', act: 'back', x, y, w, h: th, cls: 'sb-tab',
            text: `‹  ${it.name || '(no name)'}${it.user ? `  ·  ${it.user}` : ''}`}, {fontScale: 0.38, gap: 4}));
        y += th;
        h -= th;
        if (!matched) {
            const nh = this._rowUnit * 0.5;
            msg('Not saved for this window — you\'ll tap twice to fill', y, nh);
            y += nh;
            h -= nh;
        }
        const inPw = this._passwordField;
        const buttons = [
            ['user', 'Username'],
            ['pass', 'Password'],
            ['login', inPw ? 'Password (login)' : 'Username ⇥ Password'],
            ['signin', 'Fill & sign in ⏎'],
            ['code', '2FA code'],
            ['back', '‹ Back'],
        ];
        const cols = 2, rowsN = Math.ceil(buttons.length / cols);
        const bh = Math.min(h / rowsN, this._rowUnit * 1.1);
        const bwid = w / cols;
        const c = this._vaultConfirm;
        const pending = c && c.id === it.id && c.until > nowMs() ? c : null;
        buttons.forEach(([what, text], i) => {
            const bx = x + (i % cols) * bwid, by = y + Math.floor(i / cols) * bh;
            const confirm = pending && pending.what === what;
            const label = confirm ? `Tap again: fill “${(pending.title || 'this window').slice(0, 24)}”` : text;
            const key = what === 'back'
                ? {type: 'vault', act: 'back', text: label, cls: 'sb-mod'}
                : {type: 'vault', act: 'fill', id: it.id, what, text: label,
                    cls: confirm || what === 'signin' ? 'sb-enter' : 'sb-mod'};
            add({...key, x: bx, y: by, w: bwid, h: bh}, {fontScale: confirm ? 0.24 : 0.3});
        });
    }

    // ----- suggestions -----------------------------------------------------

    _suggestionsAllowed() {
        return this._engine?.ready && this._target === 'app' && !this._sensitive &&
            this._layer === 'letters';
    }

    _requestCompletions() {
        if (!this.cfg.wordCompletions || !this._suggestionsAllowed()) {
            this._clearSuggestions();
            return;
        }
        const m = this._history.match(/[\p{L}']+$/u);
        if (!m || m[0].length > 30) {
            this._clearSuggestions();
            return;
        }
        const prefix = m[0];
        this._pendingPrefix = prefix;
        this._engine.request({type: 'complete', prefix, prev: this._prevWord(true), n: 3}, msg => {
            if (!this._shown || this._pendingPrefix !== prefix || this._lastSwipe)
                return;
            const words = (msg.words ?? []).map(w => matchCase(w, prefix));
            if (words.length)
                this._setSuggestions('complete', words, prefix);
            else
                this._clearSuggestions();
        });
    }

    _requestPredictions() {
        this._clearSuggestions();
        if (!this.cfg.nextWord || !this._suggestionsAllowed())
            return;
        const prev = this._prevWord(false);
        if (!prev)
            return;
        const token = `predict:${prev}:${this._history.length}`;
        this._pendingPrefix = token;
        this._engine.request({type: 'predict', prev, n: 3}, msg => {
            if (!this._shown || this._pendingPrefix !== token || this._lastSwipe)
                return;
            const words = msg.words ?? [];
            if (words.length) {
                const cap = this._shift !== 'off';
                this._setSuggestions('predict', cap ? words.map(w => w[0].toUpperCase() + w.slice(1)) : words);
            }
        });
    }

    // words[0] is the best guess and goes in the middle slot.
    _setSuggestions(kind, words, prefix = '') {
        if (this._flashTimer) {
            GLib.Source.remove(this._flashTimer);
            this._flashTimer = 0;
        }
        this._sugg = {kind, prefix, slotWords: [words[1] ?? '', words[0] ?? '', words[2] ?? '']};
        this._renderSuggestions();
    }

    _clearSuggestions() {
        this._pendingPrefix = null;
        if (this._flashTimer)
            return; // leave a status message up until it times out
        this._sugg = {kind: null, slotWords: ['', '', '']};
        this._renderSuggestions();
    }

    // A message in the suggestion bar that stays until _hideMessage().
    _showMessage(text) {
        if (this._flashTimer) {
            GLib.Source.remove(this._flashTimer);
            this._flashTimer = 0;
        }
        this._sugg = {kind: 'message', slotWords: ['', text, '']};
        this._renderSuggestions();
    }

    _hideMessage() {
        if (this._sugg.kind === 'message' && !this._flashTimer)
            this._clearSuggestions();
    }

    _flash(text) {
        if (this._flashTimer)
            GLib.Source.remove(this._flashTimer);
        this._sugg = {kind: 'message', slotWords: ['', text, '']};
        this._renderSuggestions();
        this._flashTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
            this._flashTimer = 0;
            this._clearSuggestions();
            return GLib.SOURCE_REMOVE;
        });
    }

    _renderSuggestions() {
        if (this._target === 'vault') {
            const top = this._vaultResults()[0];
            const words = ['✓ Done', `🔎 ${this._vaultQuery}▏`, top ? `🔑 ${top.name}` : ''];
            this._suggKeys.forEach((k, i) => {
                if (k.label)
                    k.label.text = words[i];
            });
            return;
        }
        this._suggKeys.forEach((k, i) => {
            if (k.label)
                k.label.text = this._sugg.slotWords[i] ?? '';
        });
    }

    _applySuggestion(slot) {
        if (this._target === 'vault') {
            this._endVaultSearch(slot === 2 ? this._vaultResults()[0]?.id ?? null : null);
            return;
        }
        const s = this._sugg;
        if (s.kind === 'vault') {
            const act = s.actions?.[slot];
            if (act)
                this._vaultChip(act);
            return;
        }
        const word = s.slotWords[slot];
        if (!word || s.kind === 'message' || !s.kind)
            return;

        if (s.kind === 'swipe') {
            const current = this._lastSwipe?.word;
            if (!current || word === current)
                return;
            if (!this._history.endsWith(current)) {
                this._clearSuggestions();
                return;
            }
            this._replaceBefore([...current].length, word);
            this._lastSwipe = {word};
            const others = s.slotWords.filter(w => w && w !== word);
            this._setSuggestions('swipe', [word, ...others]);
        } else if (s.kind === 'complete') {
            if (!this._history.endsWith(s.prefix)) {
                this._clearSuggestions();
                return;
            }
            this._commitWord(word, this._prevWord(true), [...s.prefix].length);
        } else if (s.kind === 'predict') {
            this._commitWord(word, this._prevWord(false), 0);
        }
    }

    // Types a chosen word plus a space. It must go to the app as ONE commit:
    // GNOME merges commits sent back-to-back, so "word" then " " would
    // arrive as just " ".
    _commitWord(word, prev, replaceN) {
        if (this.cfg.learnWords && !this._sensitive)
            this._engine?.send({type: 'learn', word, prev});
        this._lastSwipe = null;
        if (replaceN)
            this._replaceBefore(replaceN, `${word} `);
        else
            this._commit(`${word} `);
        if (this._shift === 'once')
            this._setShift('off');
        this._requestPredictions();
    }
}

// ---------------------------------------------------------------------------
// Top-bar button: tap to show/hide the keyboard
// ---------------------------------------------------------------------------
const Indicator = GObject.registerClass(
class SwipeBoardIndicator extends PanelMenu.Button {
    _init(board) {
        super._init(0.0, 'SwipeBoard', true);
        this._board = board;
        this.add_child(new St.Icon({
            icon_name: 'input-keyboard-symbolic',
            style_class: 'system-status-icon',
        }));
    }

    vfunc_event(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_RELEASE || type === Clutter.EventType.TOUCH_END) {
            this._board.toggle();
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_STOP;
        return Clutter.EVENT_PROPAGATE;
    }
});

// ---------------------------------------------------------------------------
// Extension entry point
// ---------------------------------------------------------------------------
export default class SwipeBoardExtension extends Extension {
    enable() {
        this._signals = [];
        this._lastDeviceTouch = false;
        this._settings = this.getSettings();

        this._engine = new SwipeEngine(
            GLib.build_filenamev([this.path, 'helper', 'swipeboard_helper.py']));
        this._board = new SwipeBoard(this._engine, this._settings, this.path, () => {
            try {
                this.openPreferences();
            } catch (e) {
                console.warn(`[SwipeBoard] could not open settings: ${e.message}`);
            }
        });
        this._indicator = new Indicator(this._board);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._suppressBuiltinKeyboard();
        this._forwardDialogEvents();

        this._connect(global.backend, 'last-device-changed', (_b, device) => {
            const type = device.get_device_type();
            if (type === Clutter.InputDeviceType.KEYBOARD_DEVICE)
                return;
            this._lastDeviceTouch = type === Clutter.InputDeviceType.TOUCHSCREEN_DEVICE;
        });

        // Remember the app's last show/hide request, so unpinning can catch up
        // on a "hide" that was ignored while pinned.
        this._panelState = null;
        this._connect(this._settings, 'changed::pinned', () => {
            if (!this._settings.get_boolean('pinned') &&
                this._panelState === Clutter.InputPanelState.OFF)
                this._board.hide();
        });

        this._connect(Main.inputMethod, 'input-panel-state', (_im, state) => {
            if (state !== Clutter.InputPanelState.TOGGLE)
                this._panelState = state;
            switch (state) {
            case Clutter.InputPanelState.OFF:
                if (!this._board.holdingOpen && !this._board.stayOpen)
                    this._board.hide();
                break;
            case Clutter.InputPanelState.ON:
                if (this._shouldAutoShow())
                    this._board.show();
                break;
            case Clutter.InputPanelState.TOGGLE:
                this._board.toggle();
                break;
            }
        });

        this._connect(Main.layoutManager, 'monitors-changed', () => {
            if (this._board.visible)
                this._board.relayout();
        });
    }

    disable() {
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch (e) {}
        }
        this._signals = [];

        this._restoreBuiltinKeyboard();
        this._restoreDialogEvents();

        this._indicator?.destroy();
        this._indicator = null;
        this._board?.destroy();
        this._board = null;
        this._engine?.destroy();
        this._engine = null;
        this._settings = null;
    }

    _shouldAutoShow() {
        const cfg = this._board.cfg;
        if (!cfg.autoShow || !this._lastDeviceTouch)
            return false;
        if (cfg.requireTabletMode) {
            const seat = Clutter.get_default_backend().get_default_seat();
            return seat.get_touch_mode();
        }
        return true;
    }

    _connect(obj, signal, handler) {
        try {
            this._signals.push([obj, obj.connect(signal, handler)]);
        } catch (e) {
            console.warn(`[SwipeBoard] could not connect ${signal}: ${e.message}`);
        }
    }

    // System dialogs (Wi-Fi password, authentication…) grab all input and pass
    // each event to Main.keyboard.maybeHandleEvent() so GNOME's own keyboard
    // keeps working (see ui/modalDialog.js). Teach it about ours too: forward
    // touches that land on SwipeBoard, or that belong to a touch it's tracking.
    _forwardDialogEvents() {
        const km = Main.keyboard;
        if (!km || typeof km.maybeHandleEvent !== 'function')
            return;
        this._hadOwnMaybe = Object.prototype.hasOwnProperty.call(km, 'maybeHandleEvent');
        this._origMaybe = km.maybeHandleEvent;
        const orig = this._origMaybe;
        km.maybeHandleEvent = event => {
            const board = this._board;
            if (board?.visible && board.actor) {
                let actor = null;
                try {
                    actor = global.stage.get_event_actor(event);
                } catch (e) {}
                const onBoard = actor && (actor === board.actor || board.actor.contains(actor));
                if (onBoard || board.ownsEvent(event)) {
                    board.actor.event(event, true);
                    board.actor.event(event, false);
                    return true;
                }
            }
            return orig.call(km, event);
        };
        this._maybePatched = true;
    }

    _restoreDialogEvents() {
        if (!this._maybePatched)
            return;
        const km = Main.keyboard;
        if (this._hadOwnMaybe)
            km.maybeHandleEvent = this._origMaybe;
        else
            delete km.maybeHandleEvent;
        this._maybePatched = false;
    }

    // GNOME pops up its own keyboard when the last input was a touchscreen.
    // Make it think it never was, so only ours appears.
    _suppressBuiltinKeyboard() {
        const km = Main.keyboard;
        if (!km || typeof km._lastDeviceIsTouchscreen !== 'function')
            return;
        this._hadOwnLastDevice = Object.prototype.hasOwnProperty.call(km, '_lastDeviceIsTouchscreen');
        this._origLastDevice = km._lastDeviceIsTouchscreen;
        km._lastDeviceIsTouchscreen = () => false;
        this._patched = true;
        try {
            km._syncEnabled();
        } catch (e) {
            console.warn(`[SwipeBoard] _syncEnabled failed: ${e.message}`);
        }
    }

    _restoreBuiltinKeyboard() {
        if (!this._patched)
            return;
        const km = Main.keyboard;
        if (this._hadOwnLastDevice)
            km._lastDeviceIsTouchscreen = this._origLastDevice;
        else
            delete km._lastDeviceIsTouchscreen;
        this._patched = false;
        try {
            km._syncEnabled();
        } catch (e) {}
    }
}
