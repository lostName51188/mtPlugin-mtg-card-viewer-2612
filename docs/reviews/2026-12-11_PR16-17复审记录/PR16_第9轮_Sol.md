## 审查头

- HEAD：`8d59b74d450169a9a799f9cae0f8dc016207817f`
- 基线：`a124b53e09ede3282025a30625000a0d1c100773`
- 审查时间：2026-12-11T03:46:19Z

## 总体裁决

**PASS**

逐文件审完 `docs/ARCHITECTURE.md`、`card_vault/cli.py`、`card_vault/projections.py` 和 `tests/engine/test_project_mode.py` 的指定差异。新版首次建册在投影替换前或数据库发布前中断后均可重试，覆盖了嵌套投影目录。恢复保留目录和手改的投影，外部修改返回带逻辑路径的 `VaultError(EXTERNAL_DRIFT)`。基线生成的真实旧格式记录会报出记录目录和手动处理步骤，已有文件逐字节保留。双库隔离实测确认，第二个库建册时第一个库已提交的投影和 pending 均保持原样。自定义库名的普通写入在提交前和提交后中断，两版恢复结果一致。合并后保留了 `init --no-sync` 提前拒绝、`binder apply` 的文件与标准输入读取、建册具名临时文件及写入和回滚的结构化报错。实际执行了 `git rev-parse HEAD`、`git merge-base HEAD a124b53e09ede3282025a30625000a0d1c100773`、`git diff --stat a124b53e09ede3282025a30625000a0d1c100773 HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。合并基点等于基线，差异为 4 个文件、增加 408 行、删除 53 行，审查时间对应 `19:46:19 PST（12-10）／ 11:46:19 CST（12-11）`。`git diff --check` 通过。隔离副本中 `npm run test:py` 通过 130 项，`npm run test:js` 通过 210 项，额外牌册批处理套件通过 12 项，`npm run validate` 为 0 违规，构建及 SHA-256 校验通过。原检出保持干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** [cli.py:481](/private/tmp/claude-502/s/767411113609/scratchpad/rv16p/plugins/mtg-card-viewer/engine/card_vault/cli.py:481) 旧格式现场若缺少锁文件，`init` 会在拒绝前新建一个空锁文件。用基线生成中断记录并模拟从备份恢复时漏带锁文件，复现了该副作用，原有投影、备份和 pending 的内容均保持原样。建议加锁前只读识别并拒绝旧格式记录，实际恢复仍在写锁内复核。
- **P3** [cli.py:432](/private/tmp/claude-502/s/767411113609/scratchpad/rv16p/plugins/mtg-card-viewer/engine/card_vault/cli.py:432) 项目根目录下的套牌文件名匹配仍会把目录当作已有牌册文件。仅创建空目录 `01_notes.txt/empty/` 后运行 `init`，实测返回「项目含已有牌册文件，请换目录」。建议套牌文件名匹配只计入实际文件。