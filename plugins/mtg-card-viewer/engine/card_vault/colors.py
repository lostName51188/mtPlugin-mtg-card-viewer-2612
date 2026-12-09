"""Commander color identities and Scryfall collection snapshots."""
import json
import re
import time
import urllib.request

from .config import USER_AGENT
from collections.abc import Iterable, Mapping


COLOR_ORDER = "WUBRG"
CANONICAL_IDENTITY = re.compile(r"(?:|C|W?U?B?R?G?)")


def normalize_color_identity(raw):
    if raw is None:
        return ""
    if isinstance(raw, str):
        value = raw.strip()
        if value in ("", "—"):
            return ""
        if value == "无色":
            return "C"
        symbols = re.sub(r"[\s,]+", "", value)
        if not symbols:
            raise ValueError(f"无效标识色 {raw!r}")
    elif isinstance(raw, Iterable) and not isinstance(raw, (Mapping, bytes, bytearray)):
        symbols = list(raw)
        if not symbols:
            return "C"
    else:
        raise ValueError(f"无效标识色 {raw!r}")
    colors = set()
    for symbol in symbols:
        if not isinstance(symbol, str) or len(symbol) != 1 or symbol.upper() not in "WUBRGC":
            raise ValueError(f"无效标识色元素 {symbol!r}")
        colors.add(symbol.upper())
    if "C" in colors:
        if len(colors) != 1:
            raise ValueError("无色 C 不能与其他标识色混用")
        return "C"
    return "".join(color for color in COLOR_ORDER if color in colors)


def parse_color_snapshot(payload):
    if not isinstance(payload, dict):
        raise ValueError("需要牌名与标识色的 JSON 对象")
    missing = []
    if isinstance(payload.get("cards"), dict) or isinstance(payload.get("data"), list):
        missing = [item["name"] if isinstance(item, dict) else item for item in payload.get("not_found", [])]
        if "cards" in payload:
            entries = payload["cards"].items()
        else:
            entries = ((card["name"], card["color_identity"]) for card in payload["data"])
    else:
        entries = payload.items()
    return {name: normalize_color_identity(raw) for name, raw in entries}, missing


def fetch_scryfall_colors(names):
    found = {}
    requested = False

    def fetch(aliases):
        nonlocal requested
        keys = list(aliases)
        for offset in range(0, len(keys), 75):
            batch = keys[offset:offset + 75]
            identifiers = [{"name": name} for name in batch]
            request = urllib.request.Request(
                "https://api.scryfall.com/cards/collection",
                data=json.dumps({"identifiers": identifiers}).encode(),
                headers={"User-Agent": USER_AGENT, "Content-Type": "application/json",
                         "Accept": "application/json"}, method="POST")
            if requested:
                time.sleep(0.1)
            requested = True
            with urllib.request.urlopen(request, timeout=30) as response:
                cards = json.load(response)["data"]
            matches = {card["name"].casefold(): card for card in cards}
            for card in cards:
                matches.setdefault(card["name"].partition(" // ")[0].casefold(), card)
            for name in batch:
                card = matches.get(name.casefold())
                if card is not None:
                    found[aliases[name]] = normalize_color_identity(card["color_identity"])

    fetch({name: name for name in names})
    fetch({name.partition(" // ")[0]: name for name in names if name not in found and " // " in name})
    return {"cards": found, "not_found": [name for name in names if name not in found]}
