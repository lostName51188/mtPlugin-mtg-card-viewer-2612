## 审查头

- HEAD：`734f2e293aa95f1a69ef3f1176530de197dfbbf8`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:30:01Z

## 总体裁决

**FAIL**

逐文件核对了 `cli.py`、`db.py`、`migrate.py`、`projections.py`、`queries.py`、三份测试文件及配套文档，对照了 `vault_client.mjs` 的提示逻辑。读库快路在共享锁内以单一只读事务运行，缺锁时复制，复制期间补拿锁后重拷，热日志仅在副本恢复。提交后 checkpoint 或模式切换失败会保留成功回执并附警告。迁移在 checkpoint 成功但切回 DELETE 受阻时会清除 `pending`，显式 checkpoint 会核实非热日志是否清除。停写后拷贝或提交、整组移开主库及日志、旧库备份说明均已补齐。迁移的私有副本预检覆盖了全部已登记投影，包括未列入 `pending` 的文件。最新修复保住了预检后保存的投影，但拒绝迁移前仍会改写主库和热日志，见下方 P1。`viewer snapshot` 与现有 JS 的提示优先级、牌名顺序及套牌清单一致，面板切换按设计列入后续 PR。主干合并的冲突仅涉及测试导入行，v1.5.1 的限流和预热自愈代码与基线一致。执行了 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出如上。`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 返回该基线，`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 输出 37 个文件、增加 1,862 行、删除 167 行。`npm run test:py` 通过 161 项，Python 3.10 复跑同样通过 161 项。`npm run test:js` 在 Node 24 和 Node 20 下各通过 255 项，Node 20 单独复跑的 5 项 MCP 生命周期测试也全部通过。`npm run validate` 为 0 违规，审查结束时工作树干净。

## P0/P1 findings

**1**

1. **P1 · 迁移重试拒绝投影漂移前已经改写原库。** `plugins/mtg-card-viewer/engine/card_vault/migrate.py:405` 以读写模式打开原库，`:306` 的查询在 `:311` 整组复核前触发 SQLite 热日志回滚。用现有中断测试夹具复现，在私有副本预检刚返回时保存 `我的牌册.md`。重试返回 `EXTERNAL_DRIFT`，编辑和 `pending` 均保留，但主库字节已改变，原有 `-journal` 已消失。保存发生在整组复核之前。建议在未提交的恢复分支先完成整组复核和逐文件核验及还原，再打开原库恢复热日志，成功后清除 `pending`。现有回归测试应同时断言拒绝时主库和热日志逐字节不变。

## P2/P3 backlog

- **P2 · `docs/ARCHITECTURE.md:136` 的投影核验步骤不适用于恢复出的 `3-local`。** 在临时库恢复迁移前备份后，`schema status` 返回 `3-local`，`PRAGMA integrity_check` 返回 `ok`，但文档要求的 `sync --check` 和 `audit --check-projections` 均返回 `UNSUPPORTED_SCHEMA`。建议注明这两条命令适用的 schema，并说明 `3-local` 恢复当下可执行的核验。