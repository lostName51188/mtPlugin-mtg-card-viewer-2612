## 审查头

- HEAD：`4f39e4ddb228b29c856eaa195ba6e0688f2d1f47`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T03:30:36Z（19:30:36 PST（12-10）／ 11:30:36 CST（12-11））

## 总体裁决

**PASS**

已逐文件读完 `git diff 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD`。实测用基线代码在正式库发布前强退，再用 HEAD 重跑，得到记录目录和手动处理步骤，项目目录清单及全部文件字节保持一致。用 HEAD 在三级嵌套投影目录的第二份 Markdown 替换前强退，重跑成功，`audit --check-projections` 返回零错误。仓库测试也验证了手改投影触发 `EXTERNAL_DRIFT` 并保留、自定义库名的普通写入不会被误回滚、`init --no-sync` 保留中断现场，以及普通写入的崩溃恢复。`git rev-parse HEAD` 输出见审查头，`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 输出与基线完全相同。`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 `docs/ARCHITECTURE.md`、`cli.py`、`projections.py`、`test_project_mode.py` 分别变动 5、140、40、275 行，合计新增 407 行、删除 53 行。隔离副本中 `npm run test:py` 通过 116 项，`npm run test:js` 通过 175 项，`npm run validate` 扫描 83 个仓库文件、零违规。原工作树审查前后均干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:402`。递归检查会跳过无权读取的子目录。实测在 `vault/archive/` 放入 `old.md`，撤去该目录的访问权限，`init` 仍发布了数据库。恢复权限后确认原文件完好。建议在无法枚举目录时报出具体路径并停止建册，避免将未能检查的目录判为空。
- **P3** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:400`。项目根目录只有名为 `01_demo.txt` 的空目录时，`init` 仍报「项目含已有牌册文件」。建议对两组套牌 `.txt` 通配结果检查 `is_file()`，使空目录遵循业主裁决的建册规则。