# 讨论稿 · 版本信息应该记在哪一层：`collector_number` 的边界

- **状态**：讨论稿。**不是实现提案，不请求 schema 编号，不推动实现。**
- **关联**：issue #1 / issue #5
- **范围**：仅讨论数据模型的取舍。文中附带一份"如果确实要扩，可以怎么扩"的参考设计，供对齐口径用。

---

## 1. 要问的问题

v1.2.0 在 `binder_items` 和 `deck_cards` 上都保留了 `collector_number TEXT` 这个字段，说明版本信息已经进入模型。它是**一个槽位一个编号**，表达不了"同一张牌我有 3 张，分别是 2 张英文普通版 + 1 张中文闪卡"。

**问题只有一个**：你们是否计划把这个字段扩展成完整的版本标识（套装 + 编号 + 语言 + 闪卡）？

- **如果计划** —— 本文 §3–§9 是一份副本级三表的参考设计，包含 DDL、约束、迁移步骤与风险。可以按你们的口径任意改写，命名和拆分都不必沿用本文。
- **如果不计划** —— 不需要任何上游改动。我们在本地线自行处理，本文留在本地作为记录，不提交实现。

之所以只问这一句：两条线各自去扩同一个概念，最后会得到两个不兼容的 `collector_number` 语义，那才是真正的麻烦。在扩之前对齐一次，成本最低。

---

## 2. 现状与限制

### 2.1 collector_number 表达不了的东西

| 场景 | `collector_number` 能否表达 |
|---|---|
| 同一槽位有 3 张，全是同一版本 | 能（重复 3 次无意义，但至少不丢信息） |
| 同一槽位 3 张，2 张英文普通 + 1 张中文闪卡 | **不能**（一个字段存不下两组版本 + 语言 + 闪卡） |
| 卡本里同一张牌有不同版本混放 | **不能**（`binder_items` 是 `en_name` 主键，一行一个牌名） |
| 想知道某版本一共持有几张 | **不能**（要遍历所有表解析文本） |
| 想按"我还缺哪个版本"做收集进度 | **不能**（没有版本清单，只有已填的那个） |

### 2.2 为什么不能只加列

给 `deck_cards` 加 `lang`、`finish` 列也不行：一个槽位仍可能有多版本混放，而 `deck_cards` 的主键是 `(deck_id, en_name, role)`，没有"第几份副本"的维度。要么改成一行一副本（推翻现有主键与所有读写路径），要么另开子表（本文参考设计的选择）。

---

## 3. 表设计

### 3.1 DDL

```sql
CREATE TABLE card_printings (
    en_name         TEXT NOT NULL,
    printing_id     TEXT NOT NULL,
    oracle_id       TEXT NOT NULL DEFAULT '',
    set_code        TEXT NOT NULL DEFAULT '',
    set_name        TEXT NOT NULL DEFAULT '',
    set_name_zh     TEXT NOT NULL DEFAULT '',
    collector_number TEXT NOT NULL DEFAULT '',
    rarity          TEXT NOT NULL DEFAULT '',
    released_at     TEXT NOT NULL DEFAULT '',
    finishes        TEXT NOT NULL DEFAULT '',
    has_zhs_image   INTEGER NOT NULL DEFAULT 0 CHECK(has_zhs_image IN (0,1)),
    image_en        TEXT NOT NULL DEFAULT '',
    image_zh        TEXT NOT NULL DEFAULT '',
    fetched_at      TEXT NOT NULL,
    PRIMARY KEY (en_name, printing_id),
    FOREIGN KEY (en_name) REFERENCES cards(en_name)
);

CREATE TABLE deck_card_printings (
    deck_id         TEXT NOT NULL,
    en_name         TEXT NOT NULL,
    role            TEXT NOT NULL,
    printing_id     TEXT NOT NULL,
    lang            TEXT NOT NULL DEFAULT '',
    finish          TEXT NOT NULL DEFAULT '',
    qty             INTEGER NOT NULL CHECK(qty >= 1),
    PRIMARY KEY (deck_id, en_name, role, printing_id, lang, finish),
    FOREIGN KEY (deck_id, en_name, role)
        REFERENCES deck_cards(deck_id, en_name, role) ON DELETE CASCADE,
    FOREIGN KEY (en_name, printing_id)
        REFERENCES card_printings(en_name, printing_id)
);

CREATE TABLE item_printings (
    location        TEXT NOT NULL
        CHECK(location IN ('binder','proxy','transit')),
    en_name         TEXT NOT NULL,
    printing_id     TEXT NOT NULL,
    lang            TEXT NOT NULL DEFAULT '',
    finish          TEXT NOT NULL DEFAULT '',
    qty             INTEGER NOT NULL CHECK(qty >= 1),
    PRIMARY KEY (location, en_name, printing_id, lang, finish),
    FOREIGN KEY (en_name) REFERENCES cards(en_name),
    FOREIGN KEY (en_name, printing_id)
        REFERENCES card_printings(en_name, printing_id)
);
```

字段语义补充：

- `finishes`（`card_printings`）是该版本**可选形态**的规范化字符串，例如 `nonfoil,foil`；`finish`（两张分配表）是**这份副本实际是哪种**，取值 `nonfoil` / `foil` / `etched` / `glossy`。两者不是同一件事，不能合并。
- `lang` 用 Scryfall 的印刷语言码（`en` / `zhs` / `zht` / `ja` …），空串表示**未指定**，等价于"按默认英文处理"，与现有数据兼容。
- `has_zhs_image` 是冗余标记，用于面板判断是否需要走中文图地址；不加这个标记就得每次查 `image_zh != ''`，语义上更脆。

### 3.2 索引

现有 v3 全库**没有任何显式索引**，参考设计一并补上三张表的索引（SQLite 不会为外键自动建索引，父表删行时会全表扫子表）：

```sql
CREATE INDEX idx_item_printings_card     ON item_printings(en_name);
CREATE INDEX idx_item_printings_printing ON item_printings(en_name, printing_id);
CREATE INDEX idx_deck_card_printings_printing ON deck_card_printings(en_name, printing_id);
```

其余外键已被主键前缀覆盖，不重复建：

| 外键 | 是否有可用索引 |
|---|---|
| `deck_card_printings → deck_cards(deck_id, en_name, role)` | 有（主键前缀） |
| `deck_card_printings → card_printings(en_name, printing_id)` | 无 → 补 `idx_deck_card_printings_printing` |
| `item_printings → cards(en_name)` | 无（主键以 `location` 开头）→ 补 `idx_item_printings_card` |
| `item_printings → card_printings(en_name, printing_id)` | 无 → 补 `idx_item_printings_printing` |
| `card_printings → cards(en_name)` | 有（主键前缀） |

---

## 4. 与 collector_number 的关系

**结论：`collector_number` 保留不动，语义降级为"默认版本提示"，不再作为权威来源。**

三条理由：

1. **不能删**。它是 v1/v2/v3 一路带过来的列，`binder_items` 与 `deck_cards` 都有；删列会让旧引擎读到 v4 时直接崩（列不存在），也会让只读工具失效。保留空串默认值，代价可以忽略。
2. **不能作为权威**。一个字段只能存一个编号，参考设计的全部动机就是它存不下"多副本多版本"。
3. **可以作为迁移输入**。v4 迁移时，若某槽位的 `collector_number` 非空，且能在 `card_printings` 里按 `(en_name, collector_number, set_code)` 唯一命中，则自动为该槽位生成一条 `deck_card_printings`（`qty = deck_cards.qty`，`lang` 与 `finish` 留空）。命中不唯一或无命中时**不猜**，留给用户手工分配，并记入迁移报告的 `skipped` 列表。

迁移完成后，两边的一致性由一条不变量保证（见 §5），而不是靠"字段同步"。

---

## 5. 数量一致性约束

版本分配是槽位的**细分**，不是独立库存。因此约束只有一条主原则：**任何位置的已分配数量不得超过该位置的实际持有数量**。允许少分配，少分配的部分解释为"版本未指定"。

### 5.1 套牌

```
对每个 (deck_id, en_name, role)：
    SUM(deck_card_printings.qty) <= deck_cards.qty
```

### 5.2 非套牌持有位置

位置映射：`binder → binder_items`、`proxy → idle_proxies`、`transit → in_transit_items`。

```
对每个 location 与 en_name：
    SUM(item_printings.qty WHERE location = 该位置) <= 该位置表的 qty
```

### 5.3 预组不参与分配

`precon_maybe_items`（预组候选清单）表示"这些牌**可能**在里面"，不是持有实体，不参与版本分配。`item_printings.location` 的 CHECK 只有三个值，正是这个原因。

> 注：本地线实现里有一处注释把预组列进了位置列表，但 CHECK 并没有第四个值。**该注释已过时，本文以 CHECK 为准。**

### 5.4 不变量检查

上述两条必须以 `validate` 类检查的形式落地，违反时报 `PRINTING_OVERFLOW` 并 fail-closed（参照 v1.1.1 的 `assert_schema_lineage` 风格），不能只写文档不检查。

### 5.5 写入时的自动裁剪

当槽位张数被下调（例如 `deck set-slot --qty 1` 把 3 改成 1），必须同步裁剪分配，否则立刻违反 §5.1。规则：**从最晚录入的分配开始扣减**，扣到总量等于新上限为止；一条分配被扣空则整行删除。

这条必须写在迁移与所有写命令共用的路径里，不能要求调用方自己记得裁剪。

---

## 6. 迁移

### 6.1 三条入口路径

| 起点 | 现状 | 到 v4 的路径 |
|---|---|---|
| `"1"` / `"2"` | 老库，无版本表 | 先走现有 v2/v3 升级，再走 v4 加表 |
| `"3"`（上游 v3） | 有 `decks.note_filename`，无版本表 | 直接加三表 + 索引，不删不改任何既有列 |
| `"3-local"`（本地线止血标记） | 有版本三表，`decks` 用 `LEGACY_NOTE_COL` | 列改名（沿用 v1.1.1 的改名逻辑）+ 补索引 + 标 v4，**保留已有版本分配** |

**关键点：本地线库里的数据不能丢。** `"3-local"` 库里已经有真实分配记录，v4 迁移必须原地保留，只补 `schema_family`、补索引、改名、改标记。

### 6.2 迁移前后对照（真实库实测值）

以下数字取自本地线真实库（迁移前已完整备份，`integrity_check = ok`）：

| 对象 | v3-local 现状 | v4 之后 | 变化 |
|---|---|---|---|
| `meta.schema_version` | `"3-local"` | `"4"` | 标记 |
| `meta.schema_family` | 不存在 | `"upstream"` | 新增 |
| `cards` | 175 行 | 175 行 | 不变 |
| `decks` | 2 行 | 2 行 | 列改名（`LEGACY_NOTE_COL` → `note_filename`） |
| `deck_cards` | 199 行 / qty 合计 200 | 199 行 / 200 | 不变 |
| `card_printings` | 33 行 | 33 行 | 不变，补索引 |
| `deck_card_printings` | 2 行 / qty 合计 2 | 2 行 | 不变，补索引 |
| `item_printings` | 0 行 | 0 行 | 不变，补索引 |
| `binder_items` | 0 行 | 0 行 | 不变 |
| `audit_log` | 781 行 | 781 + 1（迁移记录） | +1 |
| 索引 | 0 个 | 3 个 | 新增 |

> **关于「只有 2 份分配了版本」这个数字，必须避免误读。**
>
> 这不是「实际使用中版本分配天然稀疏」的证据。原因是版本分配功能在写这份 RFC 时还没有开放给使用者操作，绝大多数副本**还没有机会被指定版本**，而不是「指定了但很少」。
>
> 因此**不能据此认为迁移风险面小**。功能正式启用后，分配行数会随使用者逐张指定版本增长到与副本数同一量级（当前库是 200 份副本，长期可达数千行）。迁移的容量假设、`BEGIN IMMEDIATE` 锁的持有时间、回滚演练的数据规模，都必须按「分配行数与副本数同量级」来设计，而不是按当前的 2 行。

### 6.3 迁移步骤（`--apply` 内部顺序）

1. `PRAGMA foreign_keys=OFF`（改名与建表期间必须关闭，否则 `decks` 改名会触发级联检查）
2. 完整快照备份到 `backups/<vault_id>/vault.sqlite3`，记录 SHA-256
3. `BEGIN IMMEDIATE`（拿写锁，避免多机并发迁移）
4. 若存在 `LEGACY_NOTE_COL`：`ALTER TABLE decks RENAME COLUMN` → `note_filename`
5. 建三张表（`IF NOT EXISTS`，支持从 `"3-local"` 与 `"3"` 两种起点）
6. 建三个索引（`IF NOT EXISTS`）
7. 从 `collector_number` 做**尽力而为**的自动分配（见 §4），失败项写入报告
8. 写入 `meta.schema_version = "4"`、`meta.schema_family = "upstream"`、`meta.engine_version`
9. 跑 §5 全部不变量检查
10. `COMMIT`
11. `PRAGMA foreign_keys=ON`
12. `PRAGMA foreign_key_check`，非空则整体回滚并报错

任何一步失败：`ROLLBACK`，恢复 `foreign_keys`，库回到迁移前状态，命令以非零码退出。

### 6.4 不可逆性

v4 → v3 不可逆（建表可回退，但改名不可回退，且自动分配出的记录无法反推"原本是否指定过版本"）。回退只能靠 §6.3 第 2 步的整库备份。

因此 `--apply` 必须在输出里明确打印备份路径与 SHA-256，并在文档里写清"不要用 rollback 命令回退 schema 版本"。这一点在 v1.1.1 的事故复盘里已经踩过一次。

---

## 7. 多机升级

同一个牌册目录可能被多台机器打开（同步盘、多人协作）。v4 的升级顺序必须是：

1. **先全机升级引擎**。每台会打开这个库的机器，都要先更新到支持 v4 的引擎版本。旧引擎读到 `schema_version = "4"` 时必须**明确报错**（`"4"` 不在 `SUPPORTED_SCHEMA_VERSIONS` 里，现有实现已满足），不能静默当作 v3 继续写。
2. **只在一台机器上执行 `schema migrate --dry-run`**，核对计划输出（会加哪些表/索引、会改哪些列、会为几条 `collector_number` 自动分配）。
3. **同一台机器执行 `--apply`**。整个过程在 `BEGIN IMMEDIATE` 写锁内，其余机器此刻的任何写操作会等待或失败，不会撕裂。
4. **其余机器重新打开库**。它们读到的已经是 v4，只需确认引擎版本足够，不需要各自迁移。
5. **同步盘注意**：迁移期间不要让同步客户端把 `-wal` / `-shm` 同步到其他机器。推荐做法是先在一台机器完成迁移并确认无 `-wal` 残留，再让同步落盘。

`--dry-run` 必须完全只读：不建表、不建索引、不改 `journal_mode`、不产生 `-wal`、不写备份目录。库文件字节在 dry-run 前后应完全一致（这条要有回归测试断言）。

---

## 8. 版本标记与防撞

在 `meta` 中新增：

| key | 值 | 说明 |
|---|---|---|
| `schema_version` | `"4"` | 整数版本，上游独占分配 |
| `schema_family` | `"upstream"` | 标识本库属于上游整数编号线 |
| `engine_version` | 整数 | 写入该库的引擎版本 |

配套校验（fail-closed，放在 `ensure_schema` 任何 DDL 之前与 `validate` 入口各一次）：

- `schema_version` 是整数但 `schema_family` 缺失 → 视为**来历不明**，拒绝读写，提示"库缺少 schema_family，可能由第三方分支写入"。
- `schema_version` 非整数（如 `"3-local"`）→ 拒绝，提示需要迁移。
- `schema_version = "4"` 但三表缺失 / 索引缺失 → 拒绝（结构指纹不符）。

这样即使将来再出现一条平行线，也不可能在无提示的情况下互相改写。

---

## 9. 命令接口

新增 `schema` 子命令（**不**搭在任何普通写命令的便车上）：

```
mtg_cards.py schema migrate --dry-run    # 只读，打印计划
mtg_cards.py schema migrate --apply      # 执行，自动备份
mtg_cards.py schema status               # 读 schema_version / family / 结构指纹比对
```

`--dry-run` 的机器可读输出（`--json`）至少包含：

```json
{
  "from": "3-local",
  "to": "4",
  "steps": [{"kind": "rename_column", "table": "decks"}, {"kind": "create_table", "table": "card_printings"}, {"kind": "create_index", "name": "idx_item_printings_card"}],
  "will_backfill_printings": 0,
  "checks": ["PRINTING_OVERFLOW", "FOREIGN_KEY"],
  "blocking_issues": []
}
```

现有 `ensure_schema()` 中的隐式升级逻辑应当**保留**（v1→v2→v3 是已发布的既有行为，突然改成必须显式执行会破坏存量用户的升级路径），但 **v3→v4 不得走隐式路径**：读到 `"3"` 或 `"3-local"` 时，`ensure_schema` 只报"需要先执行 `schema migrate`"，不做任何 DDL。

---

## 10. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 旧引擎把 v4 当 v3 写 | 数据损坏 | `"4"` 不在 `SUPPORTED_SCHEMA_VERSIONS`，已 fail-closed |
| 改名在 `foreign_keys=ON` 下触发级联 | 数据丢失 | 迁移期显式 `OFF`，结束前 `foreign_key_check` |
| 自动分配猜错版本 | 分配记录错误 | 只在 `(en_name, collector_number, set_code)` 唯一命中时才分配，否则跳过并报告 |
| dry-run 意外写库 | 误导判断 | dry-run 全程只读，回归测试断言库字节不变 |
| 迁移中途断电 | 半迁移库 | `BEGIN IMMEDIATE` 事务，未提交自动回滚 |
| 三表外键锁死牌张目录 | 无法缓存新版本的牌 | 见 §11 开放问题 1 |

---

## 11. 若采纳才需要定的四个细节

**现在不需要回答。** 这一节排在最后，是因为它只有在"我们打算扩"这个前提成立时才有意义。如果回答是"不计划"，下面全部可以忽略。

1. **`card_printings.en_name` 是否应该外键到 `cards(en_name)`？**
   当前设计有这条外键。问题是 `card_printings` 本质是 Scryfall 版本**缓存**，可能先于 `cards` 存在（用户查了一张牌看到版本列表，但还没把它加进牌册）。有外键就必须先 upsert `cards` 才能存版本缓存，这让缓存层依赖业务表。两个选项：
   - (a) 保留外键，缓存写入前强制 upsert `cards`（数据更严，但耦合）；
   - (b) 去掉外键，`card_printings` 退化为纯缓存（更松，但可能存孤儿版本）。
   参考设计倾向 (b)，理由是这个表的数据可从 Scryfall 完全重建，不需要引用完整性。

2. **`finishes` 与 `finish` 的取值表要不要枚举化？**
   目前是自由文本，靠约定。若要 CHECK 约束，需要先确定 Scryfall 的完整取值集合（含未来的新形态）。倾向先不 CHECK，靠不变量检查兜底。

3. **语言是"每副本"属性还是"每版本"属性？**
   Scryfall 的一个 `printing_id` 对应一个版本，但同一版本有不同语言的实体卡。当前设计把 `lang` 放在**分配表**（每副本），不是 `card_printings`。这与"一张日文卡和一张英文卡是同一个 printing_id"的现实相符，但意味着 `card_printings` 里的 `image_zh` / `has_zhs_image` 描述的是"该版本有没有中文图"，而不是"这份副本是不是中文"。

4. **`schema_family` 的取值集合**。参考设计用 `"upstream"`。如果将来有官方分叉或兼容层，是否需要预留其他值？

---

## 12. 如果采纳，建议的拆分

**本文不提交任何一步。** 列出来只是为了说明"这件事如果要落地，规模有多大"，方便判断值不值得做。

| 步骤 | 内容 | 可独立合入 |
|---|---|---|
| 1 | 本讨论稿合入 `docs/` | 是 |
| 2 | 纯加表：三表 DDL + 索引 + 不变量检查（**不含**改名、不含自动分配） | 是 |
| 3 | `schema` 子命令：`status` / `migrate --dry-run` | 是 |
| 4 | `migrate --apply`：含改名、自动分配、备份、回滚 | 否，依赖 2+3 |
| 5 | 读写路径接入三表（`import printings` / `set printings` / 查询） | 否，依赖 2 |
| 6 | 面板展示（版本选择、语言/闪卡角标、卡图切换） | 否，依赖 5 |

规模判断：步骤 2–5 大约相当于 v1.2.0 的 `/decks` 那一版改动量。所以这不是"顺手加三张表"，而是一个独立版本的工作量 —— 也正因如此，先问一句比先动手更划算。
