## 审查头

- HEAD：`64806a3f63c573c8da8a74af4c25bfc5423677c7`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-10T17:40:12Z（09:40:12 PST（12-10）／01:40:12 CST（12-11））

## 总体裁决

**FAIL**

上一轮三条 P1 中，**①跨库误回滚已闭合**，另一库的 `init` 会在改动投影前拒绝不属于自己的 pending，回归测试也核对了原库投影和备份内容。**②投影写入中断仅在默认目录闭合**，合法的嵌套目录仍能让重跑连续失败。**③并发保存丢失未闭合**，在临时牌册上复现了两种 `init` 返回成功、pending 已清除、外部保存内容却已丢失的情况。已逐文件读完基线到 HEAD 的全部 diff。`git rev-parse HEAD` 输出见审查头，`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 输出与基线完全相同，`date -u '+%Y-%m-%dT%H:%M:%SZ'` 输出见审查时间。`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 显示 `cli.py`、`projections.py`、`tests/engine/test_project_mode.py` 分别涉及 176、45、222 行，合计新增 400 行、删除 43 行。`npm run test:py` 通过 113 项，`npm run test:js` 在同一 HEAD 的临时检出通过 175 项，`npm run validate` 扫描 83 个文件、0 违规。审查前后工作树状态均为空，无提交。

## P0/P1 findings

**4**

1. **P1 · 跨文件系统回退会删除刚保存的投影。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:323`。收到 `EXDEV` 后，恢复程序按路径读取并核对内容，再按同一路径删除文件或覆盖旧值。实测注入 `EXDEV`，让编辑器在核对后原子保存新版 `我的牌册.md`，随后 `init` 成功、pending 消失，整个临时项目中找不到保存的内容。现有跨卷测试只覆盖无人并发保存的情况。同样的先核对后删除也仍在 `cli.py:573` 的异常回滚中，注入数据库发布失败后同样复现了编辑丢失。建议两处共用恢复逻辑，在投影所在卷先原子移走文件，再处理实际移走的版本；无法安全移走时保留文件和 pending。

2. **P1 · 同一文件系统上，已打开的文件句柄仍可保存到即将被删除的文件。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:352`。恢复程序移走投影并在第 331 行读取内容，但编辑器原先打开的句柄仍指向该文件。实测在读取后通过该句柄追加并 `fsync`，恢复随后删除了文件的最后一个目录项。`init` 成功、pending 消失，保存的字节无处可找。现有测试覆盖的是编辑器替换路径的保存方式。建议在事务备份中保留被移走文件的原始 inode 和对应路径，让通过旧句柄完成的保存仍可找回，并为这种保存方式补回归测试。

3. **P1 · 嵌套投影目录留下空父目录，建册无法重试。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:356`。实测 `--docs-dir <项目>/vault/notes` 可以正常建册并通过审计。在首次写入 `套牌总览.md` 的替换点强退后，恢复删除了 `notes`，却留下本次建册创建的空 `vault`。第 442 行将其判为已有牌册，连续两次重跑均报「项目含已有牌册文件，请换目录」，pending 始终存在。建议记录本次实际创建的各级投影目录，恢复时由深到浅仅删除其中仍为空的目录，并用该嵌套布局验证重试。

4. **P1 · 不支持硬链接时，普通写事务的恢复会移走正式投影并持续失败。** `plugins/mtg-card-viewer/engine/card_vault/projections.py:423`。`binder add` 中断后，恢复先移走 `我的牌册.md`，再依赖 `os.link` 将旧内容放回。实测用 `ENOTSUP` 模拟文件系统拒绝硬链接，连续两次 `backup create` 均失败，正式投影路径两次均不存在，pending 和移走的文件仍在。建议为不支持硬链接的卷提供不会覆盖并发保存的恢复方式；若当前平台无法做到，应在移走正式投影前检测并退出。回归测试应核对失败后的正式路径及再次执行的结果。

## P2/P3 backlog

- **P2 · 无效参数会先执行恢复。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:487`。实测在首次发布中断后运行 `init --no-sync`，命令报参数错误，但先前的投影目录及 pending 已被清除。建议在恢复前校验 `--no-sync`。
- **P2 · 新建投影的默认文件权限放宽。** `plugins/mtg-card-viewer/engine/card_vault/projections.py:411`。基线使用默认 `0600` 的临时文件。改用 `temp.open("xb")` 后，在 `umask 022` 下实测新建 `我的牌册.md` 为 `0644`。建议创建定名临时文件时显式使用 `0600`，再沿用已有目标文件的权限。
- **P2 · 升级前已经中断的建册仍需人工恢复。** `plugins/mtg-card-viewer/engine/card_vault/cli.py:368`。基线生成的 manifest 缺少 `operation` 和 `init_destination`，当前实现会保留现场并继续报「孤立 pending」。建议在错误中指出缺失的归属信息、备份位置及人工核对步骤。