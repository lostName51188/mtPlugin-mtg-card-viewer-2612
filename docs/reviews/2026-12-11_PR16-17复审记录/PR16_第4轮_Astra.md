## 审查头

- HEAD：`0c684b07ff03127fcc04052591dec60193ac2bd2`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T02:14:34Z（18:14:34 PST〔12-10〕／10:14:34 CST〔12-11〕）

## 总体裁决

**FAIL**

复现了两条会删除其他已提交牌库投影的恢复路径，均发生在顺序执行的 CLI 操作中。已逐文件读完指定基线到 HEAD 的全部差异。`git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的输出见审查头。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回该基线本身。指定的 `git diff --stat` 显示 `docs/ARCHITECTURE.md`、`cli.py`、`projections.py`、`tests/engine/test_project_mode.py` 分别变动 2、186、41、249 行，合计新增 434 行、删除 44 行。隔离副本中，`npm run test:py` 通过 115 项，`npm run test:js` 通过 175 项，`npm run validate` 扫描 83 个文件、0 违规。现有测试覆盖了嵌套投影写到一半后的重试，以及基线在数据库发布前中断后的恢复，但漏掉了下列两种归属组合。审查结束时原工作树的 `git status --porcelain` 输出为空。

## P0/P1 findings

**2**

1. **P1 · 基线 `pending` 可被另一个项目认领，删除已发布库的两份 Markdown。** [cli.py:362](/private/tmp/claude-502/s/767411113609/scratchpad/rv16g/plugins/mtg-card-viewer/engine/card_vault/cli.py:362) 核对的是备份快照与清单的 `vault_id`，以及快照是否尚未初始化。即使正式库已经发布，它的建册前快照仍满足这两个条件。实测用真实基线在内层项目发布 A，在清除 `pending` 前强退，此时 A 的投影审计通过。随后从外层项目初始化 B，让两个数据库文件共用父目录，并指定 A 的投影目录。恢复按 B 的项目根重新解释逻辑路径，先删除 A 的 `套牌总览.md` 和 `我的牌册.md`，遇到外层已有的 `deck_lists.py` 才报错。B 未建成，A 再审计时两份文件均报 `EXTERNAL_DRIFT`。建议在首次改动文件前，用旧清单中的配置摘要等证据核实原数据库、项目根和投影目录，并排除事务已在原库提交的情况。证据不足时原样保留现场。回归测试应注入在基线**发布成功后、清除 `pending` 前**的中断。

2. **P1 · 新版恢复仅凭项目配置判断当前所有者，会删除另一个已提交库登记的配置。** [cli.py:349](/private/tmp/claude-502/s/767411113609/scratchpad/rv16g/plugins/mtg-card-viewer/engine/card_vault/cli.py:349) 实测在同一项目中让 A 于发布前强退，留下指向 A 的 `.mtg-vault.json`。随后用不同数据库目录和 `--force-overwrite` 成功初始化 B。B 沿用已有配置，通过显式路径写入 3 张 `Forest`，投影审计通过。此时重试 A，配置仍指向 A，归属检查放行。恢复先删除 B 已登记的 `.mtg-vault.json`，直到遇到 B 更新过的 `我的牌册.md` 才报错。随后 B 的审计确认配置缺失。建议在 B 初始化时阻止它在配置仍指向 A 的情况下接管同组投影，并让恢复在动手前验证当前所有者、预检全部投影。回归测试应覆盖配置仍指向中断库、另一个库已成功提交的方向。

## P2/P3 backlog

- **P2 · 被拒绝的 `init` 会在已有项目留下数据库目录和锁文件。** [cli.py:490](/private/tmp/claude-502/s/767411113609/scratchpad/rv16g/plugins/mtg-card-viewer/engine/card_vault/cli.py:490) 实测对仅含空 `vault/` 的项目执行 `init`，基线和 HEAD 均报「项目含已有牌册文件，请换目录」。基线退出后只有原目录，HEAD 额外留下 `.mtg-vault/vault.sqlite3.lock`。建议在没有待恢复事务、且已有文件足以拒绝建册时，在创建写锁前返回。