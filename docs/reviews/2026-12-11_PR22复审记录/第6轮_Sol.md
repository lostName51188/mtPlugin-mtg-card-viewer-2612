## 审查头

- HEAD：`28798669a370df389c2bb4afb6c5e08ae3316ccc`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:14:47Z

## 总体裁决

**FAIL**

逐文件核对了 `cli.py`、`db.py`、`migrate.py`、`projections.py`、`queries.py`、两份 Python 测试及相关文档，也对照了合并两侧的行为。第一轮所涉共享锁、单一读事务、缺锁走副本、提交后保留成功回执、还原时整组移开日志、提交前检查日志均已闭合。第二轮所涉停写覆盖整个复制或暂存过程、checkpoint 成功即清迁移 `pending`、非热日志清理后复核均已闭合。第三、四轮覆盖的预检前漂移会在打开原库前被拒绝，且保留主库与日志字节。预检期间新增的投影修改仍可被覆盖，见下。实测 `viewer snapshot` 与同库 JS 字典逐字段一致。重新计算合并确认唯一冲突是 `test_project_mode.py` 的导入行，HEAD 保留了并集，Scryfall 分级限流与面板预热自愈的回归测试均通过。实际执行了 `git rev-parse HEAD`、`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`、`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。合并基点等于基线，差异为 36 个文件、增加 1828 行、删除 162 行。审查时间对应 21:14:47 PST（12-10）／13:14:47 CST（12-11）。在临时副本运行 `npm run test:py`、`npm run test:js`、`npm run validate`，分别通过 160 项、255 项和 120 文件校验。`git diff --check` 通过，工作树前后均干净。

## P0/P1 findings

**1**

- **P1 · 迁移重试会静默覆盖预检期间保存的投影。** `preflight_pending` 生成恢复计划后，引擎以读写方式打开原库并按计划覆盖文件，期间没有重新读取待覆盖文件。用提交前中断的迁移现场复现：在重试预检结束后、原库打开前，由独立进程原子保存 `我的牌册.md` 并回读确认。基线返回 `EXTERNAL_DRIFT`，保留修改和 `pending`。HEAD 返回成功，删除 `pending`，刚保存的内容消失。建议在打开原库前复核恢复计划依据的文件内容，在每次替换前再核对目标。发现变化时返回 `EXTERNAL_DRIFT`，保留修改与 `pending`，并将这个时序加入回归测试。[migrate.py:399](plugins/mtg-card-viewer/engine/card_vault/migrate.py:399)

## P2/P3 backlog

- **P2 · `3-local` 恢复验收说明与命令行为不符。** 实际还原临时备份后，`schema status` 返回 `3-local`，`integrity_check` 返回 `ok`，但文档接着要求运行的 `sync --check` 和 `audit --check-projections` 均返回 `UNSUPPORTED_SCHEMA`。建议为 `3-local` 写明可执行的验收步骤，并用同批备份的字节比对核对已恢复的投影。[ARCHITECTURE.md:136](docs/ARCHITECTURE.md:136)
- **P3 · 设计稿的备份条件落后于现行说明。** 设计稿仍将 `checkpoint` 写成收到警告或发现残留日志后才执行。架构文档和技能已要求复制或暂存库文件前停写并确认 checkpoint。建议同步设计稿。[设计修改方案:67](docs/reviews/2026-12-11_设计修改方案.md:67)
- **P3 · 面板接入待后续交付。** 实测 `loadDictionary` 仍调用引擎三次。设计稿明确把改用 `viewer snapshot` 放在后续面板 PR，本头已提供可用的引擎命令。[设计修改方案:43](docs/reviews/2026-12-11_设计修改方案.md:43)