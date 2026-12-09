"""Pure Markdown table, YAML frontmatter, deck TXT, and registry format helpers."""
import ast
import json
import re

from .config import BUCKETS


def frontmatter(text):
    match = re.match(r"---\n(.*?)\n---(?:\n|$)", text, re.S)
    if not match:
        raise ValueError("缺少 YAML frontmatter")
    raw = match[1]
    fields = {}
    for key, val in re.findall(r"^(\w+):[ \t]*(.*)$", raw, re.M):
        if val.startswith('"'):
            val = json.loads(val)
        fields[key] = val
    return raw, fields


def sections(text, level):
    marks = list(re.finditer(r"^" + "#" * level + r" ([^\n]+)$", text, re.M))
    for n, m in enumerate(marks):
        yield m[1], text[m.end():marks[n+1].start() if n+1 < len(marks) else None].strip("\n")


def table(text):
    """Map each cell to its local header, including optional projection columns."""
    header = None
    for line in text.splitlines():
        if not line.startswith("|"):
            header = None
            continue
        cells = [v.strip().replace("\\|", "|") for v in re.split(r"(?<!\\)\|", line.strip()[1:-1])]
        if header is None:
            header = cells
        elif all(re.fullmatch("[:-]+", v) for v in cells):
            continue
        elif len(cells) != len(header):
            raise ValueError(f"表格列数不符：{line}")
        else:
            yield dict(zip(header, cells))


def bare(value):
    return value[1:-1] if len(value) >= 2 and value.startswith("`") and value.endswith("`") else value


def infer_bucket(category, mana):
    if category == "地牌":
        return "地牌"
    colors = [i for i, c in enumerate("WUBRG") if c in mana]
    if not colors:
        return "神器与无色"
    return "多色" if len(colors) > 1 else BUCKETS[colors[0]+1]


def read_registry(text):
    for node in ast.parse(text).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "DECK_REGISTRY" for t in node.targets):
            return ast.literal_eval(node.value), node.value
    raise ValueError("缺少 DECK_REGISTRY")


def txt_entries(text, commanders):
    entries = []
    for line in text.lstrip("\ufeff").splitlines():
        if line.strip():
            qty, name = line.split(maxsplit=1)
            entries.append((name.strip(), int(qty)))
    return [(n, q, "main" if i < len(entries)-commanders else "commander")
            for i, (n, q) in enumerate(entries)]
