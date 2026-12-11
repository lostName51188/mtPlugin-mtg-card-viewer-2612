## 审查头

- HEAD：`2a57c0b92bfb7ed04ae1b78c95dd2dedd13e2f29`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：2026-12-11T04:51:11Z（12-10 20:51:11 PST／12-11 12:51:11 CST）

## 总体裁决

**FAIL**

第三轮仍有 1 条可复现的 P1。首轮六项已闭合：快路径整条命令共用读事务，缺共享锁时读取副本，普通写入和迁移各自在提交后遇到 checkpoint 异常时保留事务号并告警，还原步骤整组移开主库与三种附属文件，提交前检查日志。第二轮三项也已闭合：文档要求停写贯穿复制或 `git add`，迁移在 checkpoint 成功后即清除 `pending`，显式 `checkpoint` 会清理非热日志并复核残留文件。只读测试覆盖了热日志在副本回滚、未合并 WAL 可见、补锁后重拷及原库字节不变。`viewer snapshot` 的结果顺序、GC 标记和提示优先级与现有 JS 一致，面板改用一次调用按设计属于后续 PR。本次逐文件核对了四个引擎模块、两份 Python 测试、技能说明、架构与设计文档、Carbon 和 PR 16/17 记录。`git rev-parse HEAD` 输出见上，`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d` 返回所列基线，`git diff --stat 3c05d669b17b7fccb3275675efdb4278d3f6352d HEAD` 为 35 个文件、增加 1771 行、删除 148 行。审查时间取自 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。在同一 HEAD 的隔离检出中，`npm run test:py` 151 项通过，`npm run test:js` 210 项通过，`npm run validate` 扫描 119 个文件、0 违规。原工作树最终状态干净。

## P0/P1 findings

**1**

1. **P1 · `plugins/mtg-card-viewer/engine/card_vault/migrate.py:368`**　迁移重试只在私有副本上校验 `pending` 列出的文件。其余已登记投影的漂移直到第 393 行才检查，此前引擎已经读写打开原库、回滚热日志、恢复部分文件并删除 `pending`。**实测**使用仓库的迁移中断夹具，在提交前留下热日志，再编辑已登记但未列入 `pending` 的 `vault/套牌总览.md`。重跑 `schema migrate --apply` 返回 `EXTERNAL_DRIFT`，主库 SHA-256 已改变，`-journal` 和 `migrations/pending` 均已消失，配置与《我的牌册》也已被还原。新增测试编辑的是 `pending` 内的《我的牌册》，因此通过。**建议**在写锁内，以私有数据库副本和待还原文件的预期内容完成整次迁移预检，通过后再打开原库。将上述《套牌总览》场景加入回归测试，断言拒绝前后整个项目文件集合和字节一致。

## P2/P3 backlog

1. **P2 · `docs/ARCHITECTURE.md:88`、`plugins/mtg-card-viewer/skills/mtg-project-vault/SKILL.md:31`**　旧库备份说明只覆盖 `checkpoint` 返回 `SCHEMA_MIGRATION_REQUIRED` 的情况。用仓库支持的 `3-local` 夹具实测，`schema status` 能识别版本，`checkpoint`、`status` 和 `sync --check` 均返回 `UNSUPPORTED_SCHEMA`。建议补明 `3-local` 的备份入口和恢复后可用的核验命令。