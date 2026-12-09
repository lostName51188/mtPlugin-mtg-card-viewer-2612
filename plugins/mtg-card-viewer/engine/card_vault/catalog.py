"""Card catalog upsert helper and known multi-type card sets."""

from .colors import normalize_color_identity
from .config import BASICS, GC
from .db import now, one, put
from .formats import bare

# Known double-faced cards whose back face is a land for MDFC counting.
LAND_BACKS = {"Soporific Springs", "Hydroelectric Laboratory", "Temple of Power", "Fell Mire",
              "Sea Gate, Reborn", "Valakut Stoneforge", "Witch-Blessed Meadow",
              "Tanglespan Bridgeworks", "Malakir Mire", "Razorgrass Field"}

# Well-known enchantment creatures tracked for enchantment counts even when categorized as creatures.
ENCHANTMENT_CREATURES = {"Calix, Guided by Fate", "Destiny Spinner", "Eidolon of Blossoms", "Jukai Naturalist",
                         "Sanctum Weaver", "Springheart Nantuko", "Sythis, Harvest's Hand"}


def catalog(conn, name, zh="", cost="", category="", bucket="", saga=False, uri="", color_identity=""):
    if not name or name != name.strip():
        raise ValueError(f"无效英文名 {name!r}")
    if name in BASICS:
        category = "地牌"
    old = one(conn, "SELECT * FROM cards WHERE en_name=?", (name,))
    fields = dict(zh_name=zh if zh != "—" else "", mana_cost=bare(cost),
                  primary_category=category, binder_bucket=bucket, scryfall_uri=uri,
                  color_identity=normalize_color_identity(color_identity))
    enchantment = category == "结界" or saga or name == "Urza's Saga" or name in ENCHANTMENT_CREATURES
    if old:
        changes = {k: v for k, v in fields.items() if v and not old[k]}
        if enchantment and not old["is_enchantment"]:
            changes["is_enchantment"] = 1
        if saga and not old["is_saga"]:
            changes["is_saga"] = 1
        if changes:
            conn.execute("UPDATE cards SET " + ",".join(k+"=?" for k in changes) + " WHERE en_name=?",
                         (*changes.values(), name))
    else:
        put(conn, "cards", dict(en_name=name, **fields, is_basic_land=int(name in BASICS),
            is_enchantment=int(enchantment), is_saga=int(saga or name == "Urza's Saga"), is_game_changer=int(name in GC),
            is_mdfc=int(name.partition(" // ")[2] in LAND_BACKS), updated_at=now()))
