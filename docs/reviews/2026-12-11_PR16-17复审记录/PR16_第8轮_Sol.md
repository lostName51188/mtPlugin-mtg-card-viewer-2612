## 审查头

- HEAD：`4f39e4ddb228b29c856eaa195ba6e0688f2d1f47`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T03:30:55Z

## 总体裁决

**PASS**

逐文件审完 `docs/ARCHITECTURE.md`、`card_vault/cli.py`、`card_vault/projections.py` 和 `tests/engine/test_project_mode.py` 的全部改动。实际执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，结果见审查头，取时对应 `19:30:55 PST（12-10）／11:30:55 CST（12-11）`。`git merge-base HEAD <基线>` 返回指定基线，`git diff --stat <基线> HEAD` 显示 4 个文件、增加 407 行、删除 53 行，`git diff --check <基线> HEAD` 通过。隔离运行 `npm run test:py`、`npm run test:js` 和 `npm run validate`，分别通过 116 项测试、175 项测试和 83 个文件的校验。补测投影及数据库发布前后共 10 个 `SIGKILL` 时点，均能恢复并通过投影审计。嵌套投影目录下同库并发重试只发布一份数据库，`init --no-sync` 保留现场，手改投影报 `EXTERNAL_DRIFT` 并保留。独立库建册未改动另一库已提交的投影和 `pending`，自定义库名的普通写入未被误判为首次建册，提交前后两种普通写入中断的恢复结果均与基线一致。真实基线生成的旧格式记录会报出记录目录和手动处理步骤，全部已有文件原样保留，缺失锁文件的情况见下方 backlog。审查前后工作树均干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** `plugins/mtg-card-viewer/engine/card_vault/cli.py:444` 旧格式拒绝路径会在锁文件缺失时创建空锁文件。用基线在首次替换投影前强退，移除 `.mtg-vault/vault.sqlite3.lock` 后用 HEAD 重跑，命令报出旧格式错误，且快照仅新增该锁文件。建议在缺锁且确认遇到旧格式 `pending` 时直接给出同一错误。
- **P2** `plugins/mtg-card-viewer/engine/card_vault/cli.py:400` 项目根目录的套牌文本匹配仍会把空目录识别成已有牌册文件。实测项目只含名为 `01_empty.txt` 的空目录时，`init` 报「项目含已有牌册文件，请换目录」。建议对两个 `.txt` glob 的匹配结果使用 `is_file()`，落实只检查文件的裁决。