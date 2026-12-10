"""Read exchange formats and obtain an immutable card metadata snapshot before the write lock."""
import gzip
import json
import re
import time
import tempfile
import urllib.error
import urllib.request
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from urllib.parse import urlencode

from . import db
from .colors import normalize_color_identity
from .config import BASICS, GC, USER_AGENT
from .catalog import catalog
from .formats import infer_bucket, normalize_slot_note
from .queries import exact_cards


def parse_list(text):
    section = "deck"
    entries = []
    for line in text.lstrip("\ufeff").splitlines():
        line = re.sub(r"\s+#.*$", "", line).strip()
        if not line or line.startswith(("#", "//")):
            continue
        header = line.rstrip(":").strip().casefold()
        if header in ("commander", "commanders", "deck", "mainboard", "sideboard", "maybeboard"):
            section = header
            continue
        if section in ("sideboard", "maybeboard"):
            continue
        match = re.fullmatch(r"(\d+)[xX]?\s+(.+)", line)
        if not match or int(match[1]) < 1:
            raise ValueError(f"无效牌表行 {line!r}")
        card_text = match[2]
        tags = re.findall(r"\s+\[([^]]+)\]", card_text)
        if any(tag.casefold() in ("sideboard", "maybeboard") for tag in tags):
            continue
        card_text = re.sub(r"(?:\s+\[[^]]+\])+$", "", card_text)
        commander_tag = "*CMDR*" in card_text or any(tag.casefold().startswith("commander") for tag in tags)
        card_text = card_text.replace(" *CMDR*", "")
        name = re.sub(r"\s+\([\w-]+\)(?:\s+[^\s*]+)?(?:\s+\*[^*]+\*)?$|\s+\*F\*$", "", card_text)
        entries.append((name, int(match[1]), commander_tag or section.startswith("commander")))
    return entries


def zh_ready(print_):
    """印次是否真的带中文文本。

    有 lang=zhs 而没有中文牌名/文本的印次确实存在（实测 pl24 的 Dragon Tempest、
    mrd 的 Talisman of Impulse），拿它当第一条命中会把本来有中文的牌判成无中文。
    """
    if print_.get("printed_name") or print_.get("printed_type_line") or print_.get("printed_text"):
        return True
    return any(f.get("printed_name") or f.get("printed_text") for f in print_.get("card_faces") or [])


# Scryfall 的 /cards/search 与 /cards/collection 官方限 2 次/秒，其余接口 10 次/秒。
# 之前统一按 10 次/秒排队，逐张查中文时是官方上限的 5 倍，撞上 429 会让整次导入失败。
FAST_ENDPOINTS = ("/cards/search", "/cards/collection")
FAST_INTERVAL = .55
DEFAULT_INTERVAL = .101
# /cards/search 的查询串长度有限：实测 20 个 oracleid 可用、30 个返回 400
# "unclosed parentheses"。取 20 留余量，被拒时再对半拆。
ZH_BATCH = 20
# 单页 175 张，翻页上限留个余量，避免异常数据把导入卡死。
ZH_MAX_PAGES = 5


def fetch_metadata(names):
    last = None

    def request(url, data=None):
        nonlocal last
        gap = FAST_INTERVAL if any(endpoint in url for endpoint in FAST_ENDPOINTS) else DEFAULT_INTERVAL
        for attempt in (1, 2):
            if last is not None:
                time.sleep(max(0, gap - (time.monotonic() - last)))
            # 中文印次的响应动辄每批数百 KB，urllib 默认不请求压缩，加上 gzip 能省掉大半下载时间。
            req = urllib.request.Request(url, data=data, headers={"Accept": "application/json",
                                         "Accept-Encoding": "gzip",
                                         "User-Agent": USER_AGENT, "Content-Type": "application/json"})
            last = time.monotonic()
            try:
                with urllib.request.urlopen(req, timeout=30) as response:
                    raw = response.read()
                    if (getattr(response, "headers", {}).get("Content-Encoding") or "").lower() == "gzip":
                        raw = gzip.decompress(raw)
                    return json.loads(raw)
            except urllib.error.HTTPError as exc:
                # 429 退避后只重试一次：官方在 429 之后限制 30 秒，反复重试只会更糟。
                if exc.code != 429 or attempt == 2:
                    raise
                try:
                    wait = int(exc.headers.get("Retry-After") or 30)
                except (TypeError, ValueError):
                    wait = 30
                time.sleep(min(max(wait, 1), 30))

    cards = {}
    def collect(batch_names):
        for i in range(0, len(batch_names), 75):
            body = {"identifiers": [{"name": n} for n in batch_names[i:i+75]]}
            for card in request("https://api.scryfall.com/cards/collection", json.dumps(body).encode())["data"]:
                cards[card["name"]] = card
    collect(names)
    matches = {n.casefold() for n in cards}
    collect([n.partition(" // ")[0] for n in names if " // " in n and n.casefold() not in matches])

    def zh_prints(chunk):
        """批量查一批 oracle 的官方简体中文印次；查询串过长被拒时对半拆开重试。"""
        query = "(" + " or ".join("oracleid:" + str(o) for o in chunk) + ") lang:zhs"
        url = "https://api.scryfall.com/cards/search?" + urlencode(
            {"q": query, "unique": "prints", "order": "released", "dir": "desc"})
        prints = []
        for page in range(1, ZH_MAX_PAGES + 1):
            try:
                data = request(url + ("" if page == 1 else "&page=" + str(page)))
            except urllib.error.HTTPError as exc:
                if exc.code == 404:
                    return prints
                if exc.code == 400 and len(chunk) > 1:
                    mid = len(chunk) >> 1
                    return zh_prints(chunk[:mid]) + zh_prints(chunk[mid:])
                raise
            prints.extend(data.get("data") or [])
            if not data.get("has_more"):
                break
        return prints

    # 中文按 oracle 级取一次就够（不按印次区分），所以按 oracle_id 批量查，
    # 每批 20 个：300 张牌从 300 次请求降到约 15 次。
    oracles = list(dict.fromkeys(c.get("oracle_id") for c in cards.values() if c.get("oracle_id")))
    best = {}
    for i in range(0, len(oracles), ZH_BATCH):
        for print_ in zh_prints(oracles[i:i + ZH_BATCH]):
            oid = print_.get("oracle_id")
            if not oid or not zh_ready(print_):
                continue
            old = best.get(oid)
            if old is None or (print_.get("released_at") or "") > (old.get("released_at") or ""):
                best[oid] = print_
    for card in cards.values():
        # 只有空壳筒中印次时宁可为空，交给查牌页的规范中文。
        chinese = best.get(card.get("oracle_id")) or {}
        faces = [f.get("printed_name", "") for f in chinese.get("card_faces", [])]
        card["zh_name"] = chinese.get("printed_name") or (" // ".join(faces) if faces and all(faces) else "")
    return {"data": list(cards.values())}


def snapshot_cards(payload):
    data = payload.get("data", payload.get("cards", payload)) if isinstance(payload, dict) else payload
    if isinstance(data, dict):
        return [dict(v, name=v.get("name", k)) for k, v in data.items()]
    if not isinstance(data, list):
        raise ValueError("metadata-json 需要 cards 对象或 data 数组")
    return data


def unique_json_object(label):
    def check(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError(f"{label} 中牌名重复")
        return obj
    return check


def prepare_import(a, paths):
    positional = iter(a.inputs)
    a.deck_id = a.deck_id or next(positional, None)
    a.file = a.file or next(positional, None)
    if not a.deck_id or not a.file or next(positional, None) is not None:
        raise ValueError("deck import 需要 deck-id 与 file")
    if a.friend is not None and a.friend.strip() in ("", "本人"):
        raise ValueError("--friend 需要牌友姓名")
    a.author = "本人" if a.owner else (a.friend if a.friend is not None else a.author).strip()
    if not a.author or (a.author != "本人" and (a.default_source or a.source_json)):
        raise ValueError("牌友套牌不能指定实体来源")
    if len(a.commander) > 2:
        raise ValueError("需要一至两位主将")
    a.list_entries = parse_list(Path(a.file).read_text(encoding="utf-8-sig"))
    a.sources = (json.loads(a.source_json.read_text(encoding="utf-8"),
                            object_pairs_hook=unique_json_object("source-json")) if a.source_json else {})
    if not isinstance(a.sources, dict):
        raise ValueError("source-json 需要牌名与来源的对象")
    a.raw_slot_notes = (json.loads(a.slot_notes_json.read_text(encoding="utf-8"),
                                   object_pairs_hook=unique_json_object("slot-notes-json")) if a.slot_notes_json else {})
    if not isinstance(a.raw_slot_notes, dict):
        raise ValueError("slot-notes-json 需要牌名与备注的对象")
    a.raw_slot_notes = {k: normalize_slot_note(v) for k, v in a.raw_slot_notes.items()}
    names = list(dict.fromkeys(name for name, _, _ in a.list_entries))
    with db.lock(paths, write=False), tempfile.TemporaryDirectory() as tmp, closing(db.read_connection(paths, tmp)) as conn:
        db.validate_database(conn, paths)
        needed = []
        for name in names:
            found = exact_cards(conn, name)
            if not found or conn.execute("SELECT primary_category='' OR color_identity='' FROM cards WHERE en_name=?",
                                         (found[0]["en_name"],)).fetchone()[0]:
                needed.append(name)
    if a.metadata_json:
        payload = json.loads(a.metadata_json.read_text(encoding="utf-8"))
    elif a.fetch_scryfall:
        payload = fetch_metadata(needed)
    else:
        payload = []
    a.metadata = snapshot_cards(payload)
    if a.fetch_scryfall or a.metadata_json:
        a.metadata_snapshot = payload


RENAME_TABLES = (
    "deck_cards", "binder_items", "in_transit_items", "precon_maybe_items", "idle_proxies",
    "card_printings", "deck_card_printings", "item_printings",
)


def rename_card(conn, old_name, new_name):
    conn.execute("PRAGMA defer_foreign_keys=ON")
    conn.execute("UPDATE cards SET en_name=?,is_game_changer=? WHERE en_name=?", (new_name, int(new_name in GC), old_name))
    for table in RENAME_TABLES:
        conn.execute(f"UPDATE {table} SET en_name=? WHERE en_name=?", (new_name, old_name))


def metadata_classification(record):
    front = (record.get("card_faces") or [record])[0]
    types = front.get("type_line", record.get("type_line", "")).split(" // ")[0]
    category = record.get("primary_category") or next((value for key, value in (
        ("Land", "地牌"), ("Creature", "生物"), ("Planeswalker", "鹏洛客"), ("Battle", "战役"),
        ("Enchantment", "结界"), ("Artifact", "神器"), ("Instant", "瞬间与法术"), ("Sorcery", "瞬间与法术"))
        if key in types), "")
    return types, category


def apply_metadata(conn, records, names, *, preserve_existing_decks=False):
    active = {n for n, in conn.execute("SELECT DISTINCT en_name FROM deck_cards")}
    aliases = {n.casefold(): n for n in active} if preserve_existing_decks else {}
    active_fronts = defaultdict(set)
    for n in active:
        if " // " in n:
            active_fronts[n.partition(" // ")[0].casefold()].add(n)
    translations = defaultdict(set)
    renamed = {}
    requested = {n.casefold() for n in names}
    for r in records:
        name = r.get("name") or r["en_name"]
        front, separator, _ = name.partition(" // ")
        key = name.casefold()
        if requested.isdisjoint((key, front.casefold())):
            continue
        existing = [n for n, in conn.execute(
            "SELECT en_name FROM cards WHERE casefold(en_name) IN (?,?) ORDER BY en_name", (front.casefold(), key))]
        if len(existing) > 1:
            raise ValueError(f"需要唯一牌名 {name!r}：{existing}")
        stored = existing[0] if existing else None
        active_matches = active_fronts.get(key, ())
        if not stored and len(active_matches) > 1:
            raise ValueError(f"需要唯一牌名 {name!r}：{sorted(active_matches)}")
        target = stored or next(iter(active_matches), None)
        zh = r.get("zh_name") or (r.get("printed_name") if r.get("lang") == "zhs" else "") or ""
        protected = preserve_existing_decks and target in active
        if not protected and separator and stored and stored.casefold() != key:
            rename_card(conn, stored, name)
            renamed[stored] = name
            active_fronts[front.casefold()].add(name)
        else:
            name = target or name
        if zh.strip() and zh != "—":
            translations[zh.strip().casefold()].add(name)
        if protected:
            aliases[key] = name
            continue
        faces = r.get("card_faces") or [r]
        types, category = metadata_classification(r)
        mana = r.get("mana_cost") or faces[0].get("mana_cost", "")
        ci = normalize_color_identity(r.get("color_identity"))
        bucket = r.get("binder_bucket") or infer_bucket(category, ci or mana)
        catalog(conn, name, zh, mana, category, bucket, "Saga" in types,
                r.get("scryfall_uri", ""), color_identity=ci)
        for field, present in (("is_mdfc", r.get("layout") == "modal_dfc"),
                               ("is_basic_land", name in BASICS or "Basic Land" in types),
                               ("is_saga", "Saga" in types), ("is_enchantment", "Enchantment" in types)):
            if present or r.get(field):
                conn.execute(f"UPDATE cards SET {field}=1 WHERE en_name=? AND {field}=0", (name,))
    # Resolve translations after all English names and aliases are known.
    for key, names_seen in translations.items():
        if key in aliases or key in requested or conn.execute(
                "SELECT 1 FROM cards WHERE casefold(en_name)=?", (key,)).fetchone():
            continue
        targets = {renamed.get(n, n) for n in names_seen}
        targets.update(n for n, in conn.execute(
            "SELECT en_name FROM cards WHERE casefold(zh_name)=? OR casefold(rtrim(zh_name, '*'))=NULLIF(?, '')",
            (key, key.rstrip("*"))))
        aliases[key] = next(iter(targets)) if len(targets) == 1 else None
    return aliases
