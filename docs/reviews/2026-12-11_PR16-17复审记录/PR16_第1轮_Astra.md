## 审查头

- HEAD：`b7377c6034acd28af644b4bfde69c3d0a246c5e5`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-10T17:18:39Z

## 总体裁决

**FAIL**

已逐文件读完 `cli.py`、`projections.py`、`test_project_mode.py` 的全部差异。新增测试证实，全部投影落盘后、正式库发布前强退，重跑可以建册；重跑前已经手改的 `deck_lists.py` 也会保留。但在临时牌册上另行注入中断和并发写入，复现了以下 3 个 P1。已执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出见审查头。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回该基线，`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 3 个文件、增加 128 行、删除 34 行。`npm run test:py` 通过 104 项，`npm run test:js` 在 HEAD 临时副本中通过 175 项，`npm run validate` 扫描 83 个文件、0 违规。审查结束时 `git status --porcelain` 输出为空。

## P0/P1 findings

**3**

1. **P1 · 投影写到一半时强退，重跑仍然无法建册。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:327`。实测在 `套牌总览.md` 的临时文件写完、`os.replace` 执行前强退。恢复只回滚清单中的最终文件，遗留的临时文件使 `vault/` 非空；代码随即删除 pending。此后连续两次 `init` 均报「项目含已有牌册文件，请换目录」。建议让事务记录自己创建的投影临时文件，恢复时按记录清理，验证目录状态可重试后再清 pending。回归测试应在投影替换前强退，并断言重跑成功且保留无关文件。

2. **P1 · 对另一个库执行 `init` 会撤回已提交的牌册投影。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:319`。实测使用同一目录下的自定义库名 A、B。A 执行 `binder add Forest --qty 3`，在数据库提交后、清 pending 前强退。随后对 B 执行 `init`，恢复逻辑扫描共享的 `backups/`，将 A 的普通事务当成 B 的首次建册回滚。B 最终建册失败，但 A 的 pending 已消失，`我的牌册.md` 已退回加牌前的内容，A 的 `audit --check-projections` 实报两处 `EXTERNAL_DRIFT`。建议在回滚前核实事务确属首次建册，并匹配目标数据库和投影目录；旧清单无法证明归属时应保留现场。回归测试应验证 B 的操作不会改变 A 的投影或 pending。

3. **P1 · 恢复期间保存的手改内容会被静默删除。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:301`。恢复先读取文件并比对摘要，再按路径删除或覆盖，两步之间编辑器仍可保存。实测让独立进程在摘要核对后、删除前写入 `deck_lists.py`，并回读确认保存成功。随后 `init` 返回成功，手改内容消失，pending 也已清除。建议先将待撤回文件原子移入本事务的恢复目录，再校验实际移走的字节；发现漂移时保留手改文件和 pending，报告 `EXTERNAL_DRIFT`。测试应覆盖恢复期间的保存。

## P2/P3 backlog

- **P2 · 无效参数会先触发回滚。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:422`。实测中断首次发布后执行 `init --no-sync`，命令返回「init 必须同步初始投影」，但配置文件和 pending 已被删除。建议将 `--no-sync` 这类与磁盘状态无关的参数校验放在恢复之前。
- **P2 · 手改配置导致 JSON 无效时，缺少约定的漂移诊断。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:388`。实测将中断建册生成的 `.mtg-vault.json` 改为 `{`，重跑仅返回 JSON 解析错误。文件和 pending 均保留。建议在能够确认配置属于该次 pending 时，报告 `EXTERNAL_DRIFT` 和配置路径。