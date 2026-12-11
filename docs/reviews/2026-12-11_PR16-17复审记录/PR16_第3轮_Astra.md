## 审查头

- HEAD：`9cf0091cf772334141e0f7b35e31b081a11cb650`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-11T02:01:23Z（18:01:23 PST（12-10）／10:01:23 CST（12-11））

## 总体裁决

**FAIL**

已逐文件审完 `docs/ARCHITECTURE.md`、`plugins/mtg-card-viewer/engine/card_vault/cli.py`、同目录的 `projections.py` 和 `tests/engine/test_project_mode.py`。`git rev-parse HEAD` 与 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的输出见审查头。`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 返回该基线。`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 4 个文件，新增 328 行、删除 43 行。在 HEAD 的临时副本运行 `npm run test:py`、`npm run test:js`、`npm run validate`，分别通过 111 项、175 项，校验扫描 83 个文件、0 违规。新增测试覆盖了 HEAD 写入嵌套投影时中断后重试成功的路径，但另外两项故障注入实际复现了下列 P1。审查结束时 `git status --short --untracked-files=all` 输出为空。

## P0/P1 findings

**2**

1. **P1 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:338`**　恢复程序会撤回另一个库已经提交的普通写入。普通写入的清单至今仍无 `operation`，会进入旧版首次建册分支；该分支仅用 `*.sqlite3` 查找同目录的其他库。实测以受支持的 `--db` 参数创建 `a.db`，加入 3 张 Forest，在提交完成、删除 pending 前强退。此时查询 A 库得到 3 张。随后对同目录的 `b.sqlite3` 运行 `init`，B 建册失败，但 A 的《我的牌册.md》已退回加牌前的内容，A 的 pending 也被删除，A 的投影审计随即报 `EXTERNAL_DRIFT`。现有跨库测试只用了 `a.sqlite3`，恰好命中后缀检查。建议在修改任何投影前，只读核对备份快照的 `vault_id` 和初始化状态，并用配置投影或暂存库证据确认目标归属。快照已初始化或无法绑定目标时，保留全部文件和 pending。将 `a.db` 场景加入回归测试。

2. **P1 · `plugins/mtg-card-viewer/engine/card_vault/cli.py:354`**　基线留下的嵌套投影可在归属明确时仍永久卡住。实测用真正的基线代码在空项目以 `vault/notes` 为投影目录建册，全部投影写完后、正式库发布前强退。用 HEAD 和原参数连续重试两次，均报「项目含已有牌册文件，请换目录」。旧版分支只清理 `vault/notes/套牌` 和 `vault/notes`，留下空的 `vault`，随后目标检查拒绝继续，pending 始终存在。现有旧版兼容测试只使用默认的单层目录。本例的清单含首次创建的配置，其内容可核对目标路径，且基线在无配置时明确拒绝已有 `vault` 的项目。建议利用这两项证据确认该祖先目录由本次建册创建，按深度清理已证实归属的空目录，并用真实基线生成的嵌套现场验证升级重试。

## P2/P3 backlog

- **P2 · `cli.py:465`**　`init --no-sync` 在参数校验前执行恢复。实测该命令返回「init 必须同步初始投影」时，原有 pending、配置和已写投影都已删除，正式库仍不存在。可将这项参数校验移到恢复之前。
- **P2 · `projections.py:411`**　首次建册的具名临时文件使用 `open("xb")`，新投影继承进程 umask。实测 `deck_lists.py` 权限为 `0644`，基线的 `NamedTemporaryFile` 创建模式为 `0600`。可在独占创建具名文件时显式指定 `0600`，保留原权限行为。
- **P2 · `plugins/mtg-card-viewer/engine/card_vault/config.py:124`**　首次发布中断后，若用户将配置投影 `.mtg-vault.json` 改成无效 JSON，重跑会在进入恢复前返回 JSON 解析错误。实测手改内容得到保留，但缺少要求的 `EXTERNAL_DRIFT` 诊断。可在能够核实 pending 归属时，把配置摘要不符报告为投影漂移。