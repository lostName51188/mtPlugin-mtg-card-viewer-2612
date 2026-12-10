"""Copy-level printing allocations. A deck reference is a (deck_id, role) pair."""
import re

from . import db
from .config import VaultError

ATTRS = ("set_code", "collector_number", "lang", "finish")
METADATA = ("set_name", "rarity", "released_at", "scryfall_id")
VALID_FINISHES = ("nonfoil", "foil", "etched", "glossy")
ORDER = ", ".join(("created_at", *ATTRS))


def attributes(spec):
    values = {}
    for key in ATTRS:
        value = spec.get(key, "")
        if not isinstance(value, str):
            raise VaultError("INVALID_PRINTING_ATTR", f"无效 {key}")
        values[key] = value.strip() if key == "collector_number" else value.strip().lower()
    number = values["collector_number"]
    if (not re.fullmatch("[a-z0-9]{2,10}", values["set_code"])
            or not 1 <= len(number) <= 32 or re.search(r"[\x00-\x1f\x7f\s/\\|]", number)
            or not re.fullmatch("(?:[a-z]{2,3})?", values["lang"])
            or values["finish"] not in ("", *VALID_FINISHES)):
        raise VaultError("INVALID_PRINTING_ATTR", "无效系列、编号、语言或处理工艺", **values)
    return values


def scope(ref, name):
    if isinstance(ref, tuple):
        did, role = ref
        return "deck_card_printings", dict(deck_id=did, role=role, en_name=name)
    if ref not in ("binder", "proxy", "transit"):
        raise ValueError("未知版本位置")
    return "item_printings", dict(location=ref, en_name=name)


def condition(fields):
    return " AND ".join(k + "=?" for k in fields)


def allocations(conn, ref, name):
    table, keys = scope(ref, name)
    return db.rows(conn, f"SELECT a.*,p.set_name,p.rarity,p.released_at,p.scryfall_id FROM {table} a "
                   "JOIN card_printings p USING(en_name,set_code,collector_number) WHERE "
                   + condition(["a." + k for k in keys]) + " ORDER BY " + ORDER, tuple(keys.values()))


def capacity(conn, ref, name):
    if isinstance(ref, tuple):
        sql = ("SELECT qty FROM deck_cards WHERE en_name=? AND deck_id=? AND role=? "
               "AND physical_status NOT IN ('untracked','unowned')")
        params = (name, *ref)
    else:
        sql = {"binder": "SELECT qty FROM binder_items WHERE en_name=?",
               "proxy": "SELECT qty FROM idle_proxies WHERE en_name=?",
               "transit": "SELECT sum(qty) FROM in_transit_items WHERE en_name=? "
                          "AND status='ordered' AND target_deck_id IS NULL"}[ref]
        params = (name,)
    row = conn.execute(sql, params).fetchone()
    return row[0] if row and row[0] else 0


def writable(ref):
    if ref == "binder":
        raise ValueError("binder 版本写入必须经由 binders.py")


def clear(conn, ref, name):
    writable(ref)
    table, keys = scope(ref, name)
    conn.execute(f"DELETE FROM {table} WHERE " + condition(keys), tuple(keys.values()))


def ensure_printing(conn, name, spec):
    attrs = attributes(spec)
    stamp = db.now()
    parent = dict(en_name=name, set_code=attrs["set_code"], collector_number=attrs["collector_number"])
    metadata = {k: spec[k] for k in METADATA if spec.get(k)}
    db_values = dict(**parent, **metadata, updated_at=stamp)
    cols = ",".join(db_values)
    conflict = "DO NOTHING"
    if metadata:
        changes = ",".join(f"{k}=excluded.{k}" for k in (*metadata, "updated_at"))
        changed = " OR ".join(f"{k}!=excluded.{k}" for k in metadata)
        conflict = f"DO UPDATE SET {changes} WHERE {changed}"
    conn.execute(f"INSERT INTO card_printings ({cols}) VALUES ({','.join('?' * len(db_values))}) "
                 f"ON CONFLICT(en_name,set_code,collector_number) {conflict}", tuple(db_values.values()))
    return attrs


def assign(conn, ref, name, spec, qty):
    writable(ref)
    attrs = ensure_printing(conn, name, spec)
    stamp = db.now()
    table, keys = scope(ref, name)
    values = dict(**keys, **attrs, qty=qty, created_at=stamp, updated_at=stamp)
    conn.execute(f"INSERT INTO {table} ({','.join(values)}) VALUES ({','.join('?' * len(values))}) "
                 "ON CONFLICT DO UPDATE SET qty=qty+excluded.qty, updated_at=excluded.updated_at",
                 tuple(values.values()))


def deduct(conn, ref, name, spec, qty):
    writable(ref)
    table, keys = scope(ref, name)
    keys.update(attributes(spec))
    where = condition(keys)
    params = tuple(keys.values())
    row = conn.execute(f"SELECT qty FROM {table} WHERE {where}", params).fetchone()
    if not row or qty > row[0]:
        raise ValueError("该版本可用张数不足")
    if row[0] == qty:
        conn.execute(f"DELETE FROM {table} WHERE {where}", params)
    else:
        conn.execute(f"UPDATE {table} SET qty=qty-?,updated_at=? WHERE {where}", (qty, db.now(), *params))


def trim_to_cap(conn, ref, name, cap, warnings):
    writable(ref)
    existing = allocations(conn, ref, name)
    excess = sum(r["qty"] for r in existing) - cap
    for r in reversed(existing):
        if excess <= 0:
            break
        take = min(excess, r["qty"])
        deduct(conn, ref, name, r, take)
        warnings.append(f"{name} {ref} 裁剪 {r['set_code']} #{r['collector_number']} "
                        f"{r['lang']} {r['finish']} ×{take}")
        excess -= take


def take_allocation(conn, ref, name, qty, before, warnings, explicit=None, *, preserve_allocations=False):
    """Debit the source now. Return the allocation to credit after the target exists."""
    writable(ref)
    existing = allocations(conn, ref, name)
    selected = explicit
    if selected is None and len(existing) == 1 and existing[0]["qty"] == before:
        selected = existing[0]
    if preserve_allocations:
        if selected is not None:
            deduct(conn, ref, name, selected, qty)
        elif sum(r["qty"] for r in existing) > before - qty:
            raise VaultError("AMBIGUOUS_PRINTING", f"{name} 需要用 --set 和 --collector-number 指定转出版本")
        return selected
    if selected is not None:
        attrs = attributes(selected)
        match = next((r for r in existing if all(r[k] == v for k, v in attrs.items())), None)
        if match:
            deduct(conn, ref, name, match, min(qty, match["qty"]))
    trim_to_cap(conn, ref, name, before - qty, warnings)
    return selected


def prune_unused_printings(conn):
    conn.execute("""DELETE FROM card_printings AS p
        WHERE NOT EXISTS (SELECT 1 FROM deck_card_printings a WHERE
          (a.en_name,a.set_code,a.collector_number)=(p.en_name,p.set_code,p.collector_number))
        AND NOT EXISTS (SELECT 1 FROM binder_entries a WHERE a.set_code IS NOT NULL AND
          (a.en_name,a.set_code,a.collector_number)=(p.en_name,p.set_code,p.collector_number))
        AND NOT EXISTS (SELECT 1 FROM item_printings a WHERE
          (a.en_name,a.set_code,a.collector_number)=(p.en_name,p.set_code,p.collector_number))""")
