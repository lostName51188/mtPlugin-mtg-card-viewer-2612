## 审查头

- HEAD：`0c83077f75f26f835f3318bee05b128be7d7bf5f`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T03:17:01Z（19:17:01 PST（12-10）／11:17:01 CST（12-11））

## 总体裁决

**FAIL**

恢复会删除强退后由用户创建的空投影目录，重建时会丢失原目录的访问权限。已逐文件核对 `docs/ARCHITECTURE.md`、`cli.py`、`projections.py` 和 `tests/engine/test_project_mode.py` 的全部差异。`git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的结果见审查头。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回基线本身，`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 4 个文件、新增 391 行、删除 44 行。在同一 HEAD 的隔离副本中，`npm run test:py` 通过 113 项，`npm run test:js` 通过 175 项，`npm run validate` 扫描 83 个文件、0 违规。嵌套投影替换前强退、自定义库名的已提交事务、`init --no-sync` 和普通写入恢复的回归测试均通过。另用真实基线分别在投影替换前、数据库发布前强退，确认 HEAD 对两份旧记录均报错，项目路径、文件内容及修改时间均保持原样。原工作树最终状态干净。

## P0/P1 findings

**1**

1. **P1 · 恢复误删用户创建的空目录，丢失访问权限。** `cli.py:630` 在创建目录前把当时不存在的路径登记为 `dirs_created`，`cli.py:314` 在恢复时只检查同名目录是否为空。实测在首次替换 `deck_lists.py` 前强退，此时 `vault/` 尚不存在。进程退出后手工创建权限为 `0700` 的空 `vault/`，再运行 `init`，命令成功发布数据库，但 `vault/` 的 inode 已改变，权限变成 `0755`。整个复现只用一个库，人工操作在两次命令之间完成。建议只删除能核实由该事务实际创建、且仍为同一目录的空目录；归属不明时保留目录和 pending。回归测试应检查用户目录的身份与权限。[登记位置](/private/tmp/claude-502/s/767411113609/scratchpad/rv16m/plugins/mtg-card-viewer/engine/card_vault/cli.py:630) · [删除位置](/private/tmp/claude-502/s/767411113609/scratchpad/rv16m/plugins/mtg-card-viewer/engine/card_vault/cli.py:314)

## P2/P3 backlog

1. **P2 · 旧格式手动处理提示漏掉基线遗留的临时文件。** 真实基线在替换 `vault/套牌总览.md` 前强退时留下了未登记的 `vault/tmp_8vb6cab`。按提示移走备份、清理清单中的投影后，该文件仍使 `vault/` 非空，重跑报「项目含已有牌册文件，请换目录」。建议提示用户将无法确认归属的剩余文件移出项目留存，再清理空目录。现有测试在模拟人工处理时删除了投影区内的所有文件，未覆盖这个差异。[错误提示](/private/tmp/claude-502/s/767411113609/scratchpad/rv16m/plugins/mtg-card-viewer/engine/card_vault/cli.py:343) · [测试清理逻辑](/private/tmp/claude-502/s/767411113609/scratchpad/rv16m/tests/engine/test_project_mode.py:1296)