## 审查头

- HEAD：`b7377c6034acd28af644b4bfde69c3d0a246c5e5`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-10T17:22:04Z

## 总体裁决

**FAIL**

逐文件审完指定范围内 `card_vault/cli.py`、`card_vault/projections.py` 和 `tests/engine/test_project_mode.py` 的全部改动。实际执行了 `git rev-parse HEAD`，输出见审查头。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 输出与基线相同。`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 3 个文件、增加 128 行、删除 34 行，`git diff --check` 通过。审查时间取自 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，对应 09:22:04 PST（12-10）／01:22:04 CST（12-11）。在临时副本中，`npm run test:py` 通过 104 项，`npm run test:js` 通过 175 项，`npm run validate` 扫描 83 个文件、0 违规。故障注入确认基线在正式发布前中断后报「孤立 pending」，HEAD 能恢复该测试窗口，也能保留重跑前已手改的 `deck_lists.py`。补充实测复现了以下三项阻塞问题。原工作树审查前后均干净。

## P0/P1 findings

**3**

1. **P1 · `card_vault/cli.py:310`** 恢复会回滚同一备份目录下其他库的事务。实测让自定义路径的已发布库完成 `binder add Forest` 的提交，再在清除 `pending` 前中断。用同目录下另一个数据库文件名执行 `init`，会把原库的 Markdown 恢复到加牌前并清除原 `pending`。原库数据库仍保留该事务，但投影审计由干净变为两处 `EXTERNAL_DRIFT`。并发实测也显示，两个数据库文件名会持有不同的锁，后一个 `init` 能在前一个仍运行时消费它的 `pending`。建议在回滚前验证首次建册身份及原数据库、项目和投影路径，只在覆盖原事务的写锁内处理。旧清单无法确认归属时保留现场。

2. **P1 · `card_vault/projections.py:410`、`card_vault/cli.py:327`** 首次投影写入期间中断，重跑仍无法建册。在第一份 Markdown 的临时文件写完、正式文件替换前强退，`vault/` 中只剩临时文件。HEAD 第一次重跑清掉 `pending`，随后报告「项目含已有牌册文件，请换目录」。第二次重跑得到同样错误，正式库始终未生成。建议在写入前登记本次投影临时文件，使恢复能够清理这些残留，并在清理成功后再移除 `pending`。补上正式投影替换前的故障注入测试。

3. **P1 · `card_vault/cli.py:294`** 恢复时校验与删除之间的外部保存会被静默丢弃。实测在回滚 `我的牌册.md` 的摘要校验通过后、删除前暂停，另一个进程保存一条手工备注。恢复继续后 `init` 返回成功并发布数据库，备注消失。建议先将实际文件原子移动到可恢复位置，再校验移走的内容。发现漂移时保留该版本并报 `EXTERNAL_DRIFT`，恢复原路径时避免覆盖随后保存的版本。

## P2/P3 backlog

- **P2 · `card_vault/cli.py:304`、`card_vault/cli.py:419`** `init --no-sync` 在拒绝参数前已经执行恢复。实测首次建册在创建任何投影目录前中断，随后用户创建空的 `vault/套牌`。执行 `init --no-sync` 最终报「init 必须同步初始投影」，但用户创建的目录和 `pending` 均已被删除。建议先校验参数，再依据本次事务的目录创建记录进行清理。