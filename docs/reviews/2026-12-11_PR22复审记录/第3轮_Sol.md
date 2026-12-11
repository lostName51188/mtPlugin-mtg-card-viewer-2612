## 审查头

- HEAD：`93ea46aec3957075012899573c89402b01ebe091`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：2026-12-11T04:41:14Z

## 总体裁决

**FAIL**

逐文件审查了基线到 HEAD 的 35 个文件，包括四个引擎模块、两份 Python 测试文件、架构和操作说明、设计 v2、Carbon 审核及 PR 16/17 历史复审记录。已执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出见审查头。`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d` 返回指定基线，同范围的 `git diff --stat` 显示新增 1698 行、删除 138 行，`git diff --check` 无输出。前两轮所列修复逐项核实闭合：快路持共享锁并在同一读事务内完成查询，缺锁时复制、补获锁后重拷，热日志只在副本恢复，普通写入及迁移提交后的 checkpoint 异常保留成功回执及告警，还原步骤整组移开主库和附属文件，拷贝或暂存前停写并核实 checkpoint，迁移合并 WAL 后即使只读连接阻止切回 `DELETE` 也会清理 `pending`，显式 checkpoint 会清理非热日志并复核文件。独立复现发现 `NEW-P1-2` 在迁移已有 `pending` 的恢复分支仍未闭合。`viewer snapshot` 的提示优先级、牌名顺序、GC 标记及套牌输出与现有 JS 逻辑一致。临时牌册实测面板仍调用三次引擎，设计 v2 将接入快照安排在后续面板交付。在隔离副本中，`npm run test:py` 通过 148 项，`npm run test:js` 通过 210 项，`npm run validate` 扫描 119 个文件、0 违规。工作树前后均干净，无提交。

## P0/P1 findings

**1**

- **P1 · `plugins/mtg-card-viewer/engine/card_vault/migrate.py:355`**。存在 `migrations/pending` 时，`schema migrate --apply` 先读写打开原库，随后才检查 schema 谱系和 `vault_id`。在临时项目中，用真实中断留下 `pending`，再放入带 16,512 字节未合并 WAL 的旧撞号库。`status` 和 `binder add` 均返回 `SCHEMA_COLLISION` 且文件字节不变，`schema migrate --apply` 返回同一错误，却在关闭连接时将 WAL 合入主库并移除 `-wal`、`-shm`，主库从 94,208 字节变为 98,304 字节。另在 `DELETE` 模式复现了迁移中断留下热日志后，重跑因投影外部修改返回 `EXTERNAL_DRIFT`，但原库字节已被回滚改写，`-journal` 已删除。该入口沿用基线的打开顺序，现有测试遗漏了带日志的拒绝路径。建议在写锁内先用只读副本校验谱系、`pending` 归属和投影冲突，校验通过后再打开原库执行恢复，并为两种拒绝场景断言主库及附属文件的哈希和存在性。

## P2/P3 backlog

- **P2 · `docs/ARCHITECTURE.md:88`**。备份说明要求先取得 `checkpointed: true`。实测无 `-wal`、无 `-journal` 的合法 v3 `DELETE` 库执行 `checkpoint` 仍会收到 `SCHEMA_MIGRATION_REQUIRED`。补充旧 schema 的备份步骤，使用户能在迁移前按文档备份。
- **P3 · `docs/reviews/2026-12-11_设计修改方案.md:63`**。设计 v2 尚未写入慢路复制后补锁重拷的规则，第 68 行也仍称 `DELETE` 库直接返回成功。同步补入当前实现的附属文件清理与复核条件。