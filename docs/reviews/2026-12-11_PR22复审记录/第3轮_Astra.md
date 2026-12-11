## 审查头

- HEAD：`93ea46aec3957075012899573c89402b01ebe091`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：`2026-12-11T04:36:12Z`（20:36:12 PST〔12-10〕／12:36:12 CST〔12-11〕）

## 总体裁决

**FAIL**

两轮复审列出的具体场景均已闭合。另有一条 `NEW-P1-2` 漏径：有迁移 `pending` 时，`schema migrate --apply` 会在拒绝撞号库之前改写主库并删除 WAL。该入口在基线中已经存在，本次修复仍未覆盖。

- **第一轮六项。** ① 快路整条命令共用一个读事务。② 未持共享锁时走副本，复制期间补拿到锁会重新复制。③ 普通写入提交后，checkpoint 或切换模式异常均保留成功回执、事务号和警告。④ 迁移提交后发生 checkpoint 异常也保留成功回执，可重跑收尾。⑤ 迁移还原说明要求整组移开主库、`-journal`、`-wal`、`-shm`。⑥ 提交库文件前明确要求检查 `-journal` 和 `-wal` 均不存在。
- **第二轮三项。** ① 灾备说明要求停写并等待在途写命令结束，取得 `checkpointed: true`，直到复制或 `git add` 全部完成才恢复写入。② WAL 合并成功即清除迁移 `pending`，即使只读连接随后阻止切换 `DELETE`，重跑仍能识别迁移已完成。③ 显式 `checkpoint` 在写锁内处理非热日志并复查文件，清理未生效时返回失败并列出残留路径。
- **只读与快照。** 测试覆盖了快路免复制、未合并 WAL、进程中断留下的热日志，以及首次写入与缺锁读取并发。热日志用例读到回滚后的牌面值，源文件树逐字节不变。另用同一测试库分别运行现有 JS `VaultClient.refresh()` 和 Python `viewer snapshot`，17 张牌、2 副套牌的完整输出及顺序一致。当前面板仍调用三次引擎，符合设计 v2 将面板接入另行交付的分工。
- **范围与实测。** 已执行指定的 `git rev-parse HEAD`、`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d`、`git diff --stat 3c05d669b17b7fccb3275675efdb4278d3f6352d HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。merge-base 等于上述完整基线，差异共 **35 个文件，新增 1698 行、删除 138 行**。逐文件核对了 `cli.py`、`db.py`、`migrate.py`、`queries.py`、两份 Python 测试、架构与技能说明，并对照了设计 v2、Carbon 和 PR 16/17 记录。两份最终 Sol 报告的 SHA-256 均与回执相符。同一 HEAD 的临时检出中，`npm run test:py` 通过 148 项，`npm run test:js` 通过 210 项，`npm run validate` 扫描 119 个文件、零违规。原工作树审查前后均干净，未访问真实牌册。

## P0/P1 findings

**1**

1. **P1 · `plugins/mtg-card-viewer/engine/card_vault/migrate.py:355`** — 检测到迁移 `pending` 后，恢复分支先以读写方式打开原库，再检查 schema 谱系和 `vault_id`。在无并发写入的临时 v3 撞号库上，`schema status` 返回 `SCHEMA_COLLISION` 后所有文件保持原样；同一现场执行 `schema migrate --apply` 也返回 `SCHEMA_COLLISION`，但主库由 94,208 字节变为 98,304 字节，12,392 字节的 `-wal` 和 `-shm` 均被删除。另用引擎中断实际产生的 `pending` 与另一份引擎写入的 WAL 库复核，返回“迁移 pending 清单与当前库不匹配”后，主库哈希也改变，53,592 字节的 WAL 消失。建议在现有写锁内先从私有副本验证谱系和 `pending.vault_id`，通过后才以读写方式打开原库执行恢复。回归测试应对两种拒绝结果分别断言主库、附属文件及 `pending` 的字节保持不变。

## P2/P3 backlog

- **P2 · `docs/ARCHITECTURE.md:88`、`plugins/mtg-card-viewer/skills/mtg-project-vault/SKILL.md:31`** — 新灾备步骤统一要求复制前取得 `checkpointed: true`。实测官方 v3 测试库可以执行 `schema status`，但 `checkpoint` 返回 `SCHEMA_MIGRATION_REQUIRED`。应说明未迁移旧库适用的备份步骤，避免用户为取得迁移前备份而先执行迁移。
- **P3 · `docs/reviews/2026-12-11_设计修改方案.md:68`** — 设计仍写着 `DELETE` 库执行 `checkpoint` 直接返回成功。当前实现会处理残留日志，清理失败时返回 `WAL_NOT_CHECKPOINTED`。建议把“直接返回成功”限定为已确认无 `-journal`、无 `-wal` 的干净库。