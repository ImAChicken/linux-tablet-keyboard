// Matching Bitwarden logins to the window you're typing in, and searching them.
// Plain functions with no GNOME imports, so they can be tested on their own.

// Browser names that browsers add to the end of a window title.
const BROWSER_SUFFIX = /\s+[—–-]\s+(?:Mozilla Firefox|Firefox|Google Chrome|Chromium|Brave|Microsoft Edge|Vivaldi|Opera|Epiphany|Web)(?:\s+Private Browsing)?$/i;

// Two-letter country domains that are usually used under a second level,
// e.g. bbc.co.uk -> "bbc", not "co".
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or', 'go']);

export function cleanTitle(title) {
    return (title ?? '').replace(BROWSER_SUFFIX, '').trim();
}

// "https://accounts.google.com/login" -> "google"; "androidapp://com.discord" -> "discord"
export function siteLabel(uri) {
    if (!uri)
        return null;
    const s = String(uri).trim().toLowerCase();
    const app = s.match(/^androidapp:\/\/([^/?#]+)/);
    if (app) {
        const parts = app[1].split('.').filter(Boolean);
        return parts.length ? parts[parts.length - 1] : null;
    }
    const m = s.match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/@?#]*@)?([^/:?#]+)/);
    if (!m)
        return null;
    const host = m[1];
    if (/^[\d.]+$/.test(host) || host.includes(':'))
        return host;
    const parts = host.split('.').filter(Boolean);
    if (parts.length === 1)
        return parts[0];
    const tld = parts[parts.length - 1];
    const second = parts[parts.length - 2];
    if (parts.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(second))
        return parts[parts.length - 3];
    return second;
}

const norm = s => (s ?? '').toLowerCase();
// whole-word-ish: the needle must not sit inside a longer word
function containsWord(hay, needle) {
    if (!needle || needle.length < 3)
        return false;
    let i = hay.indexOf(needle);
    while (i >= 0) {
        const before = hay[i - 1], after = hay[i + needle.length];
        const isWord = ch => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
        if (!isWord(before) && !isWord(after))
            return true;
        i = hay.indexOf(needle, i + 1);
    }
    return false;
}

// How well a login fits the window: 0 = not at all. The website on the login
// counts most, then its name.
// A browser's own name says nothing about the site it's showing.
const BROWSER_CLASS = /firefox|librewolf|zen|chrom|brave|edge|vivaldi|opera|epiphany|webkit/i;

export function matchScore(item, title, wmClass) {
    const app = BROWSER_CLASS.test(wmClass ?? '') ? '' : norm(wmClass);
    const hay = `${norm(cleanTitle(title))} ${app}`;
    if (!hay.trim())
        return 0;
    let score = 0;
    for (const uri of item.uris ?? []) {
        const label = siteLabel(uri);
        if (label && containsWord(hay, label))
            score = Math.max(score, 3);
    }
    const name = norm(item.name).trim();
    if (name && containsWord(hay, name))
        score = Math.max(score, 2);
    return score;
}

export function windowMatches(items, title, wmClass) {
    return items
        .map(item => ({item, score: matchScore(item, title, wmClass)}))
        .filter(x => x.score > 0)
        .sort((a, b) => b.score - a.score || norm(a.item.name).localeCompare(norm(b.item.name)))
        .map(x => x.item);
}

// Every word of the query must appear in the name, username, folder or a website.
export function searchItems(items, query) {
    const words = norm(query).split(/\s+/).filter(Boolean);
    if (!words.length)
        return items;
    return items.filter(item => {
        const hay = norm([item.name, item.user, item.folder, ...(item.uris ?? [])].join(' '));
        return words.every(w => hay.includes(w));
    });
}

// `rbw list --raw` output -> login entries, sorted by name.
export function parseList(json) {
    let raw;
    try {
        raw = JSON.parse(json);
    } catch (e) {
        return null;
    }
    if (!Array.isArray(raw))
        return null;
    return raw
        .filter(e => e && typeof e.id === 'string' && (!e.type || e.type === 'Login'))
        .map(e => ({
            id: e.id,
            name: e.name ?? '',
            user: e.user ?? '',
            folder: e.folder ?? '',
            uris: Array.isArray(e.uris) ? e.uris.filter(u => typeof u === 'string') : [],
        }))
        .sort((a, b) => norm(a.name).localeCompare(norm(b.name)));
}

// rbw's error text can name your logins, so it's never shown or logged as-is:
// only turned into one of these fixed messages.
export function friendlyError(stderr) {
    const s = norm(stderr);
    if (/not logged in|login|register|unauthorized|invalid_grant/.test(s))
        return 'Bitwarden isn\'t logged in — run ./setup-vault.sh';
    if (/cancel/.test(s))
        return 'Unlock cancelled';
    if (/password|decrypt/.test(s))
        return 'Wrong master password';
    if (/totp|code/.test(s))
        return 'No 2FA code saved for this login';
    if (/network|connect|dns|timed out|timeout|resolve/.test(s))
        return 'Couldn\'t reach Bitwarden — check the internet';
    if (/pinentry/.test(s))
        return 'Password prompt failed — run ./doctor.sh';
    return 'Bitwarden error — run ./doctor.sh';
}
