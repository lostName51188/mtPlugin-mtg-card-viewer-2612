## 审查头

- HEAD：`64806a3f63c573c8da8a74af4c25bfc5423677c7`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-10T17:43:44Z

## 总体裁决

**FAIL**

逐文件审完 `card_vault/cli.py`、`card_vault/projections.py`、`tests/engine/test_project_mode.py` 的全量 diff。上轮①已闭合，另一库 `init` 被拒绝，原库已提交的投影和 pending 保持原样。②对当前版本产生的 pending 已闭合，实测投影临时文件只写入 7 字节就遭 `SIGKILL`，重跑建册成功且投影审计通过。③部分闭合，同卷的原子替换式保存有回归覆盖，但同卷原地写入和跨卷替换式保存都复现了静默丢失。实际执行了 `git rev-parse HEAD`、`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772`、`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。合并基点等于基线，diff 统计为 3 个文件、增 400 行、删 43 行，审查时间为 `09:43:44 PST（12-10）／ 01:43:44 CST（12-11）`。临时副本中 `npm run test:py` 通过 113 项、`npm run test:js` 通过 175 项、`npm run validate` 扫描 83 个文件且零违规。`git diff --check` 通过，原检出前后均干净，无提交。

## P0/P1 findings

**3**

1. **P1 跨文件系统回滚会静默丢弃并发保存。** `EXDEV` 分支核对投影摘要后直接删除或覆盖原路径。我注入 `EXDEV`，再让编辑器式的原子替换发生在摘要核对之后。首次 `init` 恢复和普通 `binder add` 中断恢复均返回成功、清除 pending，刚保存的内容随即丢失。现有跨卷测试只覆盖了无并发写入的恢复。建议在投影所在文件系统原子移走文件并登记恢复位置，确认外部保存时保留原件并报 `EXTERNAL_DRIFT`。无法安全移走时保留投影和 pending。[cli.py:314](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/plugins/mtg-card-viewer/engine/card_vault/cli.py:314) · [test_project_mode.py:1373](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/tests/engine/test_project_mode.py:1373)
2. **P1 同卷回滚仍会丢弃通过已打开文件描述符写入的内容。** `os.replace` 移动文件后，编辑器仍能写入同一个 inode。实测先打开牌册投影，再在回滚读完摘要、删除恢复副本前追加内容并 `fsync`。`init` 返回成功并清除 pending，重建的投影和备份均找不到这次保存。现有同卷测试覆盖了通过路径替换文件的编辑器。建议将移走的原 inode 持久保留在可定位的恢复位置，回滚成功时也保留该副本，并增加原地写入回归用例。[cli.py:331](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/plugins/mtg-card-viewer/engine/card_vault/cli.py:331) · [cli.py:352](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/plugins/mtg-card-viewer/engine/card_vault/cli.py:352)
3. **P1 基线版本遗留的首次建册 pending 升级后仍卡住。** 用指定基线运行 `init`，在正式库发布前终止，再用当前 HEAD 连续重跑两次，均返回 `孤立 pending … 无法确认事务属于首次建册`，正式库始终未创建。仓库测试也明确断言旧清单会被拒绝。建议通过暂存库的库 ID、审计事务和目标配置交叉确认可恢复的旧事务。归属无法确认时，提供显式指定目标、保留原件的恢复入口。[cli.py:367](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/plugins/mtg-card-viewer/engine/card_vault/cli.py:367) · [test_project_mode.py:1267](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/tests/engine/test_project_mode.py:1267)

## P2/P3 backlog

- **P2 回滚会删除中断后由用户创建的空目录。** 实测在首次投影写入前终止，随后手建权限为 `0700` 的空 `vault`，重跑将其删除并以 `0755` 重建。建议记录事务实际创建的目录及其身份，仅清理可确认归属的空目录。[cli.py:355](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/plugins/mtg-card-viewer/engine/card_vault/cli.py:355)
- **P2 `init --no-sync` 在拒绝参数前已经执行回滚。** 实测命令返回失败时，首次建册生成的投影和 pending 已被清除。建议在进入恢复前拒绝该参数组合。[cli.py:483](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/plugins/mtg-card-viewer/engine/card_vault/cli.py:483)
- **P2 新建投影的默认权限放宽。** 在 `umask 022` 下，基线生成的 `我的牌册.md` 为 `0600`，HEAD 生成的为 `0644`。建议创建具名临时文件时显式沿用原有的 `0600` 权限。[projections.py:411](/private/tmp/claude-502/s/767411113609/scratchpad/rv16b/plugins/mtg-card-viewer/engine/card_vault/projections.py:411)