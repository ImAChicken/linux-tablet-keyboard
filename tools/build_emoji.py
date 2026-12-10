"""Builds swipeboard@local/data/emoji.json from the unicode-emoji-json npm package.
Usage: python3 tools/build_emoji.py path/to/data-by-group.json"""
import json, sys

MAX_VERSION = 15.0   # Ubuntu 24.04's Noto Color Emoji covers up to 15.x
ICONS = {
    "smileys_emotion": "😀", "people_body": "👋", "animals_nature": "🐻",
    "food_drink": "🍔", "travel_places": "🚗", "activities": "⚽",
    "objects": "💡", "symbols": "🔣", "flags": "🏳️",
}
groups = json.load(open(sys.argv[1]))
out = []
for g in groups:
    if g["slug"] == "component":
        continue
    items = []
    for e in g["emojis"]:
        if float(e["emoji_version"]) > MAX_VERSION:
            continue
        items.append([e["emoji"], e["name"], 1 if e["skin_tone_support"] else 0])
    out.append({"name": g["name"], "icon": ICONS.get(g["slug"], items[0][0]), "emojis": items})
json.dump(out, open("swipeboard@local/data/emoji.json", "w"), ensure_ascii=False, separators=(",", ":"))
print(sum(len(c["emojis"]) for c in out), "emoji in", len(out), "categories")
