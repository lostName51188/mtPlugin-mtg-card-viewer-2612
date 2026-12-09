"""Commander Spellbook client: paged find-my-combos queries, normalization,
classification, coverage checks and Scryfall template binding."""

import json
import time
import urllib.error
import urllib.parse
import urllib.request

from card_vault.config import USER_AGENT
from collections import Counter

API_URL = "https://backend.commanderspellbook.com/find-my-combos"
API_QUERY = {"count": "true", "groupByCombo": "false", "limit": 100, "ordering": "id"}
API_FIRST_PAGE = f"{API_URL}?{urllib.parse.urlencode(API_QUERY)}"
API_CATEGORIES = {
    "included": "当前牌表命中",
    "includedByChangingCommanders": "需要更换主将",
    "almostIncluded": "缺少指定组件",
    "almostIncludedByAddingColors": "缺少指定组件且需要添加颜色",
    "almostIncludedByChangingCommanders": "缺少指定组件且需要更换主将",
    "almostIncludedByAddingColorsAndChangingCommanders": "缺少指定组件且需要添加颜色、更换主将",
}
CLASSIFICATIONS = {
    "direct_win": "直接致胜",
    "conditional_win": "条件性致胜",
    "resource_engine": "资源或触发引擎",
    "game_draw": "平局",
    "value_synergy": "局部配合",
}
LEGACY_TIERS = {
    "direct_win": "game_winning",
    "conditional_win": "infinite_engine",
    "resource_engine": "infinite_engine",
    "game_draw": "value_synergy",
    "value_synergy": "value_synergy",
}

CARD_STATES = {
    "battlefieldCardState": "战场",
    "exileCardState": "放逐区",
    "libraryCardState": "牌库",
    "graveyardCardState": "坟场",
}


DIRECT_WIN_FEATURES = {
    "win the game",
    "each opponent loses the game",
    "infinite damage",
    "infinite life loss",
    "infinite lifeloss",
}
CONDITIONAL_WIN_FEATURES = (
    "infinite card draw for",
    "infinite combat",
    "infinite creature tokens with haste",
    "infinite damage to",
    "infinite mill",
    "infinite poison",
    "infinite turns",
    "lock",
    "near-infinite combat",
    "near-infinite damage",
    "near-infinite life loss",
    "near-infinite lifeloss",
    "near-infinite mill",
    "target opponent loses",
)


def classify_combo(produces):
    features = {p.casefold() for p in produces}
    if features & DIRECT_WIN_FEATURES:
        return "direct_win"
    if "draw the game" in features:
        return "game_draw"
    if any(p.startswith(CONDITIONAL_WIN_FEATURES) for p in features):
        return "conditional_win"
    if any(p.startswith(("infinite ", "near-infinite ", "infinitely ")) for p in features):
        return "resource_engine"
    return "value_synergy"


def spellbook_payload(main_entries, cmd_entries):
    return {
        "main": [{"card": name, "quantity": qty} for qty, name in main_entries],
        "commanders": [{"card": name, "quantity": qty} for qty, name in cmd_entries],
    }


def request_spellbook_page(url, raw_body):
    headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }
    req = urllib.request.Request(url, data=raw_body, headers=headers, method="POST")
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.load(resp)
        except (urllib.error.URLError, TimeoutError):
            if attempt == 2:
                raise
            time.sleep(1.5 * (attempt + 1))


def component_requirements(component):
    return {
        "zones": component["zoneLocations"],
        "quantity": component["quantity"],
        "mustBeCommander": component["mustBeCommander"],
        **{field: component[field] for field in CARD_STATES},
    }


def normalize_variant(variant):
    uses = [
        {
            "card": u["card"]["name"],
            "cardId": u["card"]["id"],
            "oracleId": u["card"]["oracleId"],
            "typeLine": u["card"]["typeLine"],
            "manaValue": u["card"].get("manaValue"),
            "usedFace": u["usedFace"],
            **component_requirements(u),
        }
        for u in variant["uses"]
    ]
    requires = [
        {"name": r["template"]["name"], "template": r["template"], **component_requirements(r)}
        for r in variant["requires"]
    ]
    produces = [p["feature"]["name"] for p in variant["produces"]]
    classification = classify_combo(produces)
    return {
        "id": variant["id"],
        "url": f"https://commanderspellbook.com/combo/{variant['id']}",
        "tier": LEGACY_TIERS[classification],
        "classification": classification,
        "identity": variant["identity"],
        "status": variant["status"],
        "bracketTag": variant["bracketTag"],
        "manaValueNeeded": variant["manaValueNeeded"],
        "manaNeeded": variant["manaNeeded"],
        "uses": uses,
        "requires": requires,
        "produces": produces,
        "producesDetails": variant["produces"],
        "easyPrerequisites": variant["easyPrerequisites"],
        "notablePrerequisites": variant["notablePrerequisites"],
        "description": variant["description"],
        "steps": [step for step in variant["description"].splitlines() if step.strip()],
        "notes": variant["notes"],
        "popularity": variant["popularity"],
    }


def fetch_spellbook_combos(main_entries, cmd_entries):
    raw_body = json.dumps(spellbook_payload(main_entries, cmd_entries)).encode("utf-8")
    count = identity = None
    categories = {name: [] for name in API_CATEGORIES}
    visited = set()
    ids = set()
    combos = []
    url = API_FIRST_PAGE

    while url:
        if url in visited or urllib.parse.urlsplit(url)[:3] != urllib.parse.urlsplit(API_URL)[:3]:
            raise ValueError(f"Unexpected Commander Spellbook page: {url}")
        visited.add(url)
        data = request_spellbook_page(url, raw_body)
        results = data["results"]
        if count is None:
            count = data["count"]
            identity = results["identity"]
        if type(count) is not int or data["count"] != count or results["identity"] != identity:
            raise ValueError("Commander Spellbook count or identity changed during pagination")
        for category, category_ids in categories.items():
            for variant in results[category]:
                cid = variant["id"]
                if cid in ids:
                    raise ValueError(f"Commander Spellbook returned duplicate variant {cid}")
                ids.add(cid)
                category_ids.append(cid)
                if category == "included":
                    combos.append(normalize_variant(variant))
        url = urllib.parse.urljoin(API_URL, data["next"]) if data["next"] else None

    if len(ids) != count:
        raise ValueError(f"Commander Spellbook returned {len(ids)} variants, expected {count}")

    rank = {name: i for i, name in enumerate(CLASSIFICATIONS)}
    combos.sort(
        key=lambda x: (
            rank[x["classification"]],
            len(x["uses"]) + len(x["requires"]),
            x["manaValueNeeded"],
            -(x.get("popularity") or 0),
            x["id"],
        )
    )
    return identity, combos, {
        "pages": len(visited),
        "api_total_count": count,
        "category_counts": {name: len(variant_ids) for name, variant_ids in categories.items()},
    }, {name: variant_ids for name, variant_ids in categories.items() if name != "included"}


def scryfall_template_cards(url):
    """Read every page of the card query supplied by the Spellbook template."""
    cards = {}
    total = None
    visited = set()
    while url:
        parts = urllib.parse.urlsplit(url)
        if parts[:3] != ("https", "api.scryfall.com", "/cards/search") or url in visited:
            raise ValueError(f"无效的 Spellbook 模板分页地址：{url}")
        visited.add(url)
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        with urllib.request.urlopen(request, timeout=35) as response:
            page = json.load(response)
        if total is None:
            total = page["total_cards"]
        if total != page["total_cards"]:
            raise ValueError("模板分页总数在查询期间发生变化")
        for card in page["data"]:
            cards[card["name"]] = card.get("produced_mana", [])
        url = page["next_page"] if page["has_more"] else None
        if url:
            time.sleep(0.12)
    if len(cards) != total:
        raise ValueError("Scryfall 模板分页不完整")
    return cards


def bind_spellbook_templates(combos, cards, offline):
    fetched = {}
    for combo in combos:
        for requirement in combo["requires"]:
            if "matchingCards" in requirement:
                continue
            url = requirement["template"]["scryfallApi"]
            if not url:
                continue
            if offline:
                raise ValueError("旧版组合缺少模板成员，需要先联网同步：" + combo["id"])
            if url not in fetched:
                fetched[url] = scryfall_template_cards(url)
            members = fetched[url]
            requirement["matchingCards"] = {name: members[name] for name in sorted(cards.intersection(members))}


def validate_coverage(tactics):
    meta = tactics["spellbook_meta"]
    included = tactics["spellbook_combos"]
    groups = {"included": [combo["id"] for combo in included], **tactics["spellbook_excluded_variant_ids"]}
    ids = [cid for group in groups.values() for cid in group]
    counts = Counter(combo["classification"] for combo in included)
    if (
        set(groups) != set(API_CATEGORIES)
        or len(ids) != len(set(ids))
        or len(ids) != meta["api_total_count"]
        or len(included) != meta["total_included"]
        or {key: len(group) for key, group in groups.items()} != meta["category_counts"]
        or {key: counts[key] for key in CLASSIFICATIONS} != meta["classification_counts"]
    ):
        raise ValueError("Spellbook 分页覆盖与保存的组合不符")
