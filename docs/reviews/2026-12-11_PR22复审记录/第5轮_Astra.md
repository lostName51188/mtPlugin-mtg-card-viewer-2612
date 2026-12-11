## 审查头

- HEAD：`5abcce759178be05de7cdfae2a504535de2813d2`
- 基线：`3c05d669b17b7fccb3275675efdb4278d3f6352d`
- 审查时间：2026-12-11T05:03:58Z（21:03:58 PST（12-10）／13:03:58 CST（12-11））

## 总体裁决

**PASS**

已逐文件审查 `cli.py`、`db.py`、`migrate.py`、`projections.py`、`queries.py` 和两个 Python 测试文件的改动，并核对架构文档、项目技能、设计稿、Carbon 审核记录及 PR 16/17 复审记录。**第一轮六项已闭合**：快路持共享锁并使用贯穿命令的读事务；缺锁时只读副本，复制后补拿到锁会重新复制；普通写入和迁移各自覆盖了提交后 checkpoint 异常，均保留成功回执、事务号与警告；迁移还原步骤整组移开主库和三类附属文件；提交库文件前须检查 `-journal` 和 `-wal`。**第二轮三项已闭合**：文档要求停写覆盖 checkpoint 至复制或 `git add` 完成；迁移在 checkpoint 成功后即清除 pending，读连接阻止切换 DELETE 时重跑能识别已迁移；显式 checkpoint 对残留非热日志执行清理并复核，清理无效会报告剩余文件。**第三、四轮已闭合**：迁移重试在写锁内先校验私有副本，按恢复后的预期内容核对待恢复文件及清单外已登记投影。真实热日志测试验证了查询能读到回滚前已提交的数据，投影漂移导致迁移被拒时，主库、日志和项目文件字节均保持原样。旧库备份说明已包含 `SCHEMA_MIGRATION_REQUIRED` 和 `UNSUPPORTED_SCHEMA`。另用同一测试库分别运行现有 JS 字典和 `viewer snapshot`，17 个牌名、2 套套牌的完整输出逐项相等。面板当前仍调用三次引擎，符合设计稿拆分至后续 `VaultClient` PR 的安排。实际执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出见审查头；`git merge-base HEAD 3c05d669b17b7fccb3275675efdb4278d3f6352d` 返回该基线原值；`git diff --stat 3c05d669b17b7fccb3275675efdb4278d3f6352d HEAD` 显示 36 个文件、增加 1828 行、删除 162 行。HEAD 临时副本上 `npm run test:py` 通过 152 项，`npm run test:js` 通过 210 项；原检出的 `npm run validate` 扫描 119 个文件，0 违规。`git status --porcelain=v1` 输出为空。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2 · `docs/ARCHITECTURE.md:121`**　还原 `3-local` 后，按文档执行的两条投影验收命令无法完成。实测从同批备份还原后，`schema status` 返回 `3-local`，`PRAGMA integrity_check` 返回 `ok`，但 `sync --check` 和 `audit --check-projections` 均返回 `UNSUPPORTED_SCHEMA`。建议为 `3-local` 单列验收步骤：核对主库备份哈希、schema 版本和完整性，再将还原的配置及投影与同批备份逐文件比对。
- **P2 · `docs/reviews/2026-12-11_设计修改方案.md:92`**　本次 diff 中未见设计验收要求的同一真实规模测试库改动前后单次读耗时。现有测试已证明快路消除了整库复制，实际节省的时间仍待同库、同命令测量。