## 审查头

- HEAD：`600d57188509ae8c0e75fedc15eb979b379c8f14`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:58:14Z

## 总体裁决

**PASS**

逐文件审完基线到 HEAD 的 39 个文件，覆盖 `db.py`、`cli.py`、`migrate.py`、`projections.py`、`queries.py`、忽略与校验规则、Python 和 JavaScript 测试，以及架构、设计 v2、Carbon 审核和 PR 16/17 复审记录。快路径须持共享锁，以 `mode=ro` 在单一读事务内查询。缺锁时走副本，复制后补拿锁则重新复制。热回滚日志只在副本上恢复，WAL 和热日志测试均验证了原库及附属文件字节不变。写入提交后的 checkpoint 或模式切换异常保留成功回执和 `WAL_NOT_CHECKPOINTED`。显式 `checkpoint` 在写锁内处理并复核残留日志，迁移在 checkpoint 成功后即清除 `pending`，即使只读连接仍阻止切回 `DELETE`。迁移重试先在私有副本预检，在读写打开原库前复核配置、待恢复文件和已登记投影，并在逐个覆盖前再核对。故障注入确认拒绝时保留主库、日志和投影字节。缺失的已登记空套牌目录已可正常重试，后续校验的误报见下。灾备文档已补齐停写至拷贝或 `git add` 完成、检查日志、整组移开主库和附属文件，以及旧 schema 的备份说明。三方比对确认 `2879866` 唯一冲突是 `test_project_mode.py` 的导入行，合并结果保留两侧导入。Scryfall 限流、面板预热自愈及 Node 20 的五项 MCP 生命周期测试通过。另用临时牌册对比真实 `viewer snapshot` 与现行 JS `loadDictionary`，5 张牌和 2 套牌的结果一致。面板切换快照留在后续 PR。实际执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出列于审查头，时间对应 21:58:14 PST（12-10）／13:58:14 CST（12-11）。`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 返回基线本身，同范围 `git diff --stat` 显示 39 个文件、新增 1946 行、删除 168 行，`git diff --check` 通过。隔离副本中 `npm run test:py` 通过 164 项，Python 3.10 迁移专项通过 20 项，Node 20.20.1 下 `npm run test:js` 通过 255 项，`npm run validate` 扫描 120 个文件、0 违规。原检出审查前后均干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** `plugins/mtg-card-viewer/engine/card_vault/projections.py:433`。迁移重试和投影校验对 Git 未保留的空目录采用不同判据。用仓库的迁移中断夹具复测，移除空的 `vault/套牌` 后，重试成功升至 v5 并清除 `pending`，但 `audit --check-projections` 和 `sync --check` 仍对该目录返回 `EXTERNAL_DRIFT`。重建空目录后审计通过。建议让投影校验沿用迁移预检对缺失登记目录的判定，并在现有重试测试中补验迁移后的投影审计。