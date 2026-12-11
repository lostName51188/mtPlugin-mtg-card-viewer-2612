## 审查头

- HEAD：`9cf0091cf772334141e0f7b35e31b081a11cb650`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T02:01:37Z

## 总体裁决

**FAIL**

逐文件审完 `git diff 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD`，涉及 `docs/ARCHITECTURE.md`、`card_vault/cli.py`、`card_vault/projections.py` 和 `tests/engine/test_project_mode.py`。`git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的输出见审查头，审查时间对应 18:01:37 PST（12-10）／ 10:01:37 CST（12-11）。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回指定基线，同范围 `git diff --stat` 显示 4 个文件、328 行新增、43 行删除，`git diff --check` 通过。隔离副本中 `npm run test:py` 通过 111 项，`npm run test:js` 通过 175 项，`npm run validate` 零违规。现有测试覆盖了新版首次建册中断重跑和手改投影保留。额外故障注入确认，基线的默认布局中断可由 HEAD 恢复，但仍有两种情况会回滚别库已提交的投影，另有一处旧版嵌套布局无法恢复。三项复现均无需外部编辑器参与。原检出前后均干净。

## P0/P1 findings

**3**

1. **P1** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:338`。旧清单只凭备份目录同级没有其他 `*.sqlite3` 就进入回滚，漏掉了 CLI 支持的自定义数据库文件名。实测用基线创建 `storage/a.db`，提交 `Forest ×3` 后在清除 `pending` 前退出。用 HEAD 在同目录初始化 `b.sqlite3` 时，A 的数据库仍有 3 张 Forest，但其牌册投影里的 Forest 被回滚，A 的 `pending` 也被删除。B 最终仍初始化失败，A 的投影审计报 `EXTERNAL_DRIFT`。应在动投影前用旧清单的 `vault_id`、暂存库和目标路径证据核实这是本库的首次建册。证据不足时保留现场。现有跨库测试只覆盖了 `a.sqlite3`。

2. **P1** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:416`。新版清单能证明中断事务的原目标，但恢复只检查 A 的目标库和默认库是否存在。同一项目使用不同数据库目录时，两库的写锁也彼此独立。实测让 A 在发布前退出，再让项目配置指向的 B 以 `--force-overwrite` 完成建册并通过投影审计。重跑 A，在恢复结束后中断，B 已登记的四个投影路径已被删除，B 的审计随即失败。应在共用投影的项目锁内核验当前归属。发现已发布的 B 占用该投影目录时，应保留 A 的 `pending` 和 B 的投影。

3. **P1** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:354`。旧清单恢复只清理 `docs/套牌` 和 `docs`，遗漏了会阻止重试的空父目录。实测用真实基线以 `--docs-dir vault/notes` 建册，在所有投影完成、正式数据库改名前退出。HEAD 用相同参数重跑，回滚了投影和配置，却留下空的 `vault/`。随后报「项目含已有牌册文件，请换目录」，继续重跑仍失败。确认旧事务归属后，应清理能证明由该次建册创建的空父目录，并用基线实际生成的嵌套中断记录补回归测试。现有旧版测试只从新版清单移除字段。

## P2/P3 backlog

无