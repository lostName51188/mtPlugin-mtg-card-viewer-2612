## 审查头

- HEAD：`61f841b7833411758b167d623d75186485b01b7d`
- 基线：`a124b53e09ede3282025a30625000a0d1c100773`
- 审查时间：2026-12-11T03:58:15Z（12-10 19:58:15 PST／12-11 11:58:15 CST）

## 总体裁决

**PASS**

已逐文件审完 `docs/ARCHITECTURE.md`、`cli.py`、`projections.py`、`test_binder_suite.py` 和 `test_project_mode.py` 的全部差异。`git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的输出见上。`git merge-base HEAD a124b53e09ede3282025a30625000a0d1c100773` 返回基线原值，`git diff --stat a124b53e09ede3282025a30625000a0d1c100773 HEAD` 显示 5 个文件、增加 412 行、删除 54 行。  
实测新版 `init` 在嵌套投影替换前强退、正式库发布前强退，以及回滚途中再次强退后，均可重跑建册。手改投影得到含路径的 `EXTERNAL_DRIFT`，编辑内容和 pending 均保留。`init --no-sync` 在恢复前退出。另一个独立项目执行 `init` 后，带已提交 pending 的自定义库及其投影内容逐文件相同；原库随后正常清除 pending，库存仍为 3 张。合并后，回滚和写入处的 `VaultError`、`binder apply` 输入读取、首次建册具名临时文件写入均保留。用真实基线程序制造的两处中断现场，HEAD 均返回记录目录和手动处理步骤，逐项比对路径、文件内容及修改时间全部相同。  
`8d59b74` 至 HEAD 仅新增一个测试收集修复提交。已复现基线在 Python 3.10 收集时的 `AssertionError`。在隔离检出运行 `npm run test:py` 及其等价的指定解释器命令，Python 3.10、3.11、3.12、3.13、3.14 各通过 130 项。逐一对照源码用例 ID，含 12 项 binder 测试，每项恰好收集一次。`npm run test:js` 通过 210 项，`npm run validate` 扫描 93 个文件、0 违规。原工作树审查前后均干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:432`。根目录的套牌文件名匹配仍会命中目录。实测空项目仅含空目录 `01_misc.txt/` 时，`init` 报“项目含已有牌册文件”。建议对两组 `.txt` 匹配结果使用 `is_file()` 过滤，使其符合只看文件的裁决。
- **P3** · `tests/engine/test_binder_suite.py:9`。新建的 `TestLoader` 未继承外层的 `testNamePatterns`。实测用 `-k test_init_no_sync_preserves_interrupted_publication` 单选时运行了 13 项，额外执行全部 12 项 binder 测试。建议把外层过滤条件传给新 loader。全量测试的数量和结果均正确。