## 审查头

- HEAD：`28798669a370df389c2bb4afb6c5e08ae3316ccc`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:14:34Z（12-10 21:14:34 PST／12-11 13:14:34 CST）

## 总体裁决

**PASS**

在只经引擎写库的约定范围内，前四轮所报 P1 均已闭合。实际执行了 `git rev-parse HEAD`、`date -u '+%Y-%m-%dT%H:%M:%SZ'`、`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 和 `git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD`。merge-base 等于上述基线，差异共 36 个文件，新增 1828 行、删除 162 行。逐文件审查了 `cli.py`、`db.py`、`migrate.py`、`projections.py`、`queries.py` 及两份 Python 测试的改动，并核对了架构、技能、设计稿、Carbon 审核和 PR 16/17 记录。第一轮的六项修复均有对应证据：快路持共享锁且整条命令共用读事务，缺锁走副本，普通写入与迁移各自在提交后遇到 checkpoint 异常时保留事务号并附警告，还原说明要求整组移开主库及三个附属文件，提交说明要求核实日志已清除。第二轮的三项也已核实：停写持续到复制或 `git add` 完成，checkpoint 成功即清迁移 pending，即使读连接阻止切回 DELETE 也可重跑，显式 checkpoint 清理非热日志后会复查磁盘。第三、四轮的回归测试实际制造了未合并 WAL 和热回滚日志，确认迁移先在私有副本预检，pending 内外的已登记投影发生漂移时都会拒绝，项目文件逐字节不变。只读热日志测试也读到了回滚后的已提交值，复制中途出现锁文件的测试验证了加锁后重新复制。另用同一份含 17 个牌名、2 套牌的夹具直接比较 `viewer snapshot` 与真实 JS `VaultClient`，牌名顺序、提示、GC 标记和套牌数据完全一致；面板当前仍调用三次引擎，符合设计稿第 43 行的分 PR 安排。`git show --remerge-diff HEAD` 确认唯一冲突是测试导入行，双方导入均保留。在同一 HEAD 的临时检出运行 `npm run test:py`（160 项通过）、`npm run test:js`（255 项通过，含 Scryfall 分级限流和面板预热自愈）及 `npm run validate`（扫描 120 个文件，0 违规）。审查结束时原工作树干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P3** `tests/engine/test_project_mode.py:2071` 的快照测试使用手写期望值。本次已用真实 JS 对照通过。后续 `VaultClient` 改接快照时，可将同一夹具的跨语言对照纳入自动测试，并断言一次字典刷新只调用一次引擎。