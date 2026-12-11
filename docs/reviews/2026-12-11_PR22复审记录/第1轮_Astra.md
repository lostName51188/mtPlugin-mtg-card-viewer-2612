## 审查头

- HEAD：`d1b0cb9afbe968bc604b38222733391e1c24b0ab`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：2026-12-11T04:09:04Z（20:09:04 PST〔12-10〕／12:09:04 CST〔12-11〕）

## 总体裁决

**FAIL**

`git rev-parse HEAD` 实得审查头所列提交，`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d` 返回指定基线。`git diff --stat 3c05d669b17b7fccb3275675efdb4278d3f6352d HEAD` 实得 **35 个文件，新增 1461 行，删除 131 行**。审查时间取自 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。已逐文件核对 `cli.py`、`db.py`、`migrate.py`、`queries.py`、两份 Python 测试，以及架构、技能、设计与审核记录。PR 16/17 最终 Sol 报告的 SHA-256 均与回执相符。在同一 HEAD 的隔离检出中，`npm run test:py` 通过 138/138，`npm run test:js` 通过 210/210，`npm run validate` 扫描 119 个文件、0 违规。现有测试确实覆盖静止热日志的副本恢复、复制后补锁重拷和普通 WAL 忙锁警告。另用含 4 张牌、1 副套牌的临时库，将 `viewer snapshot` 与真实 JS `loadDictionary()` 逐字段比较，结果一致。面板仍调用三次引擎，符合设计中另一个 PR 接入快照的分工。以下六项均有隔离复现；其中 checkpoint 异常使用故障注入。原工作树审查前后均干净，未提交，未访问真实牌册。

## P0/P1 findings

**6**

1. **P1 · `plugins/mtg-card-viewer/engine/card_vault/db.py:729` — 一次查牌能返回两个提交版本的库存。** 刚克隆的 DELETE 库缺少 `.lock` 时，快路直接返回自动提交连接。`card lookup` 分多条 SQL 读取卡本汇总和明细。实测在两条查询之间让另一个进程正常执行 `binder add Forest`，同一成功回执返回 `binder_items.qty=1`、`binder_entries` 合计 `2`。写后重新查询，两者均为 `2`。建议在快路首次读取前开启覆盖整个读命令的事务，将 `viewer snapshot` 自己的 `BEGIN` 一并收拢，并用这个双进程场景验证汇总和明细始终一致。

2. **P1 · `plugins/mtg-card-viewer/engine/card_vault/db.py:718` — 快路判定后模式可以变为 WAL，导致只读命令在原库旁创建文件。** 实测从无 `.lock` 的 DELETE 库开始，在新引擎判定快路后、打开原库前，让指定基线的旧引擎完成一次 `binder add`。旧进程退出时原库旁没有 `-wal`、`-shm`，新引擎的 `status` 成功退出后，两者都出现了。建议仅在已持有共享应用锁且复核模式后直开原库；缺锁时使用私有副本，并保留复制后补锁重拷。回归测试应覆盖旧引擎退出至新读命令退出之间的目录变化。

3. **P1 · `plugins/mtg-card-viewer/engine/card_vault/db.py:696` — 慢路能返回从未提交的牌面数据。** 触发条件是另一个 SQLite 写连接没有获取应用 `.lock`。实测让独立进程在 DELETE 事务中把牌名字段从“旧”改为“新”，脏页已刷入主库；读进程复制完主库后，写进程回滚并移除了 `-journal`。`card lookup` 随后从副本成功读出“新”，原库回读仍为“旧”。已有热日志测试使用已经退出的写进程，未覆盖复制过程中日志消失。建议让慢路在可验证的稳定文件状态下复制主库与日志；发现源文件或日志在复制期间变化时，丢弃整份副本重试，无法取得一致副本时返回忙状态。

4. **P1 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:539`、`plugins/mtg-card-viewer/engine/card_vault/migrate.py:231` — checkpoint 抛异常会把已提交的操作报成失败。** 两条路径都处理了 SQLite 返回的 busy 标志，但 checkpoint 本身抛出的异常会进入外层失败处理。在提交后的 checkpoint 注入 `sqlite3.OperationalError("disk I/O error")`，`binder add` 返回 `ok=false`、`tx_id=null`、无警告，回读数量已经是 `1`；迁移同样报失败，磁盘 schema 已经是 `5`。按失败回执重试加牌会重复计数。建议在提交边界之后保留原事务号和成功结果，附 `WAL_NOT_CHECKPOINTED` 及底层错误；迁移保留待恢复记录，首次建库仍沿用发布前校验。

5. **P1 · `docs/ARCHITECTURE.md:87`、`plugins/mtg-card-viewer/skills/mtg-project-vault/SKILL.md:31` — 写进程崩溃时不会发出警告，按新说明提交主库会产生损坏的灾备。** 实测在 DELETE 写事务刷出脏页后终止进程，留下有效热日志。按说明忽略 `-journal`，仅复制主库模拟另一台机器收到的数据库，SQLite 查询即报 `database disk image is malformed`。建议提交前在停止写入的条件下核实主库可独立打开；存在热日志或未合并 WAL 时，先完成受控恢复，或使用 SQLite 一致性备份，并独立打开待归档副本校验。

6. **P1 · `plugins/mtg-card-viewer/engine/card_vault/migrate.py:169`、`docs/ARCHITECTURE.md:116` — 迁移恢复步骤会把旧热日志留给刚还原的备份。** 实测取得 v3→v5 迁移前备份，再让 v5 库的一次写入中断。按 `restore_steps` 覆盖主库后，文件起初与已核验 SHA-256 的备份逐字节相等；首次读写打开时，SQLite 将残留的 v5 热日志回放到 v3 备份上，随即报 `database disk image is malformed`，恢复文件的字节也已改变。建议在停止所有连接后，将待替换主库及其 `-journal`、`-wal`、`-shm` 整组移开保存，再放入已校验备份，并回读 schema 和完整性检查结果。

## P2/P3 backlog

- **P2 · `tests/engine/test_project_mode.py:1717`** — 快照测试覆盖了持有提示优先级、零数量、未持有槽位及牌友与本人槽位重叠，但预期值手写在 Python 中。建议面板接入时加入同一夹具上的 JS/Python 对照，并断言一次刷新只调用一次引擎。
- **P3 · `docs/ARCHITECTURE.md:117`** — 手工恢复示例写的是 `pre-v4-<ts>`，本次迁移实际生成 `pre-v5-<ts>`。建议直接引用回执中的 `backup_path` 和同时间戳配置文件。