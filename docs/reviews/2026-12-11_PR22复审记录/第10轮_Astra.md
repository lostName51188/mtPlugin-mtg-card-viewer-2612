## 审查头

- HEAD：`600d57188509ae8c0e75fedc15eb979b379c8f14`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:57:57Z

## 总体裁决

**PASS**

历轮列出的 P1 均已闭合。快路径只在持有共享锁、库头符合回滚日志格式且无 `-wal`、`-journal` 时直读原库，整条命令共用一个只读事务。缺锁时读取副本，复制后补拿到锁会重新复制。真实热日志和未合并 WAL 的测试均核对了查询结果及原件字节。普通写入和迁移提交后遇到 checkpoint 异常，均保留事务号并返回 `WAL_NOT_CHECKPOINTED`；迁移在 checkpoint 成功后即清除 `pending`，显式 `checkpoint` 会在写锁内处理残留日志并复核。迁移重试先在私有副本校验，再于读写打开原库前复核配置、待恢复文件和已登记投影，逐个覆盖前再次核对摘要。缺失空套牌目录的用例已能迁移到 schema 5 并清除 `pending`。恢复说明已覆盖主库与三种附属文件整组移开，拷贝说明已覆盖旧库备份及保持停写至复制或 `git add` 完成。另用含本人和牌友套牌的临时库，将 `viewer snapshot` 与实际 JS `loadDictionary` 深比较，4 个牌名和 2 副套牌的完整输出一致。重演 `2879866` 合并仅出现测试导入行冲突，两边导入均保留。逐文件审阅了五个引擎模块、三份测试、校验脚本、忽略规则、技能与文档；PR 16/17 最终 Sol 报告的 SHA-256 均与回执一致。实际执行 `git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，输出见审查头，对应 21:57:57 PST（12-10）／13:57:57 CST（12-11）。`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 返回所列基线，`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 显示 39 个文件、新增 1946 行、删除 168 行。隔离检出中 `npm run test:py` 通过 164 项，Node 20.20.1 下 `npm run test:js` 通过 255 项，覆盖 MCP 生命周期、Scryfall 限流和面板预热自愈；`npm run validate` 扫描 120 个文件，0 违规。原工作树最终干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** `plugins/mtg-card-viewer/engine/card_vault/projections.py:435`。Git 分发时缺失已登记的空 `vault/套牌` 目录，迁移重试已能成功，但随后按文档运行 `audit --check-projections` 或 `sync --check`，两者仍以退出码 1 对该目录报 `EXTERNAL_DRIFT`。基线和 HEAD 均已复现，仅补回空目录后两项检查即通过。建议让投影核验沿用迁移预检对缺失空目录的判定，并在 `tests/engine/test_project_mode.py:683` 清除 `pending` 的断言后核对这两个命令。