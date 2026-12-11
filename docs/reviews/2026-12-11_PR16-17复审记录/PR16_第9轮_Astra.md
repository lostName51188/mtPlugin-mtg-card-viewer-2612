## 审查头

- HEAD：`8d59b74d450169a9a799f9cae0f8dc016207817f`
- 基线：`a124b53e09ede3282025a30625000a0d1c100773`
- 审查时间：2026-12-11T03:43:14Z（19:43:14 PST（12-10）／11:43:14 CST（12-11））

## 总体裁决

**PASS**

已逐文件读完指定基线到 HEAD 的全部差异。故障注入测试确认，首次建册在正式库发布前、投影替换前或嵌套投影目录写入途中被强退，重跑均能建册。手改的投影保留原文，报错包含 `EXTERNAL_DRIFT` 和文件路径。`init --no-sync` 在恢复前退出，另一库执行 `init` 时保留了自定义库名下已提交的事务及其投影。普通写入仍按库 ID 和审计日志判断是否回滚，原有中断恢复测试通过。合并处保留了回滚与写入的 `VaultError`、`binder apply` 输入读取和首次建册具名临时文件。我另外用基线程序实际生成了两份旧格式 pending，HEAD 均报出记录目录和手动处理步骤。重跑前后逐项比对，目录清单、文件内容及文件修改时间均一致。

`git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的输出见审查头。`git merge-base HEAD a124b53e09ede3282025a30625000a0d1c100773` 输出与基线完全相同。`git diff --stat a124b53e09ede3282025a30625000a0d1c100773 HEAD` 实际输出如下。

```text
 docs/ARCHITECTURE.md                               |   5 +
 plugins/mtg-card-viewer/engine/card_vault/cli.py   | 140 ++++++++---
 .../engine/card_vault/projections.py               |  40 ++-
 tests/engine/test_project_mode.py                  | 276 ++++++++++++++++++++-
 4 files changed, 408 insertions(+), 53 deletions(-)
```

在相同 HEAD 的隔离副本执行 `npm run test:py`，130 项通过；`npm run test:js`，210 项通过；`npm run validate` 扫描 93 个仓库文件，0 违规。原工作树审查前后的 `git status --porcelain` 均无输出。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:355`。旧格式报错要求先确认投影没有需要保留的内容，但没有指出原稿可能只存在于备份中。实测基线在已有配置和手写 `我的牌册.md` 的项目执行 `init --force-overwrite`，发布前强退后，工作目录里是新投影，原稿只在清单 `copy` 指向的 `files/2/我的牌册.md`。建议将手动步骤改为先把整个备份目录移出项目留存，再按清单核对原稿。这样也能解除 pending。
- **P3** · `plugins/mtg-card-viewer/engine/card_vault/cli.py:432`。项目根目录的套牌文件名匹配仍会命中目录。实测仅有空目录 `01_空.txt/` 时，`init` 报「项目含已有牌册文件，请换目录」。建议对两种套牌名的 glob 结果检查 `is_file()`，与业主裁定的空目录规则一致。