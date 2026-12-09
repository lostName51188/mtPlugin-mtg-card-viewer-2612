# 架构与项目牌册引擎说明

## 整体架构

本插件由三层组成，全部封装在 `plugins/mtg-card-viewer/` 运行时目录内：

1. **MCP 服务与本地面板（`server/` + `core/`，Node.js 20+）**：
   - `server/mcp_server.mjs` 通过 stdio 向 WorkBuddy 暴露 6 个只读/聚焦工具（`mtg_vault_status`、`mtg_lookup_card`、`mtg_get_rulings`、`mtg_open_viewer`、`mtg_vault_search`、`mtg_vault_refresh`），启动时从 `.codebuddy-plugin/plugin.json` 动态读取版本号。
   - `server/http_server.mjs` 仅在 `127.0.0.1` 监听本地端口，提供查牌面板静态资源、REST API 及 `GET /api/events` SSE 推送，使对话中的所有查牌链接复用同一个右侧预览标签页并在切牌时原地聚焦。
   - `core/scryfall_client.mjs` 与 `core/cache_store.mjs` 负责 Scryfall 卡面/官方裁定拉取与本地持久化缓存；`core/translator.mjs` 仅负责可选的官方裁定 AI 简体中文翻译（卡面文字直接显示官方印刷中文或英文 Oracle）。
2. **WorkBuddy 技能层（`skills/`）**：
   - `skills/mtg-card-viewer/SKILL.md`：规范工作区确认、默认正文牌名加链、单标签页原地聚焦与查牌体验。
   - `skills/mtg-project-vault/SKILL.md`：规范本地建册、本人/牌友套牌录入、卡本重叠确认、换牌与库存查询（改名避开外部同名牌册技能冲突）。
3. **项目内牌册引擎（`engine/`，Python 3.10+ + SQLite >= 3.25）**：
   - 入口为 `engine/mtg_cards.py`（CLI `prog="mtg-vault-cli"`），以项目根目录 `.mtg-vault.json` 与 `.mtg-vault/vault.sqlite3` 为唯一事实源。
   - 使用逻辑状态键（`docs:...` / `repo:...`）追踪已生成投影，防止路径移动或外部手动修改导致静默覆盖（`EXTERNAL_DRIFT`）。

## 项目内生成文件约定

在用户确认的项目根目录执行 `init` 后，引擎管理以下文件：

- `.mtg-vault.json`：项目配置（`schema: "mtg-vault.config.v1"`, `mode: "project"`, `engine_min_version: "3"`）。
- `.mtg-vault/vault.sqlite3`：权威 SQLite 数据库（Schema v3，`decks.note_filename`）。
- `.mtg-vault/backups/`：本机写前快照目录（最多保留最近 50 份，建议 `.gitignore`，仅承担本机撤销 `rollback`）。
- `vault/我的牌册.md`、`vault/套牌总览.md`、`vault/套牌/*.md`：标准 Markdown 只读投影。
- `NN_*.txt` 与 `deck_lists.py`（`DECK_REGISTRY`）：面向套牌文本交换与可选 Commander Spellbook 战术同步的机器生成牌表及登记表。

## 灾备与撤销分工

- **跨机器与完整灾备**：将 `.mtg-vault.json`、`.mtg-vault/vault.sqlite3`、`vault/` 与套牌 `.txt` 提交进项目的 Git 仓库（写入前先 `git pull`，提交前确认 `checkpoint` 清理 `-wal`）。
- **本机误操作撤销**：使用 `backup list` 与 `rollback <backup_id> --sync` 从 `.mtg-vault/backups/` 还原。

## Schema 演进与兼容性（v3）

- `SCHEMA_VERSION = "3"`、`ENGINE_VERSION = 3`：将历史表列升级为 `decks.note_filename`，并记录 `initialized_at`。
- 写命令在 `BEGIN IMMEDIATE` 事务内、对旧库先完成 `before` 快照与预写备份后幂等执行 `ensure_schema()`，并在 `restore()` 还原旧版备份时通过 `LEGACY_COLUMN_ALIASES` 自动做列名映射且重跑 `ensure_schema()`。
- 只读命令遇到未升级的 v1/v2 库时自动在内存副本完成迁移，不触碰磁盘。
- 历史 `deck_layout_mode` 枚举值保留以保证既有数据兼容，后续版本可平滑演进。
