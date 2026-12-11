## 审查头

- HEAD：`0f213c18e660b13f4da3ee9b2603e6bd149d2a88`
- 基线：`9cebd96204fdb4fbc4f107deaf5b5c3c8096f579`
- 审查时间：2026-12-11T05:45:49Z（21:45:49 PST（12-10）／13:45:49 CST（12-11））

## 总体裁决

**FAIL**

发现 1 条可复现的 P1：迁移重试等待写锁期间保存配置，会让引擎按旧目录验收、按新配置报成功。已逐文件核对 5 个引擎模块、3 个测试文件、项目技能和 28 份文档。历轮所报的快路单读事务、无锁时复制、补锁后重抄、热日志仅在副本回滚、提交后 checkpoint 异常保留成功回执、显式 checkpoint 复核残留日志，以及迁移合并成功后清除 pending，均有对应实现和通过的测试。备份说明已覆盖持续停写、检查日志、整组移开主库与附属文件，以及旧 schema 的处理。迁移重试已在打开原库前复核待恢复文件、全部登记投影和预检时看到的配置，覆盖前也会逐个复核。`2790b38` 所报的“预检后才保存配置”已闭合，下面的失败发生在预检之前。`viewer snapshot` 的提示优先级、本人及牌友槽位、GC 标记和套牌输出与 JS 逻辑一致。`git show --remerge-diff 2879866` 确认唯一冲突是测试导入行，合并结果保留了双方导入。`npm run test:py` 通过 163/163，Node 20.20.1 下 `npm run test:js` 通过 255/255，含 Scryfall 限流、面板预热自愈和 5 项 MCP 生命周期测试。`npm run validate` 扫描 120 个文件，0 违规。`git rev-parse HEAD` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'` 的输出见审查头。`git merge-base HEAD 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579` 输出与基线相同。`git diff --stat 9cebd96204fdb4fbc4f107deaf5b5c3c8096f579 HEAD` 汇总为 37 个文件、增加 1931 行、删除 167 行。测试和复现均使用临时项目，审查后 `git status --porcelain` 输出为空。

## P0/P1 findings

**1**

1. **P1 · 迁移重试可能用旧投影目录验证新配置，并清除 pending。** `plugins/mtg-card-viewer/engine/card_vault/migrate.py:281` 在取得写锁、复制数据库后才读取配置摘要，而 `config.py:124` 已在等待写锁前读取配置并据此确定 `p.docs`。两次读取可以对应不同版本。实测使用仓库夹具在迁移提交后中断，保留 pending，再启动独立 CLI 进程重试。进程等待真实写锁时，将 `docs_dir` 从 `vault` 改为 `vault-new`，然后释放锁。命令退出码为 0，返回新事务号和 `reconciled_config: true`，主库字节改变，pending 被删除。紧接着运行 `audit --check-projections`，新目录下的 `套牌总览.md`、`我的牌册.md` 和 `套牌` 均报 `EXTERNAL_DRIFT`。对照组在命令启动前保存完全相同的配置，重试正确拒绝并保留 pending。这个窗口覆盖整个等锁和复制过程，早于业主已接受的两处毫秒级窗口。建议从用于解析 `Paths` 的同一份配置字节取得摘要，在写锁内核对，并将该摘要沿用到打开原库前的整组复核。回归测试应断言等锁期间改配置会返回 `EXTERNAL_DRIFT`，且主库、日志和 pending 均保持原样。

## P2/P3 backlog

- **P2 · 插件仓库自身的忽略规则和校验器漏掉了回滚日志。** 项目 `init` 回执已推荐忽略 `*-journal`，但仓库根 `.gitignore:12` 和 `scripts/validate.mjs:38` 仍只覆盖主库、WAL、SHM 和锁文件。实跑 `git check-ignore --no-index` 时，`example.sqlite3-journal` 未命中。建议两处同步补上 `*.sqlite3-journal`。