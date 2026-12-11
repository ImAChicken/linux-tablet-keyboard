// Talks to Bitwarden through rbw (https://github.com/doy/rbw), an unofficial
// Bitwarden client that keeps the unlocked vault in its own background agent.
//
// Secrets (passwords, 2FA codes) are fetched one at a time, only when you tap
// fill, and handed straight back to the caller. Nothing here logs, stores or
// copies them, and rbw's error text is never logged either (it can contain
// login names) — see friendlyError().
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseList, friendlyError} from './vaultmatch.js';

const nowMs = () => GLib.get_monotonic_time() / 1000;

function findRbw() {
    const home = GLib.get_home_dir();
    const candidates = [
        GLib.find_program_in_path('rbw'),
        GLib.build_filenamev([home, '.cargo', 'bin', 'rbw']),
        GLib.build_filenamev([home, '.local', 'bin', 'rbw']),
    ];
    return candidates.find(p => p && GLib.file_test(p, GLib.FileTest.IS_EXECUTABLE)) ?? null;
}

export class Vault {
    constructor() {
        this.state = 'unknown';     // missing | nosetup | locked | unlocked | busy | unknown
        this.items = [];            // names, usernames and websites only — no passwords
        this._checkedAt = 0;
        this._procs = new Set();
        this._cancellable = new Gio.Cancellable();
        this._path = findRbw();
        if (!this._path) {
            this.state = 'missing';
            return;
        }
        // rbw starts its agent by name; make sure it finds the one next to it
        // (GNOME Shell's PATH may not include ~/.cargo/bin).
        const dir = GLib.path_get_dirname(this._path);
        this._launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        });
        this._quiet = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        const agent = GLib.build_filenamev([dir, 'rbw-agent']);
        for (const l of [this._launcher, this._quiet]) {
            l.setenv('PATH', `${dir}:${GLib.getenv('PATH') ?? '/usr/bin:/bin'}`, true);
            if (GLib.file_test(agent, GLib.FileTest.IS_EXECUTABLE))
                l.setenv('RBW_AGENT', agent, true);
        }
    }

    get installed() {
        return !!this._path;
    }

    // Has setup-vault.sh been run (an account email is set)?
    get configured() {
        if (!this._path)
            return false;
        const base = GLib.getenv('XDG_CONFIG_HOME') || GLib.build_filenamev([GLib.get_home_dir(), '.config']);
        const profile = GLib.getenv('RBW_PROFILE');
        const file = GLib.build_filenamev([base, profile ? `rbw-${profile}` : 'rbw', 'config.json']);
        try {
            const [, bytes] = Gio.File.new_for_path(file).load_contents(null);
            return !!JSON.parse(new TextDecoder().decode(bytes)).email;
        } catch (e) {
            return false;
        }
    }

    // Runs rbw; resolves to {ok, out, err}. Never logs what came back.
    _run(args) {
        return new Promise(resolve => {
            if (!this._launcher) {
                resolve({ok: false, out: '', err: ''});
                return;
            }
            let proc;
            try {
                proc = this._launcher.spawnv([this._path, ...args]);
            } catch (e) {
                resolve({ok: false, out: '', err: 'could not start'});
                return;
            }
            this._procs.add(proc);
            proc.communicate_utf8_async(null, this._cancellable, (p, res) => {
                this._procs.delete(p);
                try {
                    const [, out, err] = p.communicate_utf8_finish(res);
                    resolve({ok: p.get_successful(), out: out ?? '', err: err ?? ''});
                } catch (e) {
                    resolve({ok: false, out: '', err: 'cancelled'});
                }
            });
        });
    }

    _setLocked() {
        this.state = this.configured ? 'locked' : 'nosetup';
        this.items = [];
    }

    // Checks whether the vault is unlocked (cheap: asks the agent, never prompts).
    // Loads the login list the first time it finds it unlocked.
    async refresh(maxAgeMs = 5000) {
        if (!this._path || this.state === 'busy')
            return this.state;
        if (nowMs() - this._checkedAt < maxAgeMs && this.state !== 'unknown')
            return this.state;
        this._checkedAt = nowMs();
        if (!this.configured) {
            this._setLocked();
            return this.state;
        }
        const r = await this._run(['unlocked']);
        if (!r.ok) {
            this._setLocked();
        } else if (this.state !== 'unlocked' || !this.items.length) {
            await this._loadList();
        }
        return this.state;
    }

    async _loadList() {
        const r = await this._run(['list', '--raw']);
        const items = r.ok ? parseList(r.out) : null;
        if (items) {
            this.items = items;
            this.state = 'unlocked';
            return null;
        }
        this._setLocked();
        return r.ok ? 'This rbw is too old — run ./setup-vault.sh' : friendlyError(r.err);
    }

    // Unlocks with rbw's password prompt (a GNOME dialog). Resolves to an
    // error message, or null on success.
    async unlock() {
        if (!this._path)
            return 'Bitwarden isn\'t set up — run ./setup-vault.sh';
        if (!this.configured) {
            this._setLocked();
            return 'Bitwarden isn\'t set up — run ./setup-vault.sh';
        }
        this.state = 'busy';
        const r = await this._run(['unlock']);
        this.state = 'unknown';
        this._checkedAt = nowMs();
        if (!r.ok) {
            this._setLocked();
            return friendlyError(r.err);
        }
        return this._loadList();
    }

    async sync() {
        this.state = 'busy';
        const r = await this._run(['sync']);
        this.state = 'unknown';
        this._checkedAt = nowMs();
        if (!r.ok) {
            await this.refresh(0);
            return friendlyError(r.err);
        }
        return this._loadList();
    }

    // field: 'username' | 'password'. Resolves to {value} or {error}.
    async get(id, field) {
        const r = await this._run(['get', id, '--field', field]);
        if (!r.ok)
            return {error: friendlyError(r.err)};
        // rbw prints the value and a newline; keep everything else exactly
        return {value: r.out.replace(/\r?\n$/, '')};
    }

    async code(id) {
        const r = await this._run(['code', id]);
        if (!r.ok)
            return {error: friendlyError(r.err)};
        return {value: r.out.trim()};
    }

    // Forget the keys in rbw's agent. Fire-and-forget: also used on shutdown.
    lock() {
        this.items = [];
        if (!this._path)
            return;
        this.state = this.configured ? 'locked' : 'nosetup';
        this._checkedAt = nowMs();
        try {
            this._quiet.spawnv([this._path, 'lock']).wait_async(null, null);
        } catch (e) {
            console.warn('[SwipeBoard] could not lock Bitwarden');
        }
    }

    destroy() {
        this._cancellable.cancel();
        for (const p of this._procs) {
            try {
                p.force_exit();
            } catch (e) {}
        }
        this._procs.clear();
        this.lock();
    }
}
