## 审查头

- HEAD：`0c83077f75f26f835f3318bee05b128be7d7bf5f`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T03:21:21Z

## 总体裁决

**FAIL**

逐文件审完 `docs/ARCHITECTURE.md`、`cli.py`、`projections.py` 和 `test_project_mode.py` 的全部差异。实际执行了 `git rev-parse HEAD`、`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772`、`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。共同祖先就是指定基线，差异共 4 个文件、391 行新增、44 行删除。在临时副本中，`npm run test:py` 的 113 项、`npm run test:js` 的 175 项全部通过，`npm run validate` 报告 0 违规。故障注入确认新版在嵌套投影写到一半、恢复时再次强退后均可重跑建册，并发重跑仅一个进程发布成功。独立库 `init` 保留另一库的已提交事务，自定义库名的普通写入在提交前后中断的恢复结果均与基线一致，`init --no-sync` 保留中断现场。旧版真实中断的现有文件保持原样，但其中一条路径按提示手动处理后仍无法建册。原工作树干净，未提交。

## P0/P1 findings

**1**

1. **P1** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:339` · **旧格式手动处理步骤遗漏了基线留下的匿名临时文件。** 实测用基线在替换 `vault/套牌总览.md` 前强退，留下旧格式 `pending` 和 `vault/tmp*`。HEAD 报出记录目录并保留现场，但按提示清理已知投影、备份目录和空目录后，匿名临时文件仍占着 `vault/`，重跑继续报「项目含已有牌册文件，请换目录」。核实并移走该临时文件、移除已空的 `vault/` 后，`init` 与投影审计通过。建议在手动步骤中说明如何核实并移走临时残留，归属不明时保留现场，重试成功后再处理原备份。`tests/engine/test_project_mode.py:1271` 用新版清单删字段模拟旧格式，强退点也晚于投影替换，未覆盖这条路径。建议补用基线真实中断产物做回归。

## P2/P3 backlog

- **P2** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:432` · 新版中断后，手改生成的 `.mtg-vault.json` 并使 JSON 无效，重跑只返回 `Extra data`，没有文件名或 `EXTERNAL_DRIFT`。实测配置、投影和 `pending` 均保留。建议为该路径明确指出出错的配置文件和保留状态。
- **P3** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:463` · 旧格式中断现场若缺少锁文件，重跑会先新建 `vault.sqlite3.lock`，再报旧格式错误。实测现有文件均保留，目录多出一个锁文件。建议把这项副作用写进保留现场的说明。