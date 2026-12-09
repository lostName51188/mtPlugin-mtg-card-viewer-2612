"""Commander list files: the deck registry, TXT parsing and the list signature."""

import hashlib
import json
from collections import Counter
from pathlib import Path

def parse_entries(raw, num_commanders):
    entries = []
    for line in raw.decode("utf-8-sig").splitlines():
        if line.strip():
            qty, name = line.split(maxsplit=1)
            entries.append((int(qty), name.strip()))
    if num_commanders not in (1, 2) or any(q < 1 for q, _ in entries):
        raise ValueError("牌表需要一至两位主将和正数张数")
    main, commanders = entries[:-num_commanders], entries[-num_commanders:]
    total = sum(q for q, _ in entries)
    if total != 100 or len(commanders) != num_commanders or any(q != 1 for q, _ in commanders):
        raise ValueError("牌表须含主将共 100 张，每位主将各一张")
    return main, commanders, total


def list_key(main, commanders):
    def quantities(entries):
        counts = Counter()
        for quantity, name in entries:
            counts[name] += quantity
        return sorted(counts.items())
    return hashlib.sha256(json.dumps([quantities(main), quantities(commanders)]).encode()).hexdigest()


