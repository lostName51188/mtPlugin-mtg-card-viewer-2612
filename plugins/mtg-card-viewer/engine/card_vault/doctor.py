"""Read-only vault diagnostics.

`doctor` answers "why is this vault unusable" without touching it. It runs
before validate_database() so that an unsupported or colliding schema can be
explained instead of surfacing as a single opaque error.

Every check is independent and best-effort: one failing check never stops the
rest from reporting. Nothing is written to the vault, to its sidecar files or
to the backup directory. Content checks run on a throwaway copy; when the copy
cannot be opened through the normal path (for example a schema collision), a
plain byte copy is used so the structural mismatch can still be described.
"""
import platform
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

from . import db
from .config import ENGINE_VERSION, VaultError
from .invariants import validate_all

WARN_BACKUP_COUNT = 10
WARN_WAL_BYTES = 4 * 1024 * 1024
SIDECARS = ("-wal", "-shm", "-journal")


def _size(n):
    value = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GB"


def _stat(path):
    try:
        return path.stat()
    except OSError:
        return None


def _add(checks, cid, status, detail, hint=""):
    checks.append({"id": cid, "status": status, "detail": detail, "hint": hint})


def _open_copy(p, tmp):
    """Return (connection, note). The connection always points at a copy."""
    try:
        return db.read_connection(p, tmp), ""
    except VaultError as exc:
        note = f"{exc.code}: {exc}"
    except (ValueError, sqlite3.Error) as exc:
        note = str(exc)
    copy = Path(tmp) / "fallback.sqlite3"
    try:
        shutil.copyfile(p.db, copy)
    except OSError as exc:
        return None, f"{note}（复制失败：{exc}）" if note else str(exc)
    return db.connect(str(copy)), note


def _check_files(checks, p):
    main = _stat(p.db)
    if main is None:
        _add(checks, "vault_file", "FAIL", f"主库不存在：{p.db}", "用 init 命令或在对话中说「创建本地牌册」")
        return False
    _add(checks, "vault_file", "PASS", f"{_size(main.st_size)}  {p.db}")

    present = [(suffix, _stat(Path(str(p.db) + suffix))) for suffix in SIDECARS]
    present = [(suffix, st) for suffix, st in present if st is not None]
    if not present:
        _add(checks, "sidecar", "PASS", "无 -wal / -shm / -journal 残留")
    else:
        rendered = "，".join(f"{suffix} {_size(st.st_size)}" for suffix, st in present)
        big = [(suffix, st) for suffix, st in present if suffix == "-wal" and st.st_size > WARN_WAL_BYTES]
        if big:
            _add(checks, "sidecar", "WARN", f"存在较大的未合并 WAL：{rendered}",
                 "建议先执行 checkpoint；排查结果可能不含最新事务")
        else:
            _add(checks, "sidecar", "PASS", f"存在附属文件：{rendered}（大小正常）")

    backup = p.backups
    if not backup.is_dir():
        _add(checks, "backups", "PASS", "尚无备份目录（首次写操作后生成）")
        return True
    count = 0
    total = 0
    for entry in backup.iterdir():
        if not entry.is_dir():
            continue
        count += 1
        snapshot = entry / "vault.sqlite3"
        st = _stat(snapshot)
        total += st.st_size if st else 0
    if count > WARN_BACKUP_COUNT:
        _add(checks, "backups", "WARN", f"{count} 份 / {_size(total)}",
             f"每份约与主库等大，可用 backup prune --keep 5 清理")
    else:
        _add(checks, "backups", "PASS", f"{count} 份 / {_size(total)}")
    return True


def _check_schema(checks, conn):
    tables = {
        row["name"]
        for row in db.rows(
            conn,
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
        )
    }
    raw = db.meta(conn, "schema_version") or "1"
    _add(checks, "schema_version", "PASS" if raw in db.SUPPORTED_SCHEMA_VERSIONS else "FAIL",
         f"schema_version = {raw!r}",
         "" if raw in db.SUPPORTED_SCHEMA_VERSIONS else "本插件只认 " + "/".join(db.SUPPORTED_SCHEMA_VERSIONS) + "；非整数标记需迁移后再用")

    extra = sorted(tables - db.V3_TABLES)
    missing = sorted(db.V3_TABLES - tables)
    if extra or missing:
        _add(checks, "schema_tables", "FAIL",
             f"多出 {extra or '无'}，缺少 {missing or '无'}",
             "表集合与 v3 不一致；可能是另一条分支写入的库")
    else:
        _add(checks, "schema_tables", "PASS", f"{len(tables)} 张表与 v3 一致")

    if "decks" in tables:
        columns = {row["name"] for row in db.rows(conn, "PRAGMA table_info(decks)")}
        legacy = db.LEGACY_NOTE_COL in columns
        if legacy or "note_filename" not in columns:
            _add(checks, "decks_columns", "FAIL",
                 "decks 仍使用旧列名" if legacy else "decks 缺少 note_filename",
                 "结构指纹与 v3 不符，读写都应被拒绝")
        else:
            _add(checks, "decks_columns", "PASS", "decks 列名符合 v3")

    if raw != db.SCHEMA_VERSION:
        # assert_schema_lineage 只在版本号正好是 v3 时才比对指纹，其它版本直接放行。
        # 把这种「跳过」显示成 PASS 会误导判断，所以单独标 SKIP。
        _add(checks, "schema_lineage", "SKIP",
             f"schema_version={raw!r}，指纹校验只适用于 v3",
             "先确认版本号，再判断结构是否可信")
    else:
        try:
            db.assert_schema_lineage(conn)
            _add(checks, "schema_lineage", "PASS", "结构指纹校验通过")
        except VaultError as exc:
            _add(checks, "schema_lineage", "FAIL", f"{exc.code}：{exc}",
                 "先整库备份，再确认该库属于哪条线，不要直接写入")
        except (ValueError, sqlite3.Error) as exc:
            _add(checks, "schema_lineage", "FAIL", str(exc))


def _check_data(checks, conn):
    try:
        result = [row["integrity_check"] for row in db.rows(conn, "PRAGMA integrity_check")]
        bad = [line for line in result if line != "ok"]
        if bad:
            _add(checks, "integrity", "FAIL", "；".join(bad[:3]), "库文件已损坏，用备份恢复")
        else:
            _add(checks, "integrity", "PASS", "integrity_check = ok")
    except sqlite3.Error as exc:
        _add(checks, "integrity", "FAIL", str(exc))

    try:
        violations = db.rows(conn, "PRAGMA foreign_key_check")
        if violations:
            sample = "，".join(f"{row['table']}(rowid {row['rowid']})" for row in violations[:3])
            _add(checks, "foreign_keys", "FAIL", f"{len(violations)} 处外键违反：{sample}",
                 "外键指向的行不存在；不要在该库上继续写入")
        else:
            _add(checks, "foreign_keys", "PASS", "foreign_key_check 无违反")
    except sqlite3.Error as exc:
        _add(checks, "foreign_keys", "FAIL", str(exc))

    try:
        issues = validate_all(conn)
    except Exception as exc:  # noqa: BLE001 - 诊断命令必须继续报告其余项
        _add(checks, "invariants", "FAIL", f"不变量检查无法完成：{exc}")
        return
    if issues:
        codes = sorted({str(issue.get("code", "?")) for issue in issues})
        _add(checks, "invariants", "FAIL", f"{len(issues)} 条：{'、'.join(codes[:5])}",
             "详见 audit 命令的输出")
    else:
        _add(checks, "invariants", "PASS", "全部不变量通过")


def _check_identity(checks, conn):
    stored = db.meta(conn, "engine_version")
    if not stored:
        _add(checks, "engine_version", "WARN", "库内未记录 engine_version",
             "旧库常见；下次写操作会补记")
        return
    if str(stored) == str(ENGINE_VERSION):
        _add(checks, "engine_version", "PASS", f"库内 engine_version = {stored}")
    else:
        _add(checks, "engine_version", "WARN",
             f"库内 engine_version = {stored}，当前引擎 {ENGINE_VERSION}",
             "库由不同版本的引擎写入；确认是否需要同步投影")


def _render(checks, header):
    counts = {"PASS": 0, "WARN": 0, "FAIL": 0, "SKIP": 0}
    for check in checks:
        counts[check["status"]] = counts.get(check["status"], 0) + 1
    lines = [header, ""]
    for check in checks:
        lines.append(f"  {check['status']:<5}{check['id']:<20}{check['detail']}")
        if check["hint"]:
            lines.append(f"        {'':<20}-> {check['hint']}")
    lines.append("")
    lines.append(f"  PASS {counts['PASS']}   WARN {counts['WARN']}   SKIP {counts['SKIP']}   FAIL {counts['FAIL']}")
    if counts["FAIL"]:
        lines.append("  存在 FAIL，请先处理再继续。")
    return "\n".join(lines), counts


def diagnose(p):
    """Return the structured result consumed by the CLI."""
    checks = []
    _add(checks, "platform", "PASS",
         f"{platform.system()} {platform.release()} / Python {sys.version.split()[0]}")
    _add(checks, "engine", "PASS", f"引擎版本 {ENGINE_VERSION}")
    if sys.version_info < (3, 10):
        _add(checks, "python", "FAIL", f"Python {sys.version.split()[0]} 低于 3.10",
             "设置 MTG_PYTHON 指向 3.10+ 解释器")
    else:
        _add(checks, "python", "PASS", f"Python {sys.version.split()[0]}")

    header = "MTG 牌册诊断（只读）"
    if p is None:
        _add(checks, "project", "FAIL", "未找到项目配置",
             "在牌册目录内运行，或用 --repo-dir 指定")
        text, counts = _render(checks, header)
        return {
            "report": text,
            "checks": checks,
            "counts": counts,
            "errors": [c["detail"] for c in checks if c["status"] == "FAIL"],
        }

    _add(checks, "project", "PASS", f"repo = {p.repo}")
    opened = _check_files(checks, p)
    header = f"{header}\n  repo = {p.repo}\n  db   = {p.db}"

    if not opened:
        text, counts = _render(checks, header)
        return {
            "report": text,
            "checks": checks,
            "counts": counts,
            "errors": [c["detail"] for c in checks if c["status"] == "FAIL"],
        }

    with tempfile.TemporaryDirectory(prefix="mtg-doctor-") as tmp:
        conn, note = _open_copy(p, tmp)
        if conn is None:
            _add(checks, "schema_version", "FAIL", f"库无法打开：{note}")
        else:
            try:
                if note:
                    _add(checks, "read_path", "WARN", f"常规只读路径被拒绝：{note}",
                         "已改用字节副本继续诊断，结果不含 WAL 中的最新事务")
                _check_schema(checks, conn)
                _check_data(checks, conn)
                _check_identity(checks, conn)
            finally:
                conn.close()

    text, counts = _render(checks, header)
    return {
        "report": text,
        "checks": checks,
        "counts": counts,
        "errors": [c["detail"] for c in checks if c["status"] == "FAIL"],
    }
