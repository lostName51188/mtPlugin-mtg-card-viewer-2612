## 审查头

- HEAD：`530a28e176371bb71969dfa560f6a1ddb09cf08b`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T02:57:42Z

## 总体裁决

**FAIL**

逐文件审完 `docs/ARCHITECTURE.md`、`cli.py`、`projections.py`、`test_project_mode.py` 的全部差异。`git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的实测输出见审查头，审查时间对应 `18:57:42 PST（12-10）／10:57:42 CST（12-11）`。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回指定基线，`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 4 个文件、434 行新增、44 行删除，`git diff --check` 通过。临时副本中，`npm run test:py` 通过 115 项，`npm run test:js` 通过 175 项，`npm run validate` 扫描 83 个文件、0 违规。定向实测确认两个独立项目互不影响，自定义库名的普通写入在提交前后中断均与基线恢复一致，`init --no-sync` 保留现场，同库四路并发重跑仅一路建册成功。新版写到一半及旧版投影写完后中断均可恢复，但旧版写到一半仍会阻断建册。原工作树无改动。

## P0/P1 findings

**1**

- **P1** `plugins/mtg-card-viewer/engine/card_vault/cli.py:371–398`。旧版在投影原子替换前强退，遗留的随机临时文件会阻断重跑。用真实基线在 `套牌总览.md` 的 `os.replace` 前强退后，分别用 HEAD 重跑默认 `vault/` 和嵌套 `vault/notes/`。两次均已回滚 `deck_lists.py`，随后退出 1 并报「项目含已有牌册文件，请换目录」，正式库未建成，`pending` 仍在。将临时文件移出投影目录后，两次重跑均成功且投影审计通过。现有旧版嵌套测试在正式库发布前才强退，彼时投影临时文件已完成替换。建议在确认旧事务归属并验证所有目标投影后，允许重跑复用残留目录，保留归属不明的文件，并补测真实基线在投影替换前强退的情形。

## P2/P3 backlog

- **P2** `plugins/mtg-card-viewer/engine/card_vault/cli.py:657`。目录在事务开始时不存在，就会被登记为本次创建。实测新版在写首个投影前强退，进程退出后由用户创建空 `vault/` 并设为 `0700`，重跑删除并重建了该目录，inode 变化，权限变为 `0755`。建议仅清理有实际创建证据且身份匹配的空目录，保留归属无法确认的目录。