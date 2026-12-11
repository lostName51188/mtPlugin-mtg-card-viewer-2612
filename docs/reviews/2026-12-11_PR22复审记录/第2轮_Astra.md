## 审查头

- HEAD：`4f72bae73355cf98baa5d23eabb9a69a71ddd072`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：2026-12-11T04:20:44Z（20:20:44 PST（12-10）／12:20:44 CST（12-11））

## 总体裁决

**FAIL**

上一轮六项中，五项闭合：① 快路径的一条命令共用一个读事务；② 未持共享锁时只读副本，复制期间取得锁后会重新复制；③ 普通写入提交后，checkpoint 或切换 DELETE 异常保留成功结果、事务号和警告；④ schema 迁移提交后遇到 checkpoint 异常也保留成功回执，可续跑；⑤ 迁移还原步骤先停用牌库，再整组移开主库及 `-journal`、`-wal`、`-shm`。第⑥项已补上提交前的日志检查，但仍可按现有说明复制出损坏的数据库。逐文件审阅了 `cli.py`、`db.py`、`migrate.py`、`queries.py`、两份 Python 测试及配套文档。热日志测试验证了副本回滚后能读到已提交值，源文件逐字节不变。另用带 12,392 字节未合并 WAL 的冲突库实测，查询、写入预检和迁移均返回 `SCHEMA_COLLISION`，项目文件逐字节不变。`viewer snapshot` 的提示优先级、本人及牌友槽位例外、GC 标记和套牌清单与原 JS 一致；按设计第 43 行的拆分，面板改用一次调用留在后续 PR。已执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出见审查头。`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d` 返回指定基线，`git diff --stat 3c05d669b17b7fccb3275675efdb4278d3f6352d HEAD` 返回 35 个文件、增加 1,609 行、删除 138 行。在隔离检出中，`npm run test:py` 通过 145 项，`npm run test:js` 通过 210 项，`npm run validate` 扫描 119 个文件、0 违规。原工作树审查前后均干净，未提交。

## P0/P1 findings

**1**

1. **P1 — 提交或复制主库期间仍可混入两个事务版本。** `docs/ARCHITECTURE.md:88`、`plugins/mtg-card-viewer/skills/mtg-project-vault/SKILL.md:31` 只要求开始前检查 `-journal` 和 `-wal`。实测在临时牌库复制完前 11 页后，通过正常引擎执行 `binder add Forest`，成功后继续复制剩余页。复制前后均无日志文件，源库的 `integrity_check` 均为 `ok`。副本中同一张牌的库存汇总为 1、格位明细为 2，`integrity_check` 报 `database disk image is malformed`。唯一写入者是持应用锁的本引擎。建议两处说明都明确：先暂停该项目的引擎写入，待已有写命令退出，再检查日志，并保持暂停直到数据库、配置和投影全部复制或完成 `git add`。这项修复可直接落在操作说明中。

## P2/P3 backlog

- **P2 — 显式 `checkpoint` 可报告成功，但残留日志仍使用户无法按文档完成备份。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:522`。实测在 `binder add` 替换投影前中断，留下 49,760 字节、头部全零的 `-journal`。连续两次执行 `checkpoint` 都返回 `checkpointed: true`，日志仍在；随后一次正常引擎写入才将其清除。建议命令在返回前检查附属文件，把仍存在的文件和可执行的恢复步骤写入回执，并补测这个中断点。
- **P3 — 设计稿保留了旧的 checkpoint 条件。** `docs/reviews/2026-12-11_设计修改方案.md:67` 写着只有收到 `WAL_NOT_CHECKPOINTED` 才需执行 `checkpoint`。进程中断时可能没有回执，当前技能说明也要求发现日志时处理。建议同步这句话。Carbon 和 PR 16/17 记录均标有其审查对象，可按历史记录保留。