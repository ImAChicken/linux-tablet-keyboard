// SwipeBoard — a Gboard-style on-screen keyboard for GNOME Shell 46 (Wayland).
//
// Tap typing, Gboard-like layout, long-press accents, shift / caps lock,
// symbol pages, backspace repeat, space-bar cursor slide, double-space
// period, auto-capitalisation, auto-show on touch, plus (week 2) swipe
// typing through a helper process running FUTO Swipe, a suggestion bar
// and word completions.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// ---------------------------------------------------------------------------
// Settings (edit these, then log out and back in)
// ---------------------------------------------------------------------------
const CONFIG = {
    heightFraction: 0.34,          // keyboard height as a share of screen height (landscape)
    portraitHeightFraction: 0.28,  // same, portrait
    autoShow: true,                // pop up when you tap a text field with your finger
    requireTabletMode: false,      // only auto-show when GNOME thinks you're in tablet mode
    resizeWindows: true,           // push windows up instead of covering them (like Gboard)
    autoCapitalize: true,
    longPressMs: 380,
    repeatDelayMs: 400,
    repeatIntervalMs: 55,
    doubleSpaceMs: 450,
    shiftDoubleTapMs: 350,
    swipeMinTravel: 1.0,           // in key widths; less than this counts as a tap
    padding: 5,                    // px around the key grid
    gap: 6,                        // px between keys
    suggestionRowWeight: 0.7,      // height of the suggestion bar relative to a key row
    showSwipeTrail: true,
    wordCompletions: true,         // suggest words while you tap
};

const HELPER_PYTHON = GLib.build_filenamev(
    [GLib.get_user_data_dir(), 'swipeboard', 'venv', 'bin', 'python3']);

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------
const SPECIAL = {
    SHIFT:    {type: 'shift', w: 1.5, label: '⇧', cls: 'sb-mod'},
    BKSP:     {type: 'bksp',  w: 1.5, label: '⌫', cls: 'sb-mod'},
    SYM:      {type: 'layer', to: 'sym1',    w: 1.5, label: '?123', cls: 'sb-mod', small: true},
    SYM_BACK: {type: 'layer', to: 'sym1',    w: 1.5, label: '?123', cls: 'sb-mod', small: true},
    MORE:     {type: 'layer', to: 'sym2',    w: 1.5, label: '=\\<', cls: 'sb-mod', small: true},
    ABC:      {type: 'layer', to: 'letters', w: 1.5, label: 'ABC',  cls: 'sb-mod', small: true},
    HIDE:     {type: 'hide',  w: 1,   icon: 'go-down-symbolic', cls: 'sb-mod'},
    SPACE:    {type: 'space', w: 4,   label: '', cls: ''},
    ENTER:    {type: 'enter', w: 1.5, label: '⏎', cls: 'sb-enter'},
};

const BOTTOM_LETTERS = ['SYM', 'HIDE', ',', 'SPACE', '.', 'ENTER'];
const BOTTOM_SYMBOLS = ['ABC', 'HIDE', ',', 'SPACE', '.', 'ENTER'];

const LAYERS = {
    letters: [
        {keys: [...'1234567890'], weight: 0.8, cls: 'sb-num'},
        {keys: [...'qwertyuiop']},
        {keys: [...'asdfghjkl'], indent: 0.5},
        {keys: ['SHIFT', ...'zxcvbnm', 'BKSP']},
        {keys: BOTTOM_LETTERS},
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

// ---------------------------------------------------------------------------
// Swipe engine: a Python helper process speaking JSON lines
// ---------------------------------------------------------------------------
class SwipeEngine {
    constructor(scriptPath) {
        this._script = scriptPath;
        this._proc = null;
        this._nextId = 1;
        this._pending = new Map();
        this._lastSpawn = 0;
        this.ready = false;
        this.hasModel = false;
        this.status = 'starting';
        this._encoder = new TextEncoder();
        this._start();
    }

    statusText() {
        switch (this.status) {
        case 'not-installed':
            return 'Swipe not set up — run ./doctor.sh';
        case 'starting':
            return 'Swipe engine starting…';
        case 'crashed':
            return 'Swipe engine stopped — run ./doctor.sh';
        default:
            return this.hasModel ? '' : 'Swipe model missing — run setup-swipe.sh';
        }
    }

    _start() {
        this._lastSpawn = nowMs();
        if (!GLib.file_test(HELPER_PYTHON, GLib.FileTest.IS_EXECUTABLE)) {
            this.status = 'not-installed';
            console.log(`[SwipeBoard] ${HELPER_PYTHON} not found; swipe disabled`);
            return;
        }
        try {
            this._proc = Gio.Subprocess.new(
                [HELPER_PYTHON, '-I', this._script],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (e) {
            this.status = 'crashed';
            console.error(`[SwipeBoard] could not start helper: ${e.message}`);
            return;
        }
        this.status = 'starting';
        this._stdin = this._proc.get_stdin_pipe();
        this._stdout = new Gio.DataInputStream({
            base_stream: this._proc.get_stdout_pipe(),
            close_base_stream: true,
        });
        this._cancellable = new Gio.Cancellable();
        this._readLoop();

        const proc = this._proc;
        proc.wait_async(null, () => {
            if (this._proc !== proc)
                return;
            console.warn('[SwipeBoard] helper exited');
            this._proc = null;
            this.ready = false;
            this.status = 'crashed';
            this._pending.clear();
        });
    }

    _readLoop() {
        const stream = this._stdout;
        const cancellable = this._cancellable;
        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
            let line;
            try {
                [line] = s.read_line_finish_utf8(res);
            } catch (e) {
                if (!cancellable.is_cancelled())
                    console.warn(`[SwipeBoard] helper read failed: ${e.message}`);
                return;
            }
            if (line === null)
                return; // EOF
            this._handle(line);
            if (this._stdout === stream)
                this._readLoop();
        });
    }

    _handle(line) {
        let msg;
        try {
            msg = JSON.parse(line);
        } catch (e) {
            return;
        }
        if (msg.type === 'ready') {
            this.ready = true;
            this.hasModel = !!msg.model;
            this.status = 'ready';
            return;
        }
        const cb = this._pending.get(msg.id);
        if (cb) {
            this._pending.delete(msg.id);
            cb(msg);
        }
    }

    request(msg, callback) {
        if (!this._proc && nowMs() - this._lastSpawn > 10000)
            this._start();
        if (!this._proc || !this.ready)
            return false;
        const id = this._nextId++;
        msg.id = id;
        this._pending.set(id, callback);
        if (this._pending.size > 50)
            this._pending.delete(this._pending.keys().next().value);
        try {
            this._stdin.write_all(this._encoder.encode(`${JSON.stringify(msg)}\n`), null);
        } catch (e) {
            this._pending.delete(id);
            console.warn(`[SwipeBoard] helper write failed: ${e.message}`);
            return false;
        }
        return true;
    }

    destroy() {
        this._cancellable?.cancel();
        const proc = this._proc;
        this._proc = null;
        this._stdout = null;
        try {
            proc?.force_exit();
        } catch (e) {}
        this._pending.clear();
    }
}

// ---------------------------------------------------------------------------
// The keyboard
// ---------------------------------------------------------------------------
class SwipeBoard {
    constructor(engine) {
        this._engine = engine;
        this._sugg = {kind: null, slotWords: ['', '', '']};
        this._suggKeys = [];
        this._lastSwipe = null;
        this._swipeSeq = 0;
        this._flashTimer = 0;
        this._trail = null;
        this._trailPoints = null;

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

        const seat = Clutter.get_default_backend().get_default_seat();
        this._vdev = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

        this._layer = 'letters';
        this._shift = 'off';           // off | once | lock
        this._lastShiftTap = 0;
        this._lastSpace = 0;
        this._history = '';            // last few characters we typed (for auto-cap etc.)
        this._autoCap = CONFIG.autoCapitalize;

        this._keys = [];
        this._rows = [];
        this._pointers = new Map();
        this._shown = false;
        this._inChrome = false;
    }

    get visible() {
        return this._shown;
    }

    // ----- show / hide -----------------------------------------------------

    show() {
        this._refreshContext();
        if (!this._shown) {
            this._shown = true;
            const lm = Main.layoutManager;
            const add = (lm.addTopChrome ?? lm.addChrome).bind(lm);
            add(this.actor, {affectsStruts: CONFIG.resizeWindows, affectsInputRegion: true});
            this._inChrome = true;
        }
        this.relayout();
        this.actor.show();
    }

    hide() {
        if (!this._shown)
            return;
        this._shown = false;
        this._cancelAll();
        this._clearSuggestions();
        this._lastSwipe = null;
        this.actor.hide();
        if (this._inChrome) {
            Main.layoutManager.removeChrome(this.actor);
            this._inChrome = false;
        }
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
        this._vdev = null;
        this.actor.destroy();
        this.actor = null;
    }

    // Look at the focused text field: what kind of input it wants and
    // whether we're at the start of a sentence.
    _refreshContext() {
        const im = Main.inputMethod;
        const P = Clutter.InputContentPurpose ?? {};
        let purpose;
        try {
            purpose = im?._purpose;
        } catch (e) {}

        const noCapPurposes = [P.DIGITS, P.NUMBER, P.PHONE, P.URL, P.EMAIL,
            P.PASSWORD, P.PIN, P.TERMINAL].filter(v => v !== undefined);
        const numericPurposes = [P.DIGITS, P.NUMBER, P.PHONE].filter(v => v !== undefined);

        this._autoCap = CONFIG.autoCapitalize && !noCapPurposes.includes(purpose);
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
    }

    // ----- layout ----------------------------------------------------------

    relayout() {
        const lm = Main.layoutManager;
        const mon = lm.keyboardMonitor ?? lm.primaryMonitor;
        if (!mon || !this.actor)
            return;
        const landscape = mon.width >= mon.height;
        const h = Math.round(mon.height *
            (landscape ? CONFIG.heightFraction : CONFIG.portraitHeightFraction));
        this.actor.set_position(mon.x, mon.y + mon.height - h);
        this.actor.set_size(mon.width, h);
        this._width = mon.width;
        this._height = h;
        this._buildKeys();
    }

    _buildKeys() {
        this._cancelAll();
        for (const k of this._keys)
            k.actor.destroy();
        this._trail?.destroy();
        this._trail = null;
        this._keys = [];
        this._rows = [];
        this._suggKeys = [];

        const rows = LAYERS[this._layer];
        const pad = CONFIG.padding;
        const gap = CONFIG.gap;
        const unit = (this._width - 2 * pad) / 10;
        const sw = CONFIG.suggestionRowWeight;
        const totalWeight = sw + rows.reduce((s, r) => s + (r.weight ?? 1), 0);
        const rowUnit = (this._height - 2 * pad) / totalWeight;
        this._unit = unit;

        // Suggestion bar: three slots, best guess in the middle.
        let y = pad;
        const sh = rowUnit * sw;
        const suggRow = {y, h: sh, keys: []};
        const slotW = (this._width - 2 * pad) / 3;
        for (let i = 0; i < 3; i++) {
            const key = {type: 'suggest', slot: i, x: pad + i * slotW, y, w: slotW, h: sh};
            key.label = new St.Label({
                text: '',
                style: `font-size: ${Math.round(sh * 0.42)}px;`,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            key.actor = new St.Bin({
                style_class: i === 1 ? 'sb-sugg sb-sugg-best' : 'sb-sugg',
                child: key.label,
            });
            key.actor.set_position(Math.round(key.x), Math.round(y));
            key.actor.set_size(Math.round(slotW), Math.round(sh));
            this.actor.add_child(key.actor);
            this._keys.push(key);
            this._suggKeys.push(key);
            suggRow.keys.push(key);
        }
        this._rows.push(suggRow);
        y += sh;

        for (const row of rows) {
            const rh = rowUnit * (row.weight ?? 1);
            const rowInfo = {y, h: rh, keys: []};
            let x = pad + (row.indent ?? 0) * unit;

            for (const token of row.keys) {
                const spec = SPECIAL[token] ?? {type: 'char', ch: token, w: 1, cls: row.cls ?? ''};
                const w = spec.w * unit;
                const key = {...spec, x, y, w, h: rh};
                key.actor = this._makeKeyActor(key, rh);
                key.actor.set_position(Math.round(x + gap / 2), Math.round(y + gap / 2));
                key.actor.set_size(Math.round(w - gap), Math.round(rh - gap));
                this.actor.add_child(key.actor);
                this._keys.push(key);
                rowInfo.keys.push(key);
                x += w;
            }
            this._rows.push(rowInfo);
            y += rh;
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

        if (CONFIG.showSwipeTrail) {
            this._trail = new St.DrawingArea({reactive: false});
            this._trail.set_position(0, 0);
            this._trail.set_size(this._width, this._height);
            this._trail.connect('repaint', area => this._paintTrail(area));
            this.actor.add_child(this._trail);
        }

        this._updateShiftVisuals();
        this._renderSuggestions();
    }

    _paintTrail(area) {
        const cr = area.get_context();
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);
        const pts = this._trailPoints;
        if (pts && pts.length > 1) {
            const tail = pts.slice(-80);
            cr.setSourceRGBA(0.54, 0.71, 0.97, 0.75);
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

    _makeKeyActor(key, rowHeight) {
        const bin = new St.Bin({style_class: `sb-key ${key.cls ?? ''}`.trim()});
        if (key.icon) {
            bin.set_child(new St.Icon({
                icon_name: key.icon,
                style_class: 'sb-key-icon',
                icon_size: Math.round(rowHeight * 0.32),
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        } else {
            const size = key.small ? 0.26 : key.cls === 'sb-num' ? 0.36 : 0.4;
            key.label = new St.Label({
                text: key.type === 'char' ? key.ch : key.label,
                style: `font-size: ${Math.round(rowHeight * size)}px;`,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            bin.set_child(key.label);
        }
        return bin;
    }

    _hit(x, y) {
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

    _getPointer(id) {
        if (this._pointers.has(id))
            return [id, this._pointers.get(id)];
        // Fallback if sequence objects can't be matched: use the only active one.
        if (this._pointers.size === 1 && id !== 'mouse') {
            const [onlyId, p] = this._pointers.entries().next().value;
            if (onlyId !== 'mouse')
                return [onlyId, p];
        }
        return [id, null];
    }

    _press(id, x, y, t) {
        const key = this._hit(x, y);
        if (!key)
            return;
        const p = {key, startX: x, startY: y, x, y, path: [{x, y, t}], mode: 'tap', timer: 0};
        this._pointers.set(id, p);
        key.actor.add_style_class_name('sb-pressed');

        if (key.type === 'bksp') {
            this._backspace(true);
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIG.repeatDelayMs, () => {
                p.mode = 'repeat';
                p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIG.repeatIntervalMs, () => {
                    this._backspace();
                    return GLib.SOURCE_CONTINUE;
                });
                return GLib.SOURCE_REMOVE;
            });
        } else if (key.type === 'char' && LONG_PRESS[key.ch]) {
            p.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIG.longPressMs, () => {
                p.timer = 0;
                if (p.mode === 'tap')
                    this._openPopup(p);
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
            if (p.mode === 'tap' && Math.abs(x - p.startX) > step) {
                p.mode = 'cursor';
                p.cursorBase = p.startX;
                // we no longer know what's before the cursor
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

        // Dragging across letters = a swipe.
        if (p.mode === 'tap' && p.key.type === 'char' && this._layer === 'letters' &&
            isLetter(p.key.ch)) {
            const travel = Math.hypot(x - p.startX, y - p.startY);
            if (travel > this._unit * CONFIG.swipeMinTravel) {
                this._clearTimer(p);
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
        p.key.actor.remove_style_class_name('sb-pressed');
        p.path.push({x, y, t});

        switch (p.mode) {
        case 'popup':
            this._commitPopup(p);
            break;
        case 'swipe':
            this._setTrail(null);
            this._onSwipe(p.path);
            break;
        case 'cursor':
        case 'repeat':
            break;
        default:
            this._activate(p.key);
        }
    }

    _cancel(id) {
        const [realId, p] = this._getPointer(id);
        if (!p)
            return;
        this._pointers.delete(realId);
        this._clearTimer(p);
        this._closePopup(p);
        p.key.actor.remove_style_class_name('sb-pressed');
        if (p.mode === 'swipe')
            this._setTrail(null);
    }

    _cancelAll() {
        for (const p of this._pointers.values()) {
            this._clearTimer(p);
            this._closePopup(p);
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

    // ----- key actions -----------------------------------------------------

    _activate(key) {
        if (key.type === 'suggest') {
            this._applySuggestion(key.slot);
            return;
        }
        if (key.type !== 'space')
            this._lastSpace = 0;
        if (key.type !== 'shift' && key.type !== 'layer')
            this._lastSwipe = null;

        switch (key.type) {
        case 'char': {
            let ch = key.ch;
            if (this._shift !== 'off' && isLetter(ch))
                ch = ch.toUpperCase();
            this._commit(ch);
            if (this._shift === 'once')
                this._setShift('off');
            this._requestCompletions();
            break;
        }
        case 'space':
            this._typeSpace();
            this._clearSuggestions();
            break;
        case 'enter':
            this._sendKeyval(Clutter.KEY_Return);
            this._history = '\n';
            this._clearSuggestions();
            if (this._autoCap && this._shift === 'off')
                this._setShift('once');
            break;
        case 'shift': {
            const now = nowMs();
            if (now - this._lastShiftTap < CONFIG.shiftDoubleTapMs)
                this._setShift('lock');
            else
                this._setShift(this._shift === 'off' ? 'once' : 'off');
            this._lastShiftTap = now;
            break;
        }
        case 'layer':
            this._layer = key.to;
            this._buildKeys();
            break;
        case 'hide':
            this.hide();
            break;
        case 'bksp':
            // already handled on press
            break;
        }
    }

    _typeSpace() {
        const now = nowMs();
        if (this._lastSpace && now - this._lastSpace < CONFIG.doubleSpaceMs &&
            /[\p{L}\p{N}] $/u.test(this._history)) {
            // double space -> ". "
            this._deleteBefore(1);
            this._commit('. ');
            this._lastSpace = 0;
        } else {
            this._commit(' ');
            this._lastSpace = now;
        }
        if (this._autoCap && this._shift === 'off' && /[.!?] $/.test(this._history))
            this._setShift('once');
    }

    _backspace(first = false) {
        // Right after a swipe, backspace removes the whole swiped word (like Gboard).
        const sw = this._lastSwipe;
        this._lastSwipe = null;
        if (first && sw && this._history.endsWith(sw.word) && this._contextMatches(sw.word)) {
            this._deleteBefore([...sw.word].length);
            this._clearSuggestions();
            return;
        }
        this._sendKeyval(Clutter.KEY_BackSpace);
        this._history = this._history.slice(0, -1);
        this._requestCompletions();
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
        if (this._hasImFocus()) {
            Main.inputMethod.commit(text);
        } else {
            for (const ch of text)
                this._sendKeyval(Clutter.unicode_to_keysym(ch.codePointAt(0)));
        }
        this._history = (this._history + text).slice(-64);
    }

    _deleteBefore(n) {
        if (this._hasImFocus()) {
            Main.inputMethod.delete_surrounding(-n, n);
        } else {
            for (let i = 0; i < n; i++)
                this._sendKeyval(Clutter.KEY_BackSpace);
        }
        this._history = this._history.slice(0, -n);
    }

    _sendKeyval(keyval) {
        if (!this._vdev)
            return;
        const t = GLib.get_monotonic_time();
        this._vdev.notify_keyval(t, keyval, Clutter.KeyState.PRESSED);
        this._vdev.notify_keyval(t, keyval, Clutter.KeyState.RELEASED);
    }

    // ----- long-press popup ------------------------------------------------

    _openPopup(p) {
        const key = p.key;
        let chars = LONG_PRESS[key.ch];
        if (this._shift !== 'off')
            chars = chars.map(c => (isLetter(c) ? c.toUpperCase() : c));

        p.mode = 'popup';
        key.actor.remove_style_class_name('sb-pressed');

        const cellW = Math.round(this._unit * 0.85);
        const cellH = Math.round(key.h * 0.9);
        const inner = 4;
        const box = new St.BoxLayout({style_class: 'sb-popup'});
        const cells = chars.map(c => {
            const cell = new St.Bin({
                style_class: 'sb-popup-key',
                width: cellW,
                height: cellH,
                child: new St.Label({
                    text: c,
                    style: `font-size: ${Math.round(cellH * 0.42)}px;`,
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
        try {
            const im = Main.inputMethod;
            const text = im?._surroundingText;
            const cursor = im?._surroundingTextCursor;
            if (typeof text === 'string')
                return text.slice(0, typeof cursor === 'number' ? cursor : text.length);
        } catch (e) {}
        return null;
    }

    _charBefore() {
        if (this._history.length)
            return this._history.slice(-1);
        const before = this._textBefore();
        return before ? before.slice(-1) : null;
    }

    // Safety check before deleting text: if the app tells us what's before
    // the cursor, make sure it really ends with what we're about to replace.
    _contextMatches(str) {
        const before = this._textBefore();
        return before === null || before.endsWith(str);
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
        this._engine.request({type: 'swipe', points, keys, n: 3}, msg => {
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
            const before = this._charBefore();
            const sep = before && !/[\s([{"'“‘/-]/.test(before) ? ' ' : '';
            this._commit(sep + words[0]);
            this._lastSwipe = {word: words[0]};
            this._setSuggestions('swipe', words);
        });
    }

    // ----- suggestions -----------------------------------------------------

    _requestCompletions() {
        if (!CONFIG.wordCompletions || !this._engine?.ready || this._layer !== 'letters') {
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
        this._engine.request({type: 'complete', prefix, n: 3}, msg => {
            if (!this._shown || this._pendingPrefix !== prefix || this._lastSwipe)
                return;
            const words = (msg.words ?? []).map(w => matchCase(w, prefix));
            if (words.length)
                this._setSuggestions('complete', words, prefix);
            else
                this._clearSuggestions();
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
        this._suggKeys.forEach((k, i) => {
            k.label.text = this._sugg.slotWords[i] ?? '';
        });
    }

    _applySuggestion(slot) {
        const s = this._sugg;
        const word = s.slotWords[slot];
        if (!word || s.kind === 'message' || !s.kind)
            return;

        if (s.kind === 'swipe') {
            const current = this._lastSwipe?.word;
            if (!current || word === current)
                return;
            if (!this._history.endsWith(current) || !this._contextMatches(current)) {
                this._clearSuggestions();
                return;
            }
            this._deleteBefore([...current].length);
            this._commit(word);
            this._lastSwipe = {word};
            // keep the list, but show the chosen word in the middle
            const others = s.slotWords.filter(w => w && w !== word);
            this._setSuggestions('swipe', [word, ...others]);
        } else if (s.kind === 'complete') {
            if (!this._history.endsWith(s.prefix) || !this._contextMatches(s.prefix)) {
                this._clearSuggestions();
                return;
            }
            this._deleteBefore([...s.prefix].length);
            this._commit(`${word} `);
            this._lastSwipe = null;
            this._clearSuggestions();
        }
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

        this._engine = new SwipeEngine(
            GLib.build_filenamev([this.path, 'helper', 'swipeboard_helper.py']));
        this._board = new SwipeBoard(this._engine);
        this._indicator = new Indicator(this._board);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._suppressBuiltinKeyboard();

        this._connect(global.backend, 'last-device-changed', (_b, device) => {
            const type = device.get_device_type();
            if (type === Clutter.InputDeviceType.KEYBOARD_DEVICE)
                return;
            this._lastDeviceTouch = type === Clutter.InputDeviceType.TOUCHSCREEN_DEVICE;
        });

        this._connect(Main.inputMethod, 'input-panel-state', (_im, state) => {
            switch (state) {
            case Clutter.InputPanelState.OFF:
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

        this._indicator?.destroy();
        this._indicator = null;
        this._board?.destroy();
        this._board = null;
        this._engine?.destroy();
        this._engine = null;
    }

    _shouldAutoShow() {
        if (!CONFIG.autoShow || !this._lastDeviceTouch)
            return false;
        if (CONFIG.requireTabletMode) {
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
