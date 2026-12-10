#!/usr/bin/env python3
"""SwipeBoard helper: turns swipe paths into words using the FUTO Swipe encoder.

Talks JSON lines over stdin/stdout:

  -> {"id": 1, "type": "swipe", "points": [[x, y, t_ms], ...],
      "keys": {"a": [x, y], ...}, "n": 3}
  <- {"id": 1, "words": ["computer", "compute", "competes"]}

  -> {"id": 2, "type": "complete", "prefix": "comp", "n": 3}
  <- {"id": 2, "words": ["company", "complete", "computer"]}

All x/y are normalised to the keyboard's letter area ([0, 1] on both axes).
On startup it prints {"type": "ready", "model": true|false}.

Run with --selftest to check the install.
"""

import bisect
import json
import math
import os
import sys
import time

# Use ExecuTorch without PyTorch (much smaller install).
os.environ.setdefault("EXECUTORCH_PYBINDINGS_TENSOR_OUTPUT", "executorch")

import numpy as np  # noqa: E402

DATA_DIR = os.path.join(
    os.environ.get("XDG_DATA_HOME", os.path.expanduser("~/.local/share")), "swipeboard")
MODEL_PATH = os.environ.get(
    "SWIPEBOARD_MODEL", os.path.join(DATA_DIR, "models", "honorable_sturgeon_fp32.pte"))

LETTERS = "abcdefghijklmnopqrstuvwxyz"
MAX_KEYS = 64
BLANK = 64
N_POINTS = 64
NEG = -1e30

VOCAB_SIZE = 80000     # most common English words to load
BEAM_WIDTH = 96
CHAR_PRUNE = 9.0       # ignore letters this much less likely than the best one at a step
LM_WEIGHT = 0.55       # how much word frequency counts against the swipe shape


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


# ---------------------------------------------------------------------------
# Dictionary
# ---------------------------------------------------------------------------
class Lexicon:
    def __init__(self, size=VOCAB_SIZE):
        from wordfreq import get_frequency_dict

        freqs = get_frequency_dict("en", wordlist="best")
        ranked = sorted(freqs.items(), key=lambda kv: kv[1], reverse=True)

        self.logf = {}
        self.trie = {}
        for w, f in ranked:
            if len(self.logf) >= size:
                break
            if not w or not all(c in LETTERS or c == "'" for c in w):
                continue
            if w.startswith("'") or w.endswith("'"):
                continue
            letters = w.replace("'", "")
            if len(letters) == 1 and letters not in ("a", "i"):
                continue
            # skip common typos like "tthe" (real words rarely start with a doubled consonant)
            if len(letters) > 2 and letters[0] == letters[1] and letters[0] not in "aeiol":
                continue
            word = display_form(w)
            lf = math.log(f)
            self.logf[word] = lf

            node = self.trie
            for c in collapse(letters):
                node = node.setdefault(c, {})
            ends = node.setdefault("$", [])
            if len(ends) < 4:
                ends.append((lf, word))

        self.sorted_words = sorted(self.logf, key=str.lower)
        self.sorted_lower = [w.lower() for w in self.sorted_words]

    def complete(self, prefix, n):
        p = prefix.lower()
        if not p:
            return []
        lo = bisect.bisect_left(self.sorted_lower, p)
        hi = bisect.bisect_left(self.sorted_lower, p + "￿")
        cands = self.sorted_words[lo:hi]
        cands.sort(key=lambda w: self.logf[w], reverse=True)
        return cands[:n]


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
    pts = features[0].T                       # [64, 2]
    keys = layout_keys[0][layout_mask[0]]     # [26, 2]
    d2 = ((pts[:, None, :] - keys[None, :, :]) ** 2).sum(-1)
    logits = -d2 / (2 * sigma ** 2)
    logits -= logits.max(1, keepdims=True)
    p = np.exp(logits)
    p /= p.sum(1, keepdims=True)
    p *= 0.5
    out = np.full((pts.shape[0], 65), 1e-9)
    out[:, : keys.shape[0]] = p
    out[:, BLANK] = 0.5
    out = out[::2]                            # mimic the model's 2x downsample
    return np.log(np.maximum(out, 1e-9)).astype(np.float32)


def beam_search(logp, lex, n, width=BEAM_WIDTH):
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

    results = {}
    for key, (node, pb, pnb) in beams.items():
        for lf, word in node.get("$", ()):
            score = lse(pb, pnb) + LM_WEIGHT * lf
            if score > results.get(word, NEG):
                results[word] = score
    return [w for w, _ in sorted(results.items(), key=lambda kv: kv[1], reverse=True)[:n]]


# ---------------------------------------------------------------------------
# Main loop
# ---------------------------------------------------------------------------
def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def load_encoder():
    if not os.path.exists(MODEL_PATH):
        log(f"model not found at {MODEL_PATH}; swipe disabled, completions still work")
        return None
    try:
        return Encoder(MODEL_PATH)
    except Exception as e:  # noqa: BLE001
        log(f"could not load model: {e}")
        return None


def serve():
    t0 = time.time()
    lex = Lexicon()
    encoder = load_encoder()
    log(f"ready in {time.time() - t0:.1f}s ({len(lex.logf)} words, model={'yes' if encoder else 'no'})")
    emit({"type": "ready", "model": encoder is not None})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        rid = req.get("id")
        try:
            kind = req.get("type")
            n = int(req.get("n", 3))
            if kind == "complete":
                emit({"id": rid, "words": lex.complete(req.get("prefix", ""), n)})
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
                emit({"id": rid, "words": beam_search(logp, lex, n)})
            else:
                emit({"id": rid, "error": f"unknown request {kind!r}"})
        except Exception as e:  # noqa: BLE001
            log(f"request failed: {e!r}")
            emit({"id": rid, "error": str(e), "words": []})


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
    lex = Lexicon()
    print(f"dictionary: {len(lex.logf)} words in {time.time() - t0:.1f}s")
    print("complete('comp'):", lex.complete("comp", 3))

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
