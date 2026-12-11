"""Commander color identities and Scryfall collection snapshots."""
import gzip
import json
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Iterable, Mapping
from datetime import timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

from .config import USER_AGENT


COLOR_ORDER = "WUBRG"
CANONICAL_IDENTITY = re.compile(r"(?:|C|W?U?B?R?G?)")
SCRYFALL_SLOW_INTERVAL = 0.505
_SCRYFALL_LOCK = threading.Lock()
_LAST_SCRYFALL_AT = None
_SCRYFALL_COOLDOWN_UNTIL = 0.0


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, hdrs, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "Scryfall 拒绝重定向", hdrs, fp)


_DEFAULT_URLOPEN = urllib.request.urlopen
_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirectHandler())


def is_scryfall_url(url):
    if not isinstance(url, str):
        return False
    try:
        parts = urlsplit(url)
        return parts.scheme == "https" and parts.netloc.lower() == "api.scryfall.com"
    except ValueError:
        return False


def _scryfall_retry_after(value):
    wait = 30.0
    if value and re.fullmatch(r"[0-9]+", value):
        wait = float(value)
    elif value:
        try:
            date = parsedate_to_datetime(value)
            if date.tzinfo is None:
                date = date.replace(tzinfo=timezone.utc)
            wait = date.timestamp() - time.time()
        except (ValueError, TypeError, OverflowError):
            pass
    return min(120.0, max(5.0, wait))


def scryfall_json_request(url, *, data=None, headers=None, timeout=30, min_interval=None,
                          urlopen=None, sleep=None, monotonic=None):
    global _LAST_SCRYFALL_AT, _SCRYFALL_COOLDOWN_UNTIL
    urlopen = urlopen or urllib.request.urlopen
    if urlopen is _DEFAULT_URLOPEN:
        urlopen = _NO_REDIRECT_OPENER.open
    sleep = sleep or time.sleep
    monotonic = monotonic or time.monotonic
    interval = SCRYFALL_SLOW_INTERVAL if min_interval is None else min_interval
    request_headers = {"Accept": "application/json", "User-Agent": USER_AGENT, "Accept-Encoding": "gzip"}
    if data is not None:
        request_headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers={**request_headers, **(headers or {})})

    with _SCRYFALL_LOCK:
        for attempt in range(2):
            now = monotonic()
            interval_remaining = 0 if _LAST_SCRYFALL_AT is None else interval - (now - _LAST_SCRYFALL_AT)
            remaining = max(interval_remaining, _SCRYFALL_COOLDOWN_UNTIL - now)
            if remaining > 0:
                sleep(remaining)
            _LAST_SCRYFALL_AT = monotonic()
            try:
                response = urlopen(request, timeout=timeout)
                break
            except urllib.error.HTTPError as exc:
                if exc.code != 429:
                    raise
                wait = _scryfall_retry_after((exc.headers or {}).get("Retry-After"))
                _SCRYFALL_COOLDOWN_UNTIL = max(_SCRYFALL_COOLDOWN_UNTIL, monotonic() + wait)
                exc.close()
                if attempt:
                    raise RuntimeError("Scryfall 请求过于频繁（HTTP 429），请稍后重试") from exc

    if is_scryfall_url(url) and hasattr(response, "geturl") and not is_scryfall_url(response.geturl()):
        response.close()
        raise ValueError("Scryfall 响应来自其他来源")
    with response as result:
        body = result.read()
        if "gzip" in (getattr(result, "headers", None) or {}).get("Content-Encoding", "").lower():
            body = gzip.decompress(body)
        return json.loads(body)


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

    def fetch(aliases):
        keys = list(aliases)
        for offset in range(0, len(keys), 75):
            batch = keys[offset:offset + 75]
            identifiers = [{"name": name} for name in batch]
            cards = scryfall_json_request(
                "https://api.scryfall.com/cards/collection",
                data=json.dumps({"identifiers": identifiers}).encode())["data"]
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
