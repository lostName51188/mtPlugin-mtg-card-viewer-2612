## 审查头

- HEAD：`5abcce759178be05de7cdfae2a504535de2813d2`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：2026-12-11T05:04:03Z

## 总体裁决

**PASS**

已逐文件审完 `db.py`、`cli.py`、`migrate.py`、`projections.py`、`queries.py`、两份 Python 测试及其余文档改动，并与 `vault_client.mjs` 的现有逻辑对照。前四轮报告的 P1 均已闭合。快路仅在持有共享锁时以 `mode=ro` 打开原库，整条命令共用一个读事务。缺锁时复制，复制后若补拿到锁则在锁内重做。测试确认 WAL 和热回滚日志只在私有副本上处理，原库及附属文件字节不变。普通写入和迁移提交后的 checkpoint 异常保留成功结果及事务号，并附 `WAL_NOT_CHECKPOINTED`。迁移在 checkpoint 成功时清除 `pending`，即使只读连接仍阻止切回 `DELETE`。显式 `checkpoint` 在写锁内清理并复查日志。迁移重试先在副本上校验待恢复文件和全部已登记投影，范围包含未列入 `pending` 的投影。还原说明已要求整组移开主库和附属文件，拷贝及暂存期间保持停写，并补充了旧库和 `3-local` 的备份步骤。用同一临时牌册直接比对 `viewer snapshot` 与现有 JS 字典，17 张牌和两副套牌的输出完全一致。面板改为单次调用按设计归后续面板 PR。实际执行了 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，结果见审查头，审查时间对应 `21:04:03 PST（12-10）／13:04:03 CST（12-11）`。`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d` 返回基线本身。`git diff --stat 3c05d669b17b7fccb3275675efdb4278d3f6352d HEAD` 显示 36 个文件、增加 1828 行、删除 162 行。`git diff --check` 通过。在临时副本运行 `npm run test:py`，152 项通过，`npm run test:js`，210 项通过，`npm run validate`，扫描 119 个文件、0 违规。审查前后工作树均干净，无提交。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2 · `cli.py:553`、`docs/ARCHITECTURE.md:88`**　整套项目的灾备步骤还缺投影审计门槛。实测 v5 项目在迁移续补配置时，进程于配置替换后、数据库提交前退出。此时 `checkpoint` 返回 `checkpointed: true`，迁移 `pending` 仍在，`audit --check-projections` 对 `.mtg-vault.json` 报 `EXTERNAL_DRIFT`。重跑 `schema migrate --apply` 后审计通过。建议在复制或暂存整套项目之前要求投影审计通过，并在发现迁移 `pending` 时先完成恢复。[checkpoint 入口](plugins/mtg-card-viewer/engine/card_vault/cli.py:553) · [灾备步骤](docs/ARCHITECTURE.md:88)