## 审查头

- HEAD：`734f2e293aa95f1a69ef3f1176530de197dfbbf8`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:27:15Z（21:27:15 PST（12-10）／13:27:15 CST（12-11））

## 总体裁决

**FAIL**

迁移重试已能保住预检后保存的投影，但在返回 `EXTERNAL_DRIFT` 前仍会改动原库和热日志，另一个实测场景还会移除 `pending`。执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的结果见审查头。`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 返回指定基线，`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 报告 37 个文件、增加 1862 行、删除 167 行。逐文件核对了 5 个引擎模块、3 个测试文件、项目技能及架构、设计和复审记录。快路径持共享锁并在一个读事务内完成查询，缺锁时走副本，复制期间补锁后会重拷。WAL 和热日志只读测试均验证了原文件哈希不变。普通写入及迁移提交后遇到 checkpoint 异常均保留事务号并返回警告；WAL 合并成功后，即使切换 DELETE 受阻，迁移也能清除 `pending`。显式 checkpoint 会在写锁内清理并复核残留日志。备份说明已覆盖整组移开主库与附属文件、提交或拷贝前检查日志、全程停写及旧库分支。第三、四轮所报的**预检前已有漂移**均能在私有副本阶段拒绝，剩余问题见下。用同一测试库比对，Python `viewer snapshot` 的 17 个牌名及提示、顺序和 2 副套牌与 JS `loadDictionary()` 完全一致；面板仍调用三次引擎，符合设计中另设面板 PR 的分工。`git show --remerge-diff 2879866` 确认唯一冲突是测试导入行，解决结果保留了双方导入。隔离执行 `npm run test:py` 通过 161 项，Node 20.20.1 下 `npm run test:js` 通过 255 项，含五项 MCP 生命周期、Scryfall 限流和面板预热恢复用例。`npm run validate` 扫描 120 个文件，0 违规。PR 16、17 的最终 Sol 报告哈希均与回执一致，审查后原工作树干净。

## P0/P1 findings

**1**

1. **P1 · 迁移拒绝前已改动恢复现场。** [migrate.py:405](<plugins/mtg-card-viewer/engine/card_vault/migrate.py:405>) 打开原库后，[migrate.py:306](<plugins/mtg-card-viewer/engine/card_vault/migrate.py:306>) 先查询 `sqlite_master`，SQLite 随即回滚热日志，之后才整体复核投影摘要。我沿用仓库的迁移中断夹具，在私有副本预检完成时保存 `我的牌册.md`。命令返回 `EXTERNAL_DRIFT`，编辑与 `pending` 均保留，但主库 SHA-256 从 `3a92060b…` 变为 `c6c20c71…`，原有热 `-journal` 消失。相同时点改存已登记、未列入恢复计划的 `套牌总览.md`，命令同样拒绝，却已还原 `.mtg-vault.json` 和 `我的牌册.md`，并移除 `pending`。两次保存都发生在打开原库之前，未涉及业主豁免的逐文件核对至覆盖窗口。建议在写锁内、读写打开原库前，整体复核待恢复文件的 `after` 摘要及其余已登记投影的预期摘要，再保留现有逐文件覆盖前核对。扩充[现有回归测试](<tests/engine/test_project_mode.py:607>)，对这两种保存位置断言除用户编辑外的全项目文件清单和哈希均不变。

## P2/P3 backlog

- **P2 · 旧库还原验收说明。** [ARCHITECTURE.md:136](<docs/ARCHITECTURE.md:136>) 要求还原后统一运行 `sync --check` 和 `audit --check-projections`。实测在仓库的 `3-local` 夹具上，`schema status` 正确返回 `3-local`，后两条均返回 `UNSUPPORTED_SCHEMA`。建议为该版本写明可执行的验收步骤：核对备份哈希、schema、`integrity_check` 结果及同批投影副本。
- **P3 · 设计稿的备份文件名过时。** [设计修改方案第 227 行](<docs/reviews/2026-12-11_设计修改方案.md:227>) 仍写 `migrations/pre-v4-*`，当前实现生成 `pre-v5-<时间戳>.sqlite3`。建议与架构文档一致，引用迁移回执的 `backup_path`。