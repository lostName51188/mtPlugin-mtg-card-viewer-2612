## 审查头

- HEAD：`0c684b07ff03127fcc04052591dec60193ac2bd2`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T02:14:46Z

## 总体裁决

**FAIL**

逐文件读完 `docs/ARCHITECTURE.md`、`card_vault/cli.py`、`card_vault/projections.py` 和 `tests/engine/test_project_mode.py` 的全部差异。新版首次建册在投影替换前被强退后可以重跑，默认和嵌套目录均通过测试。普通写入恢复的清单校验、提交判断与逆序回滚行为与基线一致。隔离实测复现了两项跨库归属缺陷，其中一项会删除另一个已发布库的投影。`git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的输出见审查头，时间对应 `18:14:46 PST（12-10）／10:14:46 CST（12-11）`。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回基线提交，`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 返回 4 个文件、434 行新增、44 行删除。隔离副本中 `npm run test:py` 通过 115 项，`npm run test:js` 通过 175 项，`npm run validate` 和 `npm run build` 均通过。原工作树审查前后均干净。

## P0/P1 findings

**2**

1. **P1 — 已发布库的牌册投影会被另一个库的恢复删除。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:345`、`:393`。归属检查只看 `.mtg-vault.json` 指向的数据库，显式 `--db` 可以使用另一数据库，同时沿用原配置。实测配置指向 A，A 在发布数据库前中断。随后显式指定 B，用 `init --force-overwrite` 在同一投影目录建册，再向 B 导入一套牌友牌表。B 的投影审计通过。此时重跑 A，会先删掉 B 内容恰好相同的 `我的牌册.md`，再因 `套牌总览.md` 的内容不同报 `EXTERNAL_DRIFT`。B 随后的审计确认牌册投影缺失。整个复现无需并发编辑。建议在任何回滚写入前校验共享投影的实际所有者，并让显式指定数据库的发布和恢复遵守同一归属校验与锁。

2. **P1 — 旧版首次建册的 `pending` 能被同目录下另一个数据库接管。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:329`、`:360`。旧版快照中的 `vault_id` 与未初始化状态只能证明这是某次首次建册，无法证明它属于当前请求的数据库。实测用基线在 A 发布前强退，再用 HEAD 对共享 `backups` 的同级 `second.sqlite3` 执行 `init`。B 成功建册，A 的 `pending` 被清除，A 的数据库仍不存在。另用基线在自定义 A 已发布、尚未删除 `pending` 时强退，HEAD 同样允许 B 消费这份记录。建议在回滚前使用旧记录中可验证的证据绑定实际数据库和投影根。绑定不足时保留投影及 `pending`，并补测两个库共享备份目录的场景。

## P2/P3 backlog

- **P2 — 真实旧版在嵌套投影替换前强退，仍可能需要人工处理。** `tests/engine/test_project_mode.py:1294`。现有真实基线测试在投影写完后中断。实测改在 `vault/notes/套牌总览.md` 替换前强退，旧版留下未登记的临时文件。HEAD 保留了临时文件和 `pending`，但重跑只报「项目含已有牌册文件，请换目录」。可补测该中断点，并明确提示哪份现场需要人工核实。