## 审查头

- HEAD：`2790b38292c1fda81a578a056a14a2a569df30a4`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:36:30Z（21:36:30 PST（12-10）／13:36:30 CST（12-11））

## 总体裁决

**FAIL**

发现 1 条可复现的迁移重试 P1。其余历史问题已核实闭合：快路径持共享锁并贯穿单一读事务，缺锁时复制、补锁后重复制，热日志只在副本回滚；普通写入和迁移均在提交后保留成功回执并附 checkpoint 警告；checkpoint 成功后清除迁移 `pending`，显式 `checkpoint` 会在写锁内清理并复核残留日志。备份说明已覆盖持续停写、旧库及还原时整组移开主库和附属文件。普通投影已在打开原库前整体复核，覆盖前也会逐个核对；遗漏的是下述配置文件。`viewer snapshot` 的提示优先级、本人及牌友套牌重叠规则、GC 标记和套牌清单与现有 JS 一致；按设计分轨，本 HEAD 交付引擎命令，面板仍调用三次。逐文件核对了 5 个引擎模块、3 个测试文件、架构与技能说明、设计和审核记录。实际执行 `git rev-parse HEAD` 得到上列提交，`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 返回基线本身，`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 为 37 个文件、增加 1905 行、删除 167 行，审查时间取自 `date -u '+%Y-%m-%dT%H:%M:%SZ'`。`git show --remerge-diff 2879866` 确认唯一冲突是测试导入行，结果保留双方导入。临时副本中 `npm run test:py` 通过 162/162，Node 20.20.1 下 `npm run test:js` 通过 255/255，覆盖 Scryfall 限流、面板预热自愈及 MCP 生命周期；`npm run validate` 扫描 120 个文件，0 违规。审查前后原工作树均干净。

## P0/P1 findings

**1**

1. **P1 · 迁移重试漏检仍为旧内容的 `.mtg-vault.json`。** `pending_restore_plan` 只把实际内容与旧内容不同的文件加入恢复计划。`preflight_pending` 从这份计划构造复核清单，又在遍历已登记文件时显式跳过配置。因此，中断发生在替换配置之前时，配置即使列在 `pending`，也不会进入打开原库前的 `verify_unchanged`。[migrate.py:267](plugins/mtg-card-viewer/engine/card_vault/migrate.py#L267) · [migrate.py:290](plugins/mtg-card-viewer/engine/card_vault/migrate.py#L290)

   **实测结果。** 在临时 v3 牌册中，让迁移进程在替换配置前退出，确认 `pending` 包含 `repo:.mtg-vault.json`。重试时，在私有副本预检期间保存一次配置，两种结果均已复现。保存有效的新 `docs_dir` 时，迁移返回成功、升至 v5 并清除 `pending`，投影仍写在旧目录，随后的 `audit --check-projections` 报 3 条 `EXTERNAL_DRIFT`。保存无效 JSON 时，迁移返回失败，但原主库字节已改变，原热 `-journal` 和 `pending` 均已消失。两次保存都发生在整体复核开始之前，处于业主裁决的毫秒窗口之外。

   **建议改法。** 在私有副本预检首次读取配置时记录其实际摘要，无论配置是否需要恢复、旧库是否登记过配置，都将该摘要纳入打开原库前的整体复核。摘要变化即返回 `EXTERNAL_DRIFT`。增加一项在替换配置前中断、重试预检期间保存配置的回归测试，断言原主库、热日志、`pending` 和投影均保持保存时的字节。

## P2/P3 backlog

无