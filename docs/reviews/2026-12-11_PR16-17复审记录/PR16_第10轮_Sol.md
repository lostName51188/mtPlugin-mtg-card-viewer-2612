## 审查头

- HEAD：`61f841b7833411758b167d623d75186485b01b7d`
- 基线：`a124b53e09ede3282025a30625000a0d1c100773`
- 审查时间：2026-12-11T03:54:29Z

## 总体裁决

**PASS**

实际执行了 `git rev-parse HEAD`、`git merge-base HEAD a124b53e09ede3282025a30625000a0d1c100773`、`git diff --stat a124b53e09ede3282025a30625000a0d1c100773 HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。合并基点等于所列基线，审查时间对应 19:54:29 PST（12-10）／11:54:29 CST（12-11）。逐文件读完 `ARCHITECTURE.md`、`cli.py`、`projections.py`、`test_binder_suite.py` 和 `test_project_mode.py` 的全部差异，共 5 个文件、增加 412 行、删除 54 行。基线复现了强退后重跑仍报「孤立 pending」。HEAD 在嵌套投影替换前、数据库发布前等位置注入 `SIGKILL` 后均可重跑建册，同库并发重试也等到写锁释放后完成恢复。回归测试确认已提交投影、自定义库名的普通事务、手改投影和 `init --no-sync` 路径均符合裁决。普通写入中断后，基线和 HEAD 都恢复了相同的投影字节和库存数量。两份由真实基线生成的旧格式现场均收到带记录目录和手动步骤的报错，重试前后快照一致。合并处保留了结构化 `VaultError`、具名临时文件及 `binder apply` 的文件和标准输入路径。基线在 Python 3.10 全量收集时复现 `AssertionError`。HEAD 在 Python 3.10 至 3.14 各通过 130 项，逐项比对测试 ID 无重复或遗漏，含 12 项 binder 测试。`npm run test:py` 通过 130 项，`npm run test:js` 通过 210 项，`npm run validate`、`npm run build` 和构建产物 SHA-256 校验均通过。工作树核对结果干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** `cli.py:481`。旧格式中断现场若缺少锁文件，`init` 会先新建 `vault.sqlite3.lock`，随后才报旧格式错误。已复现新增文件，原有文件字节和权限均保留。建议在写锁前只读识别并拒绝旧格式记录，实际恢复仍在写锁内复核归属。
- **P3** `cli.py:432`。项目根目录只有一个名为 `01_empty.txt` 的空目录时，`init` 仍报「项目含已有牌册文件」。建议让根目录的套牌文件匹配也筛选实际文件，使这两处检查符合空目录裁决。