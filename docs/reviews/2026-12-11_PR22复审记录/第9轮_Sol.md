## 审查头

- HEAD：`0f213c18e660b13f4da3ee9b2603e6bd149d2a88`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:46:07Z

## 总体裁决

**FAIL**

逐文件审读了基线到 HEAD 的全部 37 个变更文件，包括引擎、测试、架构与技能说明、设计 v2、Carbon 审核及 PR 16/17 复审记录。实际执行 `git rev-parse HEAD` 得到上述提交，`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 返回上述基线，`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 显示新增 1931 行、删除 167 行，`date -u '+%Y-%m-%dT%H:%M:%SZ'` 返回上述时间，对应 21:46:07 PST（12-10）／13:46:07 CST（12-11）。核实了共享锁内的单一读事务、缺锁时复制及补锁重拷、WAL 与热日志只在副本处理、普通写入与迁移提交后的成功回执、显式 checkpoint 的残留日志复核，以及停写备份和整组移开日志后还原。迁移重试已在打开原库前校验待恢复文件、已登记投影及配置，覆盖前仍逐份核对。配置仍为迁移前字节的新增用例在 `2790b38` 复现失败，在 HEAD 通过。全量投影预检另引入下述 P1。`viewer snapshot` 的排序、GC 标记和持有提示与现有 JS 字典一致。v1.5.1 合并保留了限流与预热自愈，冲突处保留双方导入。隔离副本中，`npm run test:py` 和 Python 3.10 全量测试各通过 163 项，Node 20 下 `npm run test:js` 通过 255 项，含 5 项 MCP 生命周期用例。`npm run validate` 零违规，`npm run build`、归档 SHA-256 校验及 `git diff --check` 均通过。原工作树复核干净。

## P0/P1 findings

**1**

- **P1 · `plugins/mtg-card-viewer/engine/card_vault/migrate.py:294`**　迁移重试把 Git 未携带的空套牌目录误判为投影被修改。用 v1.4.1 实际创建仅有库存、没有套牌的 schema 4 牌册，再从 Git 索引导出已暂存文件，复现 `sync_state` 登记了 `docs:套牌` 的目录标记，而导出中没有该空目录。HEAD 首次迁移可运行到提交前，此时中断后重跑 `schema migrate --apply`，会返回 `EXTERNAL_DRIFT`、路径 `docs:套牌`，并保留 `pending`，牌册无法完成迁移和恢复写入。相同中断现场用基线重试可升到 schema 5，HEAD 补建该空目录后也可恢复。建议预检区分目录标记与文件摘要，兼容 Git 未携带的空目录，同时保留对目录被文件替换、应有投影缺失或内容变更的拒绝，并补充旧库经 Git 分发后中断重试的回归用例。

## P2/P3 backlog

- **P3 · `docs/reviews/2026-12-11_设计修改方案.md:67`**　设计稿仍只列出收到警告或发现残留日志时运行 `checkpoint`，遗漏架构文档和项目技能已规定的提交或拷贝流程。同步写明停写、确认 checkpoint 回执和日志状态，并保持停写直到拷贝或暂存完成。