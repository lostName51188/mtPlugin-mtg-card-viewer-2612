## 审查头

- HEAD：`1ac8f321f4c099344aea62d0d719883450dd1868`
- 基线：`108daa68c8fd2ca5d0711e4feb0e342a7daf4772`
- 审查时间：2026-12-10T17:18:39Z（09:18:39 PST（12-10）／01:18:39 CST（12-11））

## 总体裁决

**PASS**

已执行 `git rev-parse HEAD`、`git merge-base HEAD 108daa68c8fd2ca5d0711e4feb0e342a7daf4772` 和 `date -u '+%Y-%m-%dT%H:%M:%SZ'`，merge-base 与审查头所列基线完全一致。`git diff --stat 108daa68c8fd2ca5d0711e4feb0e342a7daf4772 HEAD` 返回 4 个文件、增加 48 行、删除 11 行。已逐文件核对完整差异：`queries.py` 在同一条 `SELECT` 中读取槽位与套牌归属、标题、简称和作者，`vault_client.mjs` 据此分组；`test_project_mode.py` 覆盖真实 CLI 转换，`vault_client.test.mjs` 覆盖内存套牌表仍为旧值时的普通查询。在临时牌册中串联真实引擎与 Node 复测，转换前已缓存的牌在既有 10 秒有效期内仍显示旧值，模拟缓存到期后，普通查询即返回本人正版、新标题和 `owned=true`。生产改动只读取快照并在内存分组，未发现并发或中断会造成牌册丢失、损坏的路径。HEAD 临时副本中 `npm run test:py` 通过 103 项，`npm run test:js` 通过 176 项；`npm run validate` 扫描 83 个文件，0 违规。审查前后工作树均干净。

## P0/P1 findings

**0**

无

## P2/P3 backlog

- **P2** · `plugins/mtg-card-viewer/core/vault_client.mjs:278`。文档支持宿主通过 `cliCommand` 指定查询引擎。用基线格式模拟该引擎时，`deck list` 明确返回本人套牌，但 `card lookup` 的槽位缺少新增字段。实测即使强制刷新，本人正版仍被归入牌友组，返回 `owned=false`，且缺少标题。同包引擎不受影响。建议在槽位缺少归属字段时明确报告查询引擎版本不兼容，并补一条自定义命令回归测试。