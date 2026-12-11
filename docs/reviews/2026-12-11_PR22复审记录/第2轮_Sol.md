## 审查头

- HEAD：`4f72bae73355cf98baa5d23eabb9a69a71ddd072`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：2026-12-11T04:21:05Z

## 总体裁决

**FAIL**

逐文件审完 `cli.py`、`db.py`、`migrate.py`、`queries.py`、两份引擎测试及其余文档改动，并对照 `vault_client.mjs`。已执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，结果见审查头，对应 `20:21:05 PST（12-10）／12:21:05 CST（12-11）`。`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d` 返回指定基线，同范围 `git diff --stat` 显示 35 个文件、增加 1609 行、删除 138 行。上一轮六项中，快路单读事务、持共享锁才直开、普通写入提交后保留成功回执、还原时整组移开主库及日志，均已闭合。迁移首次回执已保留成功，但重跑仍会误报阻塞。提交前检查两类日志已写入文档，但检查与拷贝之间仍有竞态，显式 `checkpoint` 也可能留下日志。隔离副本中 `npm run test:py` 通过 145 项，`npm run test:js` 通过 210 项，`npm run validate` 扫描 119 个文件、零违规。实测快路读完前写进程等待共享锁释放，旧 WAL 与热日志走副本时原库字节不变。常规写入仍先在副本做谱系和库校验。另用同一临时牌册实跑新快照与现有 JS 字典，17 张牌和 2 副套牌逐项一致。设计把面板接线列为后续交付，本 HEAD 的面板仍发三次引擎调用。Carbon 与 PR 16/17 记录按各自历史提交核对。原检出保持干净，未接触真实牌册，未提交。

## P0/P1 findings

**3**

1. **P1** · [docs/ARCHITECTURE.md:88](docs/ARCHITECTURE.md:88) · 检查日志是否存在，无法保证随后的裸拷贝来自同一事务。实测拷贝主库前半段后，让合法的 `catalog sync-colors` 提交 1000 张牌的标识色更新，再拷贝后半段。拷贝前后均无 `-journal` 或 `-wal`，副本也通过 `PRAGMA integrity_check`，却混入了 488 条旧值和 512 条新值。提交或拷贝前应暂停写入并等正在运行的写入退出，或从持应用锁的 SQLite 一致性快照取库文件。
2. **P1** · [migrate.py:233](plugins/mtg-card-viewer/engine/card_vault/migrate.py:233) · 切换 `DELETE` 抛异常时，会跳过已完成 checkpoint 后的 `pending` 清理。实测仅保留一个旧 WAL 库的只读连接，且该连接没有活动事务。首次迁移成功，schema 已是 v5，`-wal` 为 0 字节。原连接仍开着时重跑 `schema migrate --apply`，却退出 1 并报「仍在等待 WAL checkpoint」。应在确认 checkpoint 成功后清理迁移 `pending`，单独记录模式切换警告，并覆盖只读连接阻止切换的重跑场景。
3. **P1** · [cli.py:519](plugins/mtg-card-viewer/engine/card_vault/cli.py:519) · `DELETE` 分支可在日志仍存在时返回 `checkpointed: true`。实测在合法 `binder add` 已修改事务页、尚未提交时强退，留下 4616 字节的非热 `-journal`。连续两次执行 `checkpoint` 均返回成功，日志仍在，文档要求的提交前检查无法通过。应在写锁内核实日志清理结果。若日志仍在，走可验证的 SQLite 清理流程，或明确返回尚未清理及处置方式。

## P2/P3 backlog

- **P2** · 设计 v2 第 67 行仍写成仅收到 `WAL_NOT_CHECKPOINTED` 时运行 `checkpoint`。应与架构和技能文档统一，覆盖进程强退后没有回执、磁盘仍留日志的情况。
- **P3** · `git diff --check` 退出 2，仅报告 `PR16_第10轮_Astra.md` 第 11、12 行的 Markdown 行尾空格。