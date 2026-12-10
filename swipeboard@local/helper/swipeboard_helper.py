#!/usr/bin/env python3
"""SwipeBoard helper: swipe decoding (FUTO Swipe), word suggestions and GIF search.

Talks JSON lines over stdin/stdout. Requests carry an "id"; replies echo it.

  swipe     {"points": [[x, y, t_ms], ...], "keys": {"a": [x, y], ...}, "prev": "of", "n": 3}
            -> {"words": [...]}            (x/y normalised to the letter-key area)
  complete  {"prefix": "comp", "prev": "the", "n": 3}   -> {"words": [...]}
  predict   {"prev": "thank", "n": 3}                    -> {"words": [...]}
  learn     {"prev": "thank", "word": "you"}             (no reply)
  forget    {}                                           (no reply; wipes learned words)
  gif       {"key": "...", "customer": "...", "query": "cats" | "", "page": 1,
             "per_page": 24, "filter": "medium"}
            -> {"items": [{"id", "thumb", "url", "w", "h"}], "has_next": bool}
  gif_file  {"url": "..."}                               -> {"path": "/…/x.gif"}

On startup it prints {"type": "ready", "model": true|false, "context": true|false}.
Run with --selftest to check the install.
"""

import bisect
import json
import math
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

# Use ExecuTorch without PyTorch (much smaller install).
os.environ.setdefault("EXECUTORCH_PYBINDINGS_TENSOR_OUTPUT", "executorch")

import numpy as np  # noqa: E402

DATA_DIR = os.path.join(
    os.environ.get("XDG_DATA_HOME", os.path.expanduser("~/.local/share")), "swipeboard")
CACHE_DIR = os.path.join(
    os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache")), "swipeboard")
MODEL_PATH = os.environ.get(
    "SWIPEBOARD_MODEL", os.path.join(DATA_DIR, "models", "honorable_sturgeon_fp32.pte"))
USER_MODEL_PATH = os.path.join(DATA_DIR, "user_words.json")

LETTERS = "abcdefghijklmnopqrstuvwxyz"
MAX_KEYS = 64
BLANK = 64
N_POINTS = 64
NEG = -1e30

VOCAB_SIZE = 80000     # most common English words to load
BEAM_WIDTH = 96
CHAR_PRUNE = 9.0       # ignore letters this much less likely than the best one at a step
LM_WEIGHT = 0.55       # how much word likelihood counts against the swipe shape
BIGRAM_MIX = 0.65      # share of the word-pair estimate when the previous word is known
LEARN_AFTER = 2        # unknown words join the dictionary after this many uses


def log(msg):
    print(f"[swipeboard-helper] {msg}", file=sys.stderr, flush=True)


def lse(a, b):
    if a < b:
        a, b = b, a
    if b <= NEG:
        return a
    return a + math.log1p(math.exp(b - a))


def collapse(s):
    """'hello' -> 'helo': swipes can't show doubled letters."""
    out = []
    for c in s:
        if not out or out[-1] != c:
            out.append(c)
    return "".join(out)


def display_form(w):
    if w == "i" or w.startswith("i'"):
        return "I" + w[1:]
    return w


def is_wordlike(w):
    return bool(w) and all(c in LETTERS or c == "'" for c in w) and not w.startswith("'")


# ---------------------------------------------------------------------------
# Things the user types a lot
# ---------------------------------------------------------------------------
class UserModel:
    def __init__(self, path=USER_MODEL_PATH):
        self.path = path
        self.uni = {}
        self.bi = {}
        self.dirty = 0
        try:
            with open(path) as f:
                d = json.load(f)
            self.uni = d.get("uni", {})
            self.bi = d.get("bi", {})
        except (OSError, ValueError):
            pass

    def learn(self, prev, word):
        self.uni[word] = self.uni.get(word, 0) + 1
        if prev:
            k = f"{prev} {word}"
            self.bi[k] = self.bi.get(k, 0) + 1
        self.dirty += 1
        if self.dirty >= 10:
            self.save()

    def save(self):
        if not self.dirty:
            return
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"uni": self.uni, "bi": self.bi}, f)
        os.replace(tmp, self.path)
        self.dirty = 0

    def forget(self):
        self.uni, self.bi, self.dirty = {}, {}, 0
        try:
            os.remove(self.path)
        except OSError:
            pass


# ---------------------------------------------------------------------------
# Dictionary + word statistics
# ---------------------------------------------------------------------------
class Lexicon:
    def __init__(self, user, size=VOCAB_SIZE):
        from wordfreq import get_frequency_dict

        self.user = user
        freqs = get_frequency_dict("en", wordlist="best")
        ranked = sorted(freqs.items(), key=lambda kv: kv[1], reverse=True)

        self.prob = {}       # lowercase word -> probability
        self.display = {}    # lowercase word -> how to write it ("i'm" -> "I'm")
        self.trie = {}
        for w, f in ranked:
            if len(self.prob) >= size:
                break
            if not is_wordlike(w) or w.endswith("'"):
                continue
            letters = w.replace("'", "")
            if len(letters) == 1 and letters not in ("a", "i"):
                continue
            # skip common typos like "tthe" (real words rarely start with a doubled consonant)
            if len(letters) > 2 and letters[0] == letters[1] and letters[0] not in "aeiol":
                continue
            self._add(w, f)

        # Words the user has taught us.
        for w, c in user.uni.items():
            if c >= LEARN_AFTER and w not in self.prob and is_wordlike(w):
                self._add(w, 1e-6)

        self._rebuild_sorted()
        self.bi, self.bi_total = self._load_bigrams()

    def _add(self, w, p):
        self.prob[w] = p
        self.display[w] = display_form(w)
        node = self.trie
        for c in collapse(w.replace("'", "")):
            node = node.setdefault(c, {})
        ends = node.setdefault("$", [])
        if w not in ends and len(ends) < 6:
            ends.append(w)

    def _rebuild_sorted(self):
        self.sorted_lower = sorted(self.prob)

    def _load_bigrams(self):
        """Word-pair counts from symspellpy's English bigram list, if installed."""
        try:
            import importlib.resources as res
            path = res.files("symspellpy") / "frequency_bigramdictionary_en_243_342.txt"
            lines = path.read_text(encoding="utf-8").splitlines()
        except Exception as e:  # noqa: BLE001
            log(f"no word-pair data ({e}); suggestions won't use context")
            return {}, {}
        bi, total = {}, {}
        for line in lines:
            parts = line.split()
            if len(parts) != 3:
                continue
            a, b, c = parts[0].lower(), parts[1].lower(), int(parts[2])
            if b not in self.prob:
                continue
            bi.setdefault(a, {})[b] = c
            total[a] = total.get(a, 0) + c
        return bi, total

    @property
    def has_context(self):
        return bool(self.bi)

    def learn(self, prev, word):
        word = word.lower()
        prev = prev.lower() if prev else None
        if not is_wordlike(word):
            return
        self.user.learn(prev, word)
        if word not in self.prob and self.user.uni.get(word, 0) >= LEARN_AFTER:
            self._add(word, 1e-6)
            self._rebuild_sorted()

    def score(self, word, prev=None):
        """log-likelihood of `word` (lowercase) after `prev`."""
        p = self.prob.get(word, 1e-9)
        if prev and prev in self.bi_total:
            pb = self.bi[prev].get(word, 0) / self.bi_total[prev]
            p = (1 - BIGRAM_MIX) * p + BIGRAM_MIX * pb
        s = math.log(p)
        u = self.user
        s += 0.4 * math.log1p(u.uni.get(word, 0))
        if prev:
            s += 0.8 * math.log1p(u.bi.get(f"{prev} {word}", 0))
        return s

    def complete(self, prefix, n, prev=None):
        p = prefix.lower()
        if not p:
            return []
        lo = bisect.bisect_left(self.sorted_lower, p)
        hi = bisect.bisect_left(self.sorted_lower, p + "￿")
        cands = self.sorted_lower[lo:hi]
        if len(cands) > 4000:  # very short prefixes: only consider common words
            cands = sorted(cands, key=lambda w: self.prob[w], reverse=True)[:4000]
        cands.sort(key=lambda w: self.score(w, prev), reverse=True)
        return [self.display[w] for w in cands[:n]]

    def predict(self, prev, n):
        prev = (prev or "").lower()
        cands = set(self.bi.get(prev, {}))
        for k in self.user.bi:
            a, _, b = k.partition(" ")
            if a == prev and b in self.prob:
                cands.add(b)
        if not cands:
            return []
        ranked = sorted(cands, key=lambda w: self.score(w, prev), reverse=True)
        return [self.display[w] for w in ranked[:n]]


# ---------------------------------------------------------------------------
# Swipe decoding
# ---------------------------------------------------------------------------
def preprocess(points):
    """points: [[x, y, t_ms], ...] -> float32 [1, 2, 64] per the FUTO Swipe model card."""
    a = np.asarray(points, dtype=np.float64)
    x, y, t = a[:, 0], a[:, 1], a[:, 2]
    t = t - t[0]
    # make time strictly increasing (touch events can share timestamps)
    t = np.maximum.accumulate(t) + np.arange(len(t)) * 1e-3

    dur = t[-1]
    if dur > 1.0:
        n = max(2, int(round(dur / (1000.0 / 60.0))) + 1)
        tt = np.linspace(0.0, dur, n)
        x = np.interp(tt, t, x)
        y = np.interp(tt, t, y)

    src = np.arange(len(x), dtype=np.float64)
    dst = np.linspace(0.0, len(x) - 1, N_POINTS)
    x64 = np.interp(dst, src, x)
    y64 = np.interp(dst, src, y)
    return np.stack([x64, y64]).astype(np.float32)[None]


def layout_tensors(keys):
    lk = np.zeros((1, MAX_KEYS, 2), dtype=np.float32)
    mask = np.zeros((1, MAX_KEYS), dtype=bool)
    for i, c in enumerate(LETTERS):
        if c in keys:
            lk[0, i] = keys[c]
            mask[0, i] = True
    return lk, mask


class Encoder:
    def __init__(self, path):
        from executorch.runtime import Runtime

        self.program = Runtime.get().load_program(path)
        self.method = self.program.load_method("forward")

    def __call__(self, features, layout_keys, layout_mask):
        out = self.method.execute((features, layout_keys, layout_mask))
        return np.asarray(out[0], dtype=np.float32)[0]  # [32, 65]


def geometric_emissions(features, layout_keys, layout_mask, sigma=0.06):
    """Model-free stand-in used only by --selftest when no model is installed."""
    pts = features[0].T
    keys = layout_keys[0][layout_mask[0]]
    d2 = ((pts[:, None, :] - keys[None, :, :]) ** 2).sum(-1)
    logits = -d2 / (2 * sigma ** 2)
    logits -= logits.max(1, keepdims=True)
    p = np.exp(logits)
    p /= p.sum(1, keepdims=True)
    p *= 0.5
    out = np.full((pts.shape[0], 65), 1e-9)
    out[:, : keys.shape[0]] = p
    out[:, BLANK] = 0.5
    out = out[::2]
    return np.log(np.maximum(out, 1e-9)).astype(np.float32)


def beam_search(logp, lex, n, prev=None, width=BEAM_WIDTH):
    """CTC prefix beam search restricted to dictionary words (collapsed spellings)."""
    beams = {"": [lex.trie, 0.0, NEG]}        # key -> [trie node, p_blank, p_nonblank]
    for t in range(logp.shape[0]):
        row = logp[t]
        blank = float(row[BLANK])
        letters = row[:26]
        best = float(letters.max())
        cand = [i for i in range(26) if letters[i] > best - CHAR_PRUNE]
        nxt = {}

        def add(key, node, pb, pnb):
            e = nxt.get(key)
            if e is None:
                nxt[key] = [node, pb, pnb]
            else:
                e[1] = lse(e[1], pb)
                e[2] = lse(e[2], pnb)

        for key, (node, pb, pnb) in beams.items():
            total = lse(pb, pnb)
            add(key, node, total + blank, NEG)
            if key:
                add(key, node, NEG, pnb + float(row[LETTERS.index(key[-1])]))
            for i in cand:
                child = node.get(LETTERS[i])
                if child is not None:
                    add(key + LETTERS[i], child, NEG, total + float(row[i]))

        ranked = sorted(nxt.items(), key=lambda kv: lse(kv[1][1], kv[1][2]), reverse=True)
        beams = dict(ranked[:width])

    prev = prev.lower() if prev else None
    results = {}
    for key, (node, pb, pnb) in beams.items():
        for w in node.get("$", ()):
            score = lse(pb, pnb) + LM_WEIGHT * lex.score(w, prev)
            if score > results.get(w, NEG):
                results[w] = score
    ranked = sorted(results.items(), key=lambda kv: kv[1], reverse=True)[:n]
    return [lex.display[w] for w, _ in ranked]


# ---------------------------------------------------------------------------
# GIFs (KLIPY)
# ---------------------------------------------------------------------------
class GifClient:
    API = "https://api.klipy.com/api/v1"
    UA = "SwipeBoard/1.0 (GNOME on-screen keyboard)"

    def __init__(self):
        self.thumbs = os.path.join(CACHE_DIR, "gif-thumbs")
        self.files = os.path.join(CACHE_DIR, "gifs")
        os.makedirs(self.thumbs, exist_ok=True)
        os.makedirs(self.files, exist_ok=True)
        self._prune()

    def _prune(self, max_age=3 * 86400):
        now = time.time()
        for d in (self.thumbs, self.files):
            for name in os.listdir(d):
                p = os.path.join(d, name)
                try:
                    if now - os.path.getmtime(p) > max_age:
                        os.remove(p)
                except OSError:
                    pass

    def _get(self, url, timeout=8):
        req = urllib.request.Request(url, headers={"User-Agent": self.UA})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.read()

    @staticmethod
    def _pick(files, sizes, formats):
        for s in sizes:
            for f in formats:
                u = ((files.get(s) or {}).get(f) or {})
                if u.get("url"):
                    return u
        return None

    def search(self, key, customer, query, page, per_page, content_filter):
        if not key:
            raise RuntimeError("no-key")
        kind = "search" if query else "trending"
        params = {"page": page, "per_page": per_page, "customer_id": customer,
                  "content_filter": content_filter or "medium", "format_filter": "gif,jpg"}
        if query:
            params["q"] = query
        url = f"{self.API}/{urllib.parse.quote(key)}/gifs/{kind}?{urllib.parse.urlencode(params)}"
        try:
            body = json.loads(self._get(url))
        except urllib.error.HTTPError as e:
            raise RuntimeError("bad-key" if e.code in (401, 403) else f"http-{e.code}") from e
        except (urllib.error.URLError, TimeoutError) as e:
            raise RuntimeError("offline") from e

        data = (body.get("data") or {})
        raw = [it for it in (data.get("data") or []) if it.get("type") != "ad"]
        items = []
        for it in raw:
            files = it.get("file") or {}
            send = self._pick(files, ("md", "hd", "sm"), ("gif",))
            thumb = self._pick(files, ("xs", "sm", "md"), ("jpg", "png", "gif"))
            if not send or not thumb:
                continue
            items.append({"id": str(it.get("id") or it.get("slug") or len(items)),
                          "title": it.get("title") or "", "url": send["url"],
                          "thumb_url": thumb["url"],
                          "w": thumb.get("width") or 1, "h": thumb.get("height") or 1})

        def fetch(item):
            ext = os.path.splitext(urllib.parse.urlparse(item["thumb_url"]).path)[1] or ".jpg"
            path = os.path.join(self.thumbs, f"{item['id']}{ext}")
            if not os.path.exists(path):
                try:
                    blob = self._get(item["thumb_url"], timeout=6)
                    with open(path + ".part", "wb") as f:
                        f.write(blob)
                    os.replace(path + ".part", path)
                except Exception:  # noqa: BLE001
                    return None
            item["thumb"] = path
            del item["thumb_url"]
            return item

        with ThreadPoolExecutor(8) as ex:
            items = [it for it in ex.map(fetch, items) if it]
        return {"items": items, "has_next": bool(data.get("has_next"))}

    def download(self, url):
        name = urllib.parse.urlparse(url).path.rsplit("/", 1)[-1] or "klipy.gif"
        path = os.path.join(self.files, name)
        if not os.path.exists(path):
            blob = self._get(url, timeout=15)
            with open(path + ".part", "wb") as f:
                f.write(blob)
            os.replace(path + ".part", path)
        return {"path": path}


# ---------------------------------------------------------------------------
# Main loop
# ---------------------------------------------------------------------------
_out_lock = threading.Lock()


def emit(obj):
    with _out_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


def load_encoder():
    if not os.path.exists(MODEL_PATH):
        log(f"model not found at {MODEL_PATH}; swipe disabled, suggestions still work")
        return None
    try:
        return Encoder(MODEL_PATH)
    except Exception as e:  # noqa: BLE001
        log(f"could not load model: {e}")
        return None


def serve():
    t0 = time.time()
    user = UserModel()
    lex = Lexicon(user)
    encoder = load_encoder()
    gifs = GifClient()
    pool = ThreadPoolExecutor(2)
    log(f"ready in {time.time() - t0:.1f}s ({len(lex.prob)} words, "
        f"context={'yes' if lex.has_context else 'no'}, model={'yes' if encoder else 'no'})")
    emit({"type": "ready", "model": encoder is not None, "context": lex.has_context})

    def run_async(rid, fn):
        def job():
            try:
                emit({"id": rid, **fn()})
            except Exception as e:  # noqa: BLE001
                emit({"id": rid, "error": str(e)})
        pool.submit(job)

    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError:
                continue
            rid = req.get("id")
            kind = req.get("type")
            n = int(req.get("n", 3))
            prev = req.get("prev") or None
            try:
                if kind == "complete":
                    emit({"id": rid, "words": lex.complete(req.get("prefix", ""), n, prev)})
                elif kind == "predict":
                    emit({"id": rid, "words": lex.predict(prev, n)})
                elif kind == "learn":
                    lex.learn(prev, req.get("word", ""))
                elif kind == "forget":
                    user.forget()
                elif kind == "swipe":
                    if encoder is None:
                        emit({"id": rid, "error": "model-missing", "words": []})
                        continue
                    pts = req.get("points") or []
                    if len(pts) < 2:
                        emit({"id": rid, "words": []})
                        continue
                    feats = preprocess(pts)
                    lk, mask = layout_tensors(req.get("keys") or {})
                    logp = encoder(feats, lk, mask)
                    emit({"id": rid, "words": beam_search(logp, lex, n, prev)})
                elif kind == "gif":
                    run_async(rid, lambda r=req: gifs.search(
                        r.get("key"), r.get("customer") or "swipeboard", r.get("query", ""),
                        int(r.get("page", 1)), int(r.get("per_page", 24)), r.get("filter")))
                elif kind == "gif_file":
                    run_async(rid, lambda r=req: gifs.download(r["url"]))
                elif rid is not None:
                    emit({"id": rid, "error": f"unknown request {kind!r}"})
            except Exception as e:  # noqa: BLE001
                log(f"request failed: {e!r}")
                if rid is not None:
                    emit({"id": rid, "error": str(e), "words": []})
    finally:
        user.save()


# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------
QWERTY_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"]


def qwerty_keys():
    keys = {}
    offsets = [0.0, 0.5, 1.5]
    for r, row in enumerate(QWERTY_ROWS):
        for i, c in enumerate(row):
            keys[c] = [(offsets[r] + i + 0.5) / 10.0, (r + 0.5) / 3.0]
    return keys


def fake_swipe(word, keys, ms_per_key=110):
    pts, t = [], 0.0
    seq = collapse(word)
    for a, b in zip(seq, seq[1:]):
        (x0, y0), (x1, y1) = keys[a], keys[b]
        for s in np.linspace(0, 1, 8, endpoint=False):
            pts.append([x0 + (x1 - x0) * s, y0 + (y1 - y0) * s, t])
            t += ms_per_key / 8
    pts.append([*keys[seq[-1]], t])
    return pts


def selftest():
    t0 = time.time()
    lex = Lexicon(UserModel(os.devnull))
    print(f"dictionary: {len(lex.prob)} words in {time.time() - t0:.1f}s, "
          f"word-pair context: {'yes' if lex.has_context else 'NO (install symspellpy)'}")
    print("complete('th'):", lex.complete("th", 3), " after 'of':", lex.complete("th", 3, "of"))
    print("predict after 'thank':", lex.predict("thank", 3))

    encoder = load_encoder()
    keys = qwerty_keys()
    lk, mask = layout_tensors(keys)
    print("model:", "loaded" if encoder else f"NOT FOUND ({MODEL_PATH}) — using a rough stand-in")
    for word in ["hello", "computer", "keyboard", "the", "swipe", "linux", "tablet"]:
        feats = preprocess(fake_swipe(word, keys))
        t1 = time.time()
        logp = encoder(feats, lk, mask) if encoder else geometric_emissions(feats, lk, mask)
        words = beam_search(logp, lex, 3)
        print(f"  {word:10s} -> {words}  ({(time.time() - t1) * 1000:.0f} ms)")
    return 0 if encoder else 2


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    serve()
