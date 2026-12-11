## 审查头

- HEAD：`60fba81b27b40ba5f051ccaa1eac924e36b0c8fd`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T03:13:46Z

## 总体裁决

**PASS**

逐文件审查了 `docs/ARCHITECTURE.md`、`cli.py`、`projections.py` 和 `test_project_mode.py`。实测新版首次建册在发布前强退后可重跑，覆盖嵌套投影目录、投影替换前强退和并发重试。外部编辑的投影触发 `EXTERNAL_DRIFT` 并保留，`init --no-sync` 拒绝且现场保持原样。另一独立库执行 `init` 后，已提交事务的投影和 `pending` 均保持原样。自定义库名的普通写入中断在基线和 HEAD 上均由普通写入恢复，库存及投影审计结果一致。用基线实际生成的旧格式记录验证了 HEAD 会拒绝、指出记录目录并保留现场，手动提示的缺口见下。执行 `git rev-parse HEAD` 得到审查头所列提交，`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回基线本身，`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 返回 4 个文件、增加 380 行、删除 44 行，`git diff --check` 通过。执行 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 得到审查头所列时间，对应 `19:13:46 PST（12-10）／11:13:46 CST（12-11）`。在临时归档副本中执行 `npm run test:py`，113 项通过，`npm run test:js`，175 项通过，`npm run validate`，扫描 83 个文件、0 违规。工作树前后均干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** 旧格式的手动步骤遗漏了空投影目录。用基线在数据库发布前强退，按提示删除本次生成的投影文件、配置和备份目录后，重跑仍报「项目含已有牌册文件」。再移除已确认由该次建册生成的空目录 `vault/套牌` 和 `vault` 后，重跑成功。建议提示先保留备份并核实归属，再从内向外清理该次建册生成的空目录。 [cli.py:339](/private/tmp/claude-502/s/767411113609/scratchpad/rv16j/plugins/mtg-card-viewer/engine/card_vault/cli.py:339)
- **P2** 空目录清理把建册前缺失的目录视为本次建册已创建。实测在首个投影替换前强退，此时 `vault/套牌` 尚不存在。重跑前手动以 `0700` 创建它，恢复过程中该目录被删除并以 `0755` 重建。牌册建成，但用户设置的权限丢失。建议仅删除有证据确认由该事务创建的空目录。 [cli.py:630](/private/tmp/claude-502/s/767411113609/scratchpad/rv16j/plugins/mtg-card-viewer/engine/card_vault/cli.py:630) [cli.py:311](/private/tmp/claude-502/s/767411113609/scratchpad/rv16j/plugins/mtg-card-viewer/engine/card_vault/cli.py:311)