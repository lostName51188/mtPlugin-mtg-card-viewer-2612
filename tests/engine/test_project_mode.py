"""Project-only acceptance tests. All databases, lock files and documents are temporary."""
import ast
import hashlib
import io
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from test_card_vault import ROOT, tree
from card_vault import cli, db, deck_input, projections
from card_vault.config import CONFIG_NAME, DEFAULT_CONFIG, Paths


class ProjectTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name).resolve()
        self.repo = self.base/"项目 (测试)"
        self.repo.mkdir()
        self.file = self.base/"demo.txt"
        self.file.write_text("Commander:\n1 Front\nDeck:\n97x Forest (M21) 12\n"
                             "1x Sol Ring (CMM) 123 *F* [Ramp]\n1 Chrome Mox # note\n1 Ignore [Sideboard]\n# comment\n"
                             "Sideboard:\n1 Ignore\nMaybeboard:\n2 Ignore too\n")
        self.metadata = self.base/"cards.json"
        self.metadata.write_text(json.dumps({"data": [
            dict(name="Front // Back", type_line="Legendary Creature", color_identity=["G", "U"]),
            dict(name="Forest", type_line="Basic Land — Forest", color_identity=["G"]),
            dict(name="Sol Ring", type_line="Artifact", color_identity=[], lang="zht", printed_name="太陽環"),
            dict(name="Chrome Mox", type_line="Artifact", color_identity=[], is_game_changer=False)]}))

    @property
    def database(self):
        return self.repo/DEFAULT_CONFIG["db"]

    def call(self, *args, ok=True, repo=True):
        argv = (["--repo-dir", str(self.repo)] if repo else []) + [
            "--json", "--agent", "WorkBuddy", "--reason", "自动验收", *map(str, args)]
        out = io.StringIO()
        with redirect_stdout(out):
            rc = cli.main(argv)
        result = json.loads(out.getvalue())
        self.assertEqual((rc, result["ok"]), (0 if ok else 1, ok), result)
        return result

    def import_deck(self, *args, ok=True):
        return self.call("deck", "import", "--deck-id", "auto", "--file", self.file, "--commander",
                         "Front", "--metadata-json", self.metadata, *args, ok=ok)

    def audit(self):
        self.assertEqual(self.call("audit", "--check-projections")["data"]["errors"], [])

    def test_static_contract(self):
        for path in ROOT.rglob("*"):
            if not path.is_file() or "__pycache__" in path.parts or ".pytest_cache" in path.parts:
                continue
            source = path.read_text(encoding="utf-8")
            self.assertNotIn("/"+"Users"+"/", source, path)
            if path.is_relative_to(ROOT/"card_vault") and path.name != "db.py":
                self.assertNotIn("sync_"+"state", source, path)
        config = (ROOT/"card_vault/config.py").read_text()
        self.assertNotIn("~/" + ".local/share/", config)
        resolver = ast.unparse(next(n for n in ast.walk(ast.parse(config)) if isinstance(n, ast.FunctionDef)
                                    and n.name == "from_args"))
        for forbidden in ("Path.home", "OBSIDIAN", "ROOT"):
            self.assertNotIn(forbidden, resolver)

    def test_config_discovery_isolation_and_versions(self):
        with patch.dict(os.environ, {}, clear=True), patch("pathlib.Path.cwd", return_value=self.base):
            self.assertEqual(self.call("status", repo=False, ok=False)["data"]["error_code"],
                             "PROJECT_VAULT_NOT_INITIALIZED")
        self.call("init")
        child = self.repo/"a/b"
        child.mkdir(parents=True)
        with patch("pathlib.Path.cwd", return_value=child):
            self.assertEqual(self.call("status", repo=False)["data"]["decks"], 0)
            for flags in (["--docs-dir", self.base], ["--db", self.database, "--docs-dir", self.repo/"vault"]):
                self.assertEqual(self.call("status", *flags, repo=False, ok=False)["data"]["error_code"],
                                 "VAULT_PATHS_MIXED_SOURCE")
        with patch.dict(os.environ, {"MTG_CARD_VAULT_DOCS_DIR": str(child)}):
            self.assertEqual(self.call("status", "--db", self.database, ok=False)["data"]["error_code"],
                             "VAULT_PATHS_MIXED_SOURCE")
        home = self.base/"home"
        home.mkdir()
        custom_protected = self.base/"custom_protected"
        custom_protected.mkdir()
        with patch.object(Path, "home", return_value=home), patch.dict(
            os.environ, {"WORKBUDDY_CONFIG_DIR": str(home/".workbuddy"), "MTG_VAULT_PROTECTED_PATHS": f"{custom_protected}{os.pathsep}  "}
        ):
            # Exact $HOME rejected, while a project under $HOME is allowed
            self.assertEqual(self.call("status", "--repo-dir", home, repo=False, ok=False)["data"]["error_code"],
                             "UNSAFE_VAULT_LOCATION")
            for database, docs in (
                (home/".workbuddy"/"vault.sqlite3", child),
                (self.database, custom_protected/"vault"),
            ):
                self.assertEqual(self.call("sync", "--db", database, "--docs-dir", docs, ok=False)["data"]["error_code"],
                                 "UNSAFE_VAULT_LOCATION")
        # Empty MTG_VAULT_PROTECTED_PATHS must not treat cwd as protected
        with patch.dict(os.environ, {"MTG_VAULT_PROTECTED_PATHS": ""}):
            self.assertEqual(self.call("status")["data"]["decks"], 0)
        config = self.repo/CONFIG_NAME
        link = self.repo/"escape"
        link.symlink_to(self.base)
        for key in ("db", "docs_dir"):
            config.write_text(json.dumps(dict(DEFAULT_CONFIG, **{key: "escape/outside"})))
            self.assertIn("逃出", str(self.call("sync", ok=False)["errors"]))
        config.write_text(json.dumps(dict(DEFAULT_CONFIG, engine_min_version="4")))
        self.assertIn("升级", str(self.call("sync", ok=False)["errors"]))
        config.write_text(json.dumps(DEFAULT_CONFIG))
        for key, value in (("schema_version", "99"), ("state_key_mode", "absolute")):
            with closing(db.connect(self.database)) as conn:
                db.set_meta(conn, key, value)
            before = self.database.read_bytes()
            self.call("binder", "add", "Forest", ok=False)
            self.call("backup", "list", ok=False)
            self.assertEqual(self.database.read_bytes(), before)
            with closing(db.connect(self.database)) as conn:
                db.set_meta(conn, key, "3" if key == "schema_version" else "logical")

    def test_init_conflicts_and_empty_vault(self):
        for name in ("deck_lists.py", "vault", "01_x.txt"):
            path = self.repo/name
            if name == "vault":
                path.mkdir()
            else:
                path.write_text("original")
            self.call("init", "--force-overwrite", ok=False)
            self.assertTrue(path.exists())
            self.assertFalse(self.database.exists())
            path.rmdir() if path.is_dir() else path.unlink()
        ignore = self.repo/".gitignore"
        ignore.write_text("user\n")
        self.assertEqual(len(self.call("init")["data"]["gitignore_recommended"]), 4)
        self.assertEqual(ignore.read_text(), "user\n")
        self.assertEqual(json.loads((self.repo/CONFIG_NAME).read_text()), DEFAULT_CONFIG)
        self.assertTrue((self.repo/"vault/套牌").is_dir())
        self.assertEqual((self.repo/"deck_lists.py").read_text(), "DECK_REGISTRY = [\n]\n")
        self.assertEqual(self.call("sync", "--sync-tactics")["data"]["changed_files"], [])
        self.audit()
        before = self.database.read_bytes()
        self.call("init", ok=False)
        self.assertEqual(before, self.database.read_bytes())
        err = self.call("card", "lookup", "missing", ok=False)
        self.assertEqual(err["data"]["error_code"], "CARD_NOT_FOUND")

    def test_import_owner_friend_sources_and_canonical_txt(self):
        self.call("init")
        self.call("binder", "add", "Sol Ring", "--qty", "1")
        self.call("binder", "add", "Chrome Mox")
        for dry in ([], ["--dry-run"]):
            err = self.import_deck("--owner", *dry, ok=False)
            self.assertEqual(err["data"]["overlap"], ["Chrome Mox", "Sol Ring"])
        before = tree(self.repo)
        err = self.import_deck("--owner", "--default-source", "binder", ok=False)
        self.assertIn("可用 0", str(err["errors"]))
        self.assertEqual(tree(self.repo), before)
        overrides = self.base/"sources.json"
        overrides.write_text(json.dumps({"Sol Ring": "binder", "Chrome Mox": "binder", "Front": "in_transit"}))
        data = self.import_deck("--owner", "--source-json", overrides)["data"]
        self.assertEqual(data["commander_color_identity"], {"Front // Back": "UG"})
        self.assertEqual(data["deck_id"], "01")
        self.assertEqual((self.repo/"01_demo.txt").read_text(), "1 Chrome Mox\n97 Forest\n1 Sol Ring\n\n1 Front // Back\n")
        one = self.call("deck", "show", "01")["data"]
        self.assertEqual(one["deck"]["colors"], "")
        self.assertEqual(self.call("card", "lookup", "Sol Ring")["data"]["binder_items"], [])
        self.assertEqual(self.call("card", "lookup", "Sol Ring")["data"]["card"]["zh_name"], "")
        mox = self.call("card", "lookup", "Chrome Mox")["data"]
        self.assertEqual(mox["card"]["is_game_changer"], 1)
        front = self.call("card", "lookup", "Front")["data"]
        self.assertEqual([(r["qty"], r["target_deck_id"]) for r in front["in_transit_items"]], [(1, "01")])
        for extra in (["--default-source", "new"], ["--source-json", overrides], ["--owner"]):
            self.import_deck("--friend", "小李", *extra, ok=False)
        for name in ("本人", "  "):
            self.import_deck("--friend", name, ok=False)
        with closing(db.connect(self.database)) as conn:
            db.set_meta(conn, "binder_updated_date", "2000-01-01")
        self.call("sync")
        binder = self.repo/"vault/我的牌册.md"
        before_friend = binder.read_bytes()
        friend = self.import_deck("--friend", "小李", "--title", "牌友清单")["data"]
        self.assertEqual(friend["deck_id"], "02")
        self.assertEqual(binder.read_bytes(), before_friend)
        self.assertNotIn("牌友清单", (self.repo/"vault/我的牌册.md").read_text())
        self.assertIn("小李", (self.repo/"vault/套牌总览.md").read_text())
        self.assertTrue(all(s["physical_status"] == "untracked" for s in self.call("deck", "show", "02")["data"]["cards"]))
        self.assertFalse(self.call("card", "lookup", "Front")["data"]["owned"])
        for name, qty in (("Front", 1), ("Forest", 97), ("Sol Ring", 1), ("Chrome Mox", 1)):
            self.call("binder", "add", name, "--qty", qty)
        self.import_deck("--author", "本人", "--default-source", "binder")
        self.assertTrue(self.call("card", "lookup", "Front")["data"]["owned"])
        self.assertFalse(self.call("inventory", "search", "--scope", "binder")["data"])
        self.audit()

    def test_decks_only_and_link_warnings(self):
        self.call("init")
        self.import_deck("--owner", "--title", "测试 (森)")
        note = next((self.repo/"vault/套牌").glob("*.md")).read_text()
        self.assertIn('source_repo_file: "01_demo.txt"', note)
        self.assertIn("[01_demo.txt](../../01_demo.txt)", note)
        self.assertEqual(len(self.call("deck", "show", "1")["data"]["cards"]), 4)
        self.call("deck", "set-slot", "1", "Sol Ring", "--status", "in_transit", "--source", "in_transit")
        self.call("precon", "add", "Maybe", "--source", "预组 A")
        self.import_deck("--friend", "小王")
        self.assertEqual(self.call("card", "lookup", "Maybe")["data"]["precon_maybe_items"][0]["precon_sources"], "预组 A")
        ring = self.call("card", "lookup", "Sol Ring")["data"]
        self.assertEqual({r["physical_status"] for r in ring["deck_cards"]}, {"in_transit", "untracked"})
        self.assertEqual(ring["in_transit_items"][0]["target_deck_id"], "01")
        self.call("sync")
        self.audit()
        self.call("deck", "meta", "1", "--notes", "未整理 [[外部笔记]]")
        result = self.call("audit", "--check-projections")
        self.assertEqual(result["errors"], [])
        self.assertTrue(result["warnings"])

    def test_move_copy_rollback_and_crash_recovery(self):
        self.call("init")
        self.call("binder", "add", "Forest")
        backup = self.call("binder", "add", "Forest")["data"]["backup_id"]
        original = self.repo
        self.repo = self.base/"移动"
        original.rename(self.repo)
        self.audit()
        copy = self.base/"副本"
        shutil.copytree(self.repo, copy)
        copy_tree = tree(copy)
        self.call("rollback", backup, "--sync")
        self.assertEqual(tree(copy), copy_tree)
        self.assertEqual(self.call("card", "lookup", "Forest")["data"]["binder_items"][0]["qty"], 1)
        script = """import os, sys
from card_vault import cli, projections
orig = projections.atomic
def crash(path, data):
    orig(path, data)
    if path.name == '我的牌册.md':
        os._exit(73)
projections.atomic = crash
sys.exit(cli.main(sys.argv[1:]))
"""
        crashed = subprocess.run([sys.executable, "-B", "-c", script, "--repo-dir", str(self.repo),
                                  "--agent", "test", "--reason", "故障注入", "binder", "add", "Forest"], cwd=ROOT)
        self.assertEqual(crashed.returncode, 73)
        self.assertEqual(len(list(self.database.parent.glob("backups/*/pending"))), 1)
        next_root = self.base/"崩溃后移动"
        self.repo.rename(next_root)
        self.repo = next_root
        self.call("backup", "create")
        self.assertFalse(list(self.database.parent.glob("backups/*/pending")))
        self.audit()
        self.assertEqual(tree(copy), copy_tree)
        bad = self.database.parent/"backups"/"unrelated"
        bad.mkdir()
        (bad/"pending").touch()
        for manifest in (None, {"schema": 2, "vault_id": "other", "database_key": "self", "files": []}):
            if manifest:
                (bad/"manifest.json").write_text(json.dumps(manifest))
            self.assertIn("孤立 pending", str(self.call("binder", "add", "Forest", ok=False)["errors"]))
        self.assertEqual(self.call("card", "lookup", "Forest")["data"]["binder_items"][0]["qty"], 1)

    def test_logic_key_boundaries_and_collisions(self):
        self.call("init")
        p = Paths(self.database, self.repo/"vault", self.repo)
        with self.assertRaises(ValueError):
            projections.md_link(self.base/"outside.md", p.docs)
        with self.assertRaises(ValueError):
            projections.md_link(self.base/"outside.md", p.docs, p)
        (p.docs/"套牌"/"link").symlink_to(self.base)
        for key in ("docs:/tmp/x", "repo:../x", "docs:a\\b", "repo:a\x00b", "repo:C:/x",
                    "docs:套牌/link/x.md", "repo:vault/套牌/x.md"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                db.resolve_state_key(key, p)
        with closing(db.connect(self.database)) as conn:
            db.save_state(conn, p, p.repo/"a.txt", "sha", "")
            with self.assertRaises(ValueError):
                db.save_state(conn, p, p.repo/"A.txt", "sha", "")
            db.save_state(conn, p, p.repo/"e\u0301.txt", "sha", "")
            self.assertIn(p.repo/"é.txt", db.load_state(conn, p))

    def test_wal_busy_then_checkpoint(self):
        self.call("init")
        with closing(sqlite3.connect(self.database)) as reader:
            reader.execute("BEGIN")
            reader.execute("SELECT COUNT(*) FROM cards").fetchone()
            result = self.call("binder", "add", "Forest")
            self.assertIn("WAL_NOT_CHECKPOINTED", result["warnings"])
            self.assertGreater(Path(str(self.database)+"-wal").stat().st_size, 0)
            self.assertIn("WAL_NOT_CHECKPOINTED", str(self.call("checkpoint", ok=False)["errors"]))
        self.assertTrue(self.call("checkpoint")["data"]["checkpointed"])
        wal = Path(str(self.database)+"-wal")
        self.assertFalse(wal.exists() and wal.stat().st_size)
        self.audit()

    def test_schema_v2_to_v3_migration_readonly_and_rollback(self):
        self.call("init")
        self.import_deck("--owner", "--title", "测试 (森)")
        # Simulate a legacy schema v2 database on disk with the old column name and bootstrapped_at
        legacy_col = db.LEGACY_NOTE_COL
        with closing(db.connect(self.database)) as conn:
            conn.execute(f"ALTER TABLE decks RENAME COLUMN note_filename TO {legacy_col}")
            init_ts = db.meta(conn, "initialized_at")
            conn.execute("DELETE FROM meta WHERE key='initialized_at'")
            db.set_meta(conn, "bootstrapped_at", init_ts)
            db.set_meta(conn, "schema_version", "2")
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        disk_before = self.database.read_bytes()

        # Read-only commands must work via in-memory upgrade without touching disk bytes
        decks = self.call("deck", "list")["data"]
        self.assertEqual(len(decks), 1)
        self.assertIn("note_filename", decks[0])
        self.assertEqual(self.call("sync", "--check")["data"]["changed_files"], [])
        self.audit()
        self.assertEqual(self.database.read_bytes(), disk_before)

        # First write command upgrades disk DB to v3 with zero phantom deck updates in audit_log
        write_res = self.call("binder", "add", "Forest", "--qty", "1")
        tx_id = write_res["tx_id"]
        backup_id = write_res["data"]["backup_id"]
        with closing(db.connect(self.database)) as conn:
            self.assertEqual(db.meta(conn, "schema_version"), "3")
            self.assertTrue(db.meta(conn, "initialized_at"))
            cols = {r["name"] for r in db.rows(conn, "PRAGMA table_info(decks)")}
            self.assertIn("note_filename", cols)
            self.assertNotIn(legacy_col, cols)
            deck_logs = db.rows(conn, "SELECT * FROM audit_log WHERE tx_id=? AND entity_type='decks'", (tx_id,))
            self.assertEqual(deck_logs, [])

        # Rollback to the pre-upgrade v2 backup must map legacy column and re-ensure schema v3
        self.call("rollback", backup_id, "--sync")
        with closing(db.connect(self.database)) as conn:
            self.assertEqual(db.meta(conn, "schema_version"), "3")
            self.assertEqual(db.rows(conn, "SELECT note_filename FROM decks")[0]["note_filename"], "01 测试 (森).md")
        self.assertFalse(self.call("inventory", "search", "--scope", "binder")["data"])
        self.audit()

    def test_fetch_metadata_batches_and_lock_release(self):
        requests = []
        def reply(req, timeout):
            if req.data:
                names = [e["name"] for e in json.loads(req.data)["identifiers"]]
                requests.append(names)
                cards = [dict(name="First // Last" if n == "First" else n, type_line="Artifact",
                              color_identity=[]) for n in names if n != "First // Last"]
            else:
                self.assertIn("lang%3Azhs", req.full_url)
                cards = [{"lang": "zht", "name": "First // Last", "printed_name": "不可用"},
                         {"lang": "zhs", "name": "Test0", "printed_name": "简体牌名"}]
            return io.BytesIO(json.dumps({"data": cards}).encode())
        with patch.object(deck_input.urllib.request, "urlopen", reply), patch.object(deck_input.time, "sleep"):
            names = ["Test"+str(i) for i in range(75)] + ["First // Last"]
            result = deck_input.fetch_metadata(names)
            self.assertEqual(requests, [names[:75], names[75:], ["First"]])
            self.assertEqual(len(result["data"]), 76)
            self.assertEqual({r["name"]: r["zh_name"] for r in result["data"] if r["zh_name"]}, {"Test0": "简体牌名"})
        self.call("init")
        def fetch(names):
            self.assertEqual(set(names), {"Forest", "Chrome Mox", "Sol Ring", "Front"})
            # A real competing command must finish while the network request is outstanding.
            subprocess.run([sys.executable, "-B", str(ROOT/"mtg_cards.py"), "--repo-dir", str(self.repo),
                            "--agent", "test", "--reason", "并发补录", "catalog", "upsert", "Sol Ring",
                            "--category", "神器", "--color-identity", "G", "--zh-name", "已有译名"],
                           timeout=3, check=True, capture_output=True)
            return json.loads(self.metadata.read_text())
        with patch.object(deck_input, "fetch_metadata", fetch):
            data = self.call("deck", "import", "--deck-id", "auto", "--file", self.file, "--fetch-scryfall",
                      "--owner", "--commander", "Front")["data"]
            self.assertEqual(json.loads((self.repo/data["metadata_file"]).read_text()), data["metadata_snapshot"])
        ring = self.call("card", "lookup", "Sol Ring")["data"]["card"]
        self.assertEqual((ring["color_identity"], ring["zh_name"]), ("G", "已有译名"))

    def test_first_publication_failure_can_retry(self):
        real_replace = os.replace
        def fail(src, dest):
            if dest == self.database:
                raise PermissionError("模拟首次数据库发布失败")
            return real_replace(src, dest)
        with patch.object(os, "replace", fail):
            self.call("init", ok=False)
        for path in (self.database, self.repo/CONFIG_NAME, self.repo/"deck_lists.py", self.repo/"vault"):
            self.assertFalse(path.exists(), path)
        self.call("init")
        self.audit()

    def test_manifest_v2_and_safe_stale_deletion(self):
        self.call("init")
        self.import_deck("--owner")
        backup = self.call("deck", "meta", "01", "--notes", "新备注")["data"]["backup_id"]
        folder = self.database.parent/"backups"/backup
        manifest = json.loads((folder/"manifest.json").read_text())
        self.assertEqual(set(manifest), {"schema", "tx_id", "files", "database_key", "vault_id"})
        self.assertEqual((manifest["schema"], manifest["database_key"]), (2, "self"))
        with closing(db.connect(self.database)) as conn:
            self.assertEqual(manifest["vault_id"], db.meta(conn, "vault_id"))
            p = Paths(self.database, self.repo/"vault", self.repo)
            tracked = db.load_state(conn, p)
            self.assertIn(p.docs/"套牌", tracked)
            self.assertIn(self.repo/CONFIG_NAME, tracked)
            for entry in manifest["files"]:
                self.assertEqual(set(entry), {"key", "copy", "after"})
                self.assertEqual(tracked[db.resolve_state_key(entry["key"], p)], entry["after"])
            keep = self.repo/"keep.txt"
            keep.write_bytes(b"protected")
            db.save_state(conn, p, keep, projections.digest(keep.read_bytes()), "test")
            stale = self.repo/"09_old.txt"
            stale.write_bytes(b"old")
            db.save_state(conn, p, stale, projections.digest(stale.read_bytes()), "test")
        self.call("sync")
        self.assertEqual(keep.read_bytes(), b"protected")
        self.assertFalse(stale.exists())
        victim = self.base/"old.md"
        victim.write_text("outside")
        link = self.repo/"vault/套牌/stale.md"
        with closing(db.connect(self.database)) as conn:
            db.save_state(conn, p, link, projections.digest(victim.read_bytes()), "test")
        link.symlink_to(victim)
        self.call("sync", "--force-overwrite", ok=False)
        self.assertEqual(victim.read_text(), "outside")
        self.assertTrue(link.is_symlink())

    def test_batch_sources_and_dfc_existing_binder(self):
        self.call("init")
        self.call("binder", "add", "Front", "--qty", "2", "--zh-name", "本人译名")
        for flag in ("--owner", "--author"):
            args = [flag] if flag == "--owner" else [flag, "本人"]
            err = self.import_deck(*args, ok=False)
            self.assertEqual(err["data"]["overlap"], ["Front // Back"])
        self.import_deck("--owner", "--default-source", "in_transit")
        front = self.call("card", "lookup", "Front")["data"]
        self.assertEqual(front["card"]["en_name"], "Front // Back")
        self.assertEqual(front["card"]["zh_name"], "本人译名")
        self.assertEqual(front["binder_items"][0]["qty"], 2)
        forest = self.call("card", "lookup", "Forest")["data"]
        self.assertEqual(forest["in_transit_items"][0]["qty"], 97)
        self.import_deck("--owner", "--default-source", "proxy_new")
        self.assertEqual({r["physical_status"] for r in self.call("deck", "show", "2")["data"]["cards"]}, {"proxy"})
        for name, qty in (("Forest", 97), ("Sol Ring", 1), ("Chrome Mox", 1), ("Front", 1)):
            self.call("proxy", "add", name, "--qty", qty)
        self.import_deck("--owner", "--default-source", "idle_proxy")
        self.assertFalse(self.call("inventory", "search", "--scope", "proxy")["data"])
        self.audit()

    def test_audit_generated_and_free_text_links(self):
        self.call("init")
        self.import_deck("--owner")
        self.call("deck", "meta", "01", "--notes", "[[个人笔记]] 与 file:///private")
        normal = self.call("audit", "--check-projections")
        self.assertTrue(normal["warnings"])
        render = projections.deck_note
        def regress(*args):
            note, row = render(*args)
            return note.replace("[我的牌册](../我的牌册.md)", "[[我的牌册]]"), row
        with patch.object(projections, "deck_note", regress):
            self.call("sync")
            issues = self.call("audit", "--check-projections", ok=False)["errors"]
            self.assertTrue(any(r["code"] == "LEGACY_LINK" and r["field"].endswith(".navigation") for r in issues))

    def test_readonly_query_without_lock_file_and_reject_preinit_rollback(self):
        init_res = self.call("init")
        init_backup = init_res["data"]["backup_id"]
        lock_file = Path(str(self.database) + ".lock")
        if lock_file.exists():
            lock_file.unlink()
        self.assertEqual(self.call("status")["data"]["decks"], 0)
        self.assertEqual(self.call("deck", "list")["data"], [])
        self.assertFalse(lock_file.exists())
        err = self.call("rollback", init_backup, ok=False)
        self.assertIn("初始化前", str(err["errors"]))
        # Vault remains writable after rejected pre-init rollback
        self.call("binder", "add", "Forest")

    def test_schema_v3_collision_fail_closed_and_invariance(self):
        self.call("init")
        self.import_deck("--owner", "--title", "测试 (森)")
        valid_backup = self.call("binder", "add", "Forest")["data"]["backup_id"]

        # Authentic v3 with sqlite_sequence and sqlite_stat1 must remain valid.
        with closing(db.connect(self.database)) as conn:
            conn.execute("ANALYZE")
            conn.execute("PRAGMA journal_mode=DELETE")
        self.assertEqual(self.call("status")["data"]["decks"], 1)

        extra_ddl = (
            "CREATE TABLE card_printings (id INTEGER PRIMARY KEY, en_name TEXT NOT NULL)",
            "CREATE TABLE binder_printings (id INTEGER PRIMARY KEY, en_name TEXT NOT NULL)",
            "CREATE TABLE deck_card_printings (id INTEGER PRIMARY KEY, deck_id TEXT NOT NULL)",
        )
        expected_extra = ["binder_printings", "card_printings", "deck_card_printings"]
        wal = Path(str(self.database) + "-wal")
        backups_dir = self.database.parent / "backups"

        def assert_all_commands_fail_closed(expected_code, expected_extra_tables=None):
            disk_before = self.database.read_bytes()
            backups_before = sorted(p.name for p in backups_dir.iterdir())
            commands = (
                ("status",),
                ("deck", "list"),
                ("card", "lookup", "Forest"),
                ("audit",),
                ("sync", "--check"),
                ("binder", "add", "Forest"),
                ("binder", "add", "Forest", "--dry-run"),
                ("sync",),
                ("rollback", valid_backup),
                ("rollback", valid_backup, "--dry-run"),
            )
            for cmd in commands:
                res = self.call(*cmd, ok=False)
                self.assertEqual(res["data"]["error_code"], expected_code, (cmd, res))
                if expected_extra_tables is not None:
                    self.assertEqual(res["data"]["extra_tables"], expected_extra_tables, (cmd, res))
                    self.assertEqual(res["data"]["missing_tables"], [], (cmd, res))
            self.assertEqual(self.database.read_bytes(), disk_before)
            self.assertFalse(wal.exists())
            with closing(sqlite3.connect(self.database)) as raw:
                self.assertEqual(raw.execute("PRAGMA journal_mode").fetchone()[0].lower(), "delete")
            self.assertEqual(sorted(p.name for p in backups_dir.iterdir()), backups_before)

        # Case 1: Local fork v3 (schema_version=3 + legacy decks column + extra printings tables)
        with closing(db.connect(self.database)) as conn:
            conn.execute(f"ALTER TABLE decks RENAME COLUMN note_filename TO {db.LEGACY_NOTE_COL}")
            for ddl in extra_ddl:
                conn.execute(ddl)
            conn.execute("PRAGMA journal_mode=DELETE")
        assert_all_commands_fail_closed("SCHEMA_COLLISION", expected_extra)
        with closing(db.connect(":memory:")) as mem, closing(sqlite3.connect(self.database)) as src:
            src.backup(mem)
            with self.assertRaises(db.VaultError) as ctx:
                db.ensure_schema(mem)
            self.assertEqual(ctx.exception.code, "SCHEMA_COLLISION")
            self.assertIn(db.LEGACY_NOTE_COL, db._table_columns(mem, "decks"))

        # Case 2: Hybrid v3 (note_filename already renamed, extra printings tables still present)
        with closing(db.connect(self.database)) as conn:
            conn.execute(f"ALTER TABLE decks RENAME COLUMN {db.LEGACY_NOTE_COL} TO note_filename")
            conn.execute("PRAGMA journal_mode=DELETE")
        assert_all_commands_fail_closed("SCHEMA_COLLISION", expected_extra)

        # Case 3: Non-numeric local schema marker fails closed with UNSUPPORTED_SCHEMA
        with closing(db.connect(self.database)) as conn:
            db.set_meta(conn, "schema_version", "3-local")
            conn.execute("PRAGMA journal_mode=DELETE")
        assert_all_commands_fail_closed("UNSUPPORTED_SCHEMA")

        # Case 4: Healthy v3 DB refuses rollback from a colliding v3 backup snapshot
        with closing(db.connect(self.database)) as conn:
            db.set_meta(conn, "schema_version", "3")
            for table in expected_extra:
                conn.execute(f"DROP TABLE {table}")
            conn.execute("PRAGMA journal_mode=DELETE")
        self.assertEqual(self.call("status")["data"]["decks"], 1)
        bad_backup = backups_dir / ("99999999T000000Z_" + valid_backup.split("_", 1)[1])
        shutil.copytree(backups_dir / valid_backup, bad_backup)
        with closing(db.connect(bad_backup / "vault.sqlite3")) as saved_conn:
            saved_conn.execute(extra_ddl[0])
        err = self.call("rollback", bad_backup.name, ok=False)
        self.assertEqual(err["data"]["error_code"], "SCHEMA_COLLISION", err)
        self.assertEqual(err["data"]["extra_tables"], ["card_printings"], err)
        self.audit()
