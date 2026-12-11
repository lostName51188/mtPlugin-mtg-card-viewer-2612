## 审查头

- HEAD：`2790b38292c1fda81a578a056a14a2a569df30a4`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:40:41Z

## 总体裁决

**FAIL**

逐文件核对了 `cli.py`、`db.py`、`migrate.py`、`projections.py`、`queries.py`、测试和文档，并对照了 `vault_client.mjs` 与 v1.5.1 合并的双亲。第一轮所列的共享锁、单读事务、提交后保留成功回执及 checkpoint 警告、整组移开恢复日志、提交前检查日志均已闭合。第二轮所列的拷贝全程停写、checkpoint 成功后清迁移 `pending`、显式 checkpoint 清理并核实残留非热日志均已闭合。第三、四轮所列的私有副本预检、清单外已登记投影校验和旧库备份说明已落实。最近两轮针对投影的整组复核已移到打开原库之前，逐个覆盖前的核对也保留，但配置文件仍有漏检。引擎快慢路径、热日志恢复、只读文件字节不变以及 `viewer snapshot` 提示优先级均有通过的回归测试。v1.5.1 的限流和预热生产代码与基线一致，合并保留了双方测试导入，Node 20 下五项 MCP 生命周期测试均通过。设计稿明确将面板接线排在后续面板轨，本次要求的端到端切换仍未完成。Carbon 与 PR 16/17 记录按各自标注的历史提交核对，当前架构说明对迁移复核范围的描述有下列缺口。实际执行了 `git rev-parse HEAD`、`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`、`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。合并点等于基线，统计为 37 个文件变更、新增 1905 行、删除 167 行。隔离副本中 `npm run test:py` 通过 162 项，Node 20.20.1 下 `npm run test:js` 通过 255 项，`npm run validate` 扫描 120 个文件、零违规。审查前后工作树均干净。

## P0/P1 findings

**2**

1. **P1** [migrate.py:266](plugins/mtg-card-viewer/engine/card_vault/migrate.py:266)、[migrate.py:290](plugins/mtg-card-viewer/engine/card_vault/migrate.py:290)。配置文件在 `pending` 清单内、磁盘上仍是迁移前字节时，恢复计划省略该文件，整组复核也跳过配置。实测在迁移替换配置前中断，留下热日志。重试在私有副本预检结束后、整组复核开始前保存无效 JSON，命令先打开原库并回滚热日志，改写主库、移除 `-journal` 和 `pending`，随后才因 JSON 解析失败退出。建议为 `pending` 的每个条目记录预检时的磁盘摘要，包括已是旧字节、无需覆盖的 `.mtg-vault.json`，并在打开原库前一并复核。回归测试应断言该场景拒绝后主库、热日志和 `pending` 字节均保持原状。
2. **P1** [vault_client.mjs:260](plugins/mtg-card-viewer/core/vault_client.mjs:260)。面板刷新仍发出 `deck list` 和两次 `inventory search`，没有调用 `viewer snapshot`。在临时牌册中用正常引擎命令复现：让套牌列表先返回，再将牌友套牌转为本人套牌，随后让两条库存查询继续。面板把实际已持有的 `Sol Ring` 标为 `friend_deck_only`，同一最终状态下 `viewer snapshot` 正确返回 `owned`。按本次范围，建议在面板轨接入新命令，让 `loadDictionary()` 从同一次响应更新套牌和字典，并在 JS 回归测试中断言一次刷新只调用一次引擎。

## P2/P3 backlog

无