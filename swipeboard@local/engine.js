// Talks to the Python helper (swipe decoding, suggestions, GIF search) over JSON lines.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const HELPER_PYTHON = GLib.build_filenamev(
    [GLib.get_user_data_dir(), 'swipeboard', 'venv', 'bin', 'python3']);

const nowMs = () => GLib.get_monotonic_time() / 1000;

export class SwipeEngine {
    constructor(scriptPath) {
        this._script = scriptPath;
        this._proc = null;
        this._nextId = 1;
        this._pending = new Map();
        this._lastSpawn = 0;
        this.ready = false;
        this.hasModel = false;
        this.hasContext = false;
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
            return this.hasModel ? '' : 'Swipe model missing — run ./setup-swipe.sh';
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
            this.hasContext = !!msg.context;
            this.status = 'ready';
            return;
        }
        const cb = this._pending.get(msg.id);
        if (cb) {
            this._pending.delete(msg.id);
            try {
                cb(msg);
            } catch (e) {
                console.error(`[SwipeBoard] reply handler failed: ${e.message}\n${e.stack}`);
            }
        }
    }

    _ensureRunning() {
        if (!this._proc && nowMs() - this._lastSpawn > 10000)
            this._start();
        return !!this._proc && this.ready;
    }

    _write(msg) {
        try {
            this._stdin.write_all(this._encoder.encode(`${JSON.stringify(msg)}\n`), null);
            return true;
        } catch (e) {
            console.warn(`[SwipeBoard] helper write failed: ${e.message}`);
            return false;
        }
    }

    // Fire-and-forget message (learn, forget).
    send(msg) {
        if (this._ensureRunning())
            this._write(msg);
    }

    request(msg, callback) {
        if (!this._ensureRunning())
            return false;
        const id = this._nextId++;
        msg.id = id;
        this._pending.set(id, callback);
        if (this._pending.size > 50)
            this._pending.delete(this._pending.keys().next().value);
        if (!this._write(msg)) {
            this._pending.delete(id);
            return false;
        }
        return true;
    }

    destroy() {
        this._cancellable?.cancel();
        const proc = this._proc;
        this._proc = null;
        this._stdout = null;
        this._pending.clear();
        if (!proc)
            return;
        // Closing stdin lets the helper save learned words and exit by itself.
        try {
            this._stdin.close(null);
        } catch (e) {}
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            try {
                if (proc.get_identifier())
                    proc.force_exit();
            } catch (e) {}
            return GLib.SOURCE_REMOVE;
        });
    }
}
