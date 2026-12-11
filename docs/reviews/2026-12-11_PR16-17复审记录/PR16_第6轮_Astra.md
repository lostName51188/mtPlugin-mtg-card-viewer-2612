## 审查头

- HEAD：`60fba81b27b40ba5f051ccaa1eac924e36b0c8fd`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：`2026-12-11T03:09:50Z`（12-10 19:09:50 PST／12-11 11:09:50 CST）

## 总体裁决

**FAIL**

新版首次建册在正式库发布前、投影替换前及嵌套投影目录写入时强退，重跑均通过。手改投影保留并报告 `EXTERNAL_DRIFT`，自定义库名的普通写入、已提交事务的投影保护及 `init --no-sync` 回归测试均通过。阻塞项是旧格式记录的手动处理步骤在默认目录下无法完成建册。已逐文件审完 `docs/ARCHITECTURE.md`、`plugins/mtg-card-viewer/engine/card_vault/cli.py`、同目录的 `projections.py` 和 `tests/engine/test_project_mode.py` 的全部差异。实跑 `git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，结果见审查头。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回该基线本身，`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 4 个文件、380 行新增、44 行删除。隔离检出运行 `npm run test:py` 通过 113 项，`npm run test:js` 通过 175 项，`npm run validate` 扫描 83 个文件、0 违规。原工作树审查前后均干净。

## P0/P1 findings

**1**

- **P1 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:343`**　旧格式报错漏掉了本次建册创建的空投影目录。我用真实基线在默认项目中运行 `init`，在正式库发布前强退。HEAD 首次拒绝时，项目树、文件内容和修改时间均保持原样。随后在临时项目中严格按提示移除本次投影文件、配置文件和备份目录，再跑 `init`，仍报「项目含已有牌册文件，请换目录」。此时只剩空的 `vault/套牌/` 和 `vault/` 阻挡第 421 行的检查；由内向外移除这两个空目录后，原地建册成功。建议在提示中补齐这一步，明确只移除经确认由本次建册创建且仍为空的目录。`tests/engine/test_project_mode.py:1286` 已验证拒绝时保留现场，还应按提示操作一次并断言重试成功。

## P2/P3 backlog

- **P2 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:463`**　拒绝前获取写锁会留下新文件。实测旧格式现场缺少锁文件时，HEAD 正确拒绝并保留全部原有内容，但会新增 `.mtg-vault/vault.sqlite3.lock`。另用只含既有 `deck_lists.py` 的项目对照，基线拒绝后没有新增路径，HEAD 会留下 `.mtg-vault/` 及锁文件。建议对可直接判定的拒绝先做只读检查，实际恢复仍在写锁内复核。