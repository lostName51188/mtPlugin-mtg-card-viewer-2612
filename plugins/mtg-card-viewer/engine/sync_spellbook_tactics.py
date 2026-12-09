"""Generate project Spellbook data in the private projection staging directory."""
import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from card_vault.formats import read_registry
from tactics_lists import parse_entries, list_key
from spellbook_api import API_URL, API_QUERY, CLASSIFICATIONS, fetch_spellbook_combos, validate_coverage


def matched_snapshot(main_entries, cmd_entries):
    identity, combos, coverage, excluded = fetch_spellbook_combos(main_entries, cmd_entries)
    classification_counts = Counter(c["classification"] for c in combos)
    tier_counts = Counter(c["tier"] for c in combos)

    return {
        "spellbook_meta": {
            "source": API_URL,
            "query": API_QUERY,
            "synced_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "list_key": list_key(main_entries, cmd_entries),
            "identity": identity,
            "total_included": len(combos),
            **coverage,
            "classification_counts": {name: classification_counts[name] for name in CLASSIFICATIONS},
            "game_winning_count": tier_counts["game_winning"],
            "infinite_engine_count": tier_counts["infinite_engine"],
            "value_synergy_count": tier_counts["value_synergy"],
        },
        "spellbook_combos": combos,
        "spellbook_excluded_variant_ids": excluded,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("files", nargs="+")
    parser.add_argument("--rebuild-local", action="store_true")
    args = parser.parse_args()
    root = Path.cwd()
    registry = {row[0]: row for row in read_registry((root/"deck_lists.py").read_text(encoding="utf-8"))[0]}
    directory = root/"tactics"
    directory.mkdir(exist_ok=True)
    index = {}
    index_path = directory/"index.json"
    if index_path.exists():
        index = {r["deck_file"]: r for r in json.loads(index_path.read_text(encoding="utf-8"))}
    for name in args.files:
        _, label, author, count, tag = registry[name]
        mainboard, commanders, total = parse_entries((root/name).read_bytes(), count)
        key = list_key(mainboard, commanders)
        target = directory/(Path(name).stem + ".tactics.json")
        data = json.loads(target.read_text(encoding="utf-8")) if target.exists() else {}
        if data.get("spellbook_meta", {}).get("list_key") != key:
            for other in directory.glob("*.tactics.json"):
                cached = json.loads(other.read_text(encoding="utf-8"))
                if cached.get("spellbook_meta", {}).get("list_key") == key:
                    data = {field: cached[field] for field in ("spellbook_meta", "spellbook_combos", "spellbook_excluded_variant_ids")}
                    break
        if data.get("spellbook_meta", {}).get("list_key") != key:
            if args.rebuild_local:
                raise ValueError(f"{name} 缺少当前牌表的完整 Spellbook 结果")
            data = matched_snapshot(mainboard, commanders)
        validate_coverage(data)
        data.update(deck_file=name, name=label, author=author, group_tag=tag,
                    card_count=total, mainboard=mainboard, commanders=commanders)
        target.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        combos = data["spellbook_combos"]
        lines = [f"# {label}", "", f"Commander Spellbook 命中 {len(combos)} 条组合。", ""]
        lines.extend(f"- [{c['id']}]({c['url']}) " + " + ".join(x["card"] for x in c["uses"]) for c in combos)
        target.with_suffix(".md").write_text("\n".join(lines)+"\n", encoding="utf-8")
        index[name] = dict(deck_file=name, name=label, author=author, group_tag=tag, **data["spellbook_meta"])
    index_path.write_text(json.dumps([index[n] for n in sorted(index) if n in registry], ensure_ascii=False, indent=2),
                          encoding="utf-8")


if __name__ == "__main__":
    main()
