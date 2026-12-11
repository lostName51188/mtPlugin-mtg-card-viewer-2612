## 审查头

- HEAD：`530a28e176371bb71969dfa560f6a1ddb09cf08b`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T02:57:23Z（18:57:23 PST（12-10）／10:57:23 CST（12-11））

## 总体裁决

**FAIL**

逐文件审完了 `docs/ARCHITECTURE.md`、`plugins/mtg-card-viewer/engine/card_vault/cli.py`、同目录的 `projections.py` 和 `tests/engine/test_project_mode.py`。已执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出见审查头。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回基线本身，`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 4 个文件、434 行新增、44 行删除。隔离副本中，`npm run test:py` 115 项通过，`npm run test:js` 175 项通过，`npm run validate` 扫描 83 个文件、0 违规。新版嵌套投影中断、自定义库名的已提交普通写入、`init --no-sync` 和普通写入恢复的回归测试均通过。另用真实基线制造中断，再由 HEAD 重试，复现了以下两项 P1。两项均只涉及一个库。原检出审查前后的 `git status --short` 均为空。

## P0/P1 findings

**2**

1. **P1 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:370` · 旧事务会按重试参数回滚到错误的投影目录。** 实测用基线向 `original/` 建册，在正式库发布前强退。磁盘配置仍明确记载 `docs_dir=original`。将一份 3047 字节的 `我的牌册.md` 复制到 `archive/`，旁边放一份手记。保持项目和 `--db` 完全相同，仅将重试时的 `--docs-dir` 指向 `archive/`。HEAD 删除了归档副本和原项目配置，随后报「项目含已有牌册文件，请换目录」，留下 pending。原因是旧清单的 `docs:` 键直接按重试目录解析，归属检查只核对配置中的数据库路径。建议在任何回滚前，用旧清单中配置文件的 `after` 摘要核实建册配置，并核对其中的库路径和投影目录。证据不足或目录不符时，应保留全部现场。回归测试应断言原配置、归档副本和 pending 均逐字节不变。

2. **P1 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:397` · 基线在替换投影文件前强退，使用原参数重试仍建不起册。** 实测分别使用 `vault/` 和 `vault/notes/`，在基线将临时文件替换为 `套牌总览.md` 前强退。两次留下的临时文件摘要均与旧清单中该投影的 `after` 完全一致。HEAD 首次重试删除了已发布的 `deck_lists.py`，随后因临时文件使目录非空而报「项目含已有牌册文件，请换目录」。再次重试得到同一错误，正式库始终不存在，pending 始终保留。现有旧版嵌套测试的中断点是正式数据库替换前，错过了这个窗口。建议先确认旧事务和目标目录归属，再让重试保留未登记文件，并对已登记投影逐项检查冲突。若无法安全继续，应在回滚第一份投影前停止。补测应直接运行基线，在投影 `os.replace` 前强退，再以 HEAD 重试并执行投影审计。

## P2/P3 backlog

- **P2 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:459`**　新版建册在正式库发布前中断后，若手改 `.mtg-vault.json` 使其不再是合法 JSON，重试只返回 JSON 解析错误。实测编辑内容与 pending 均保留，但诊断缺少约定的 `EXTERNAL_DRIFT` 和冲突路径。建议在能够从显式参数定位 pending 时补全该诊断。