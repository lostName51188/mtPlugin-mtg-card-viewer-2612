/** 卡牌分类元数据（牌张种类 / 法术力值 / 颜色），供库存接口与展示层筛选使用。
 *
 * 这些字段只用于展示层筛选，因此不进牌册数据库：缓存在面板数据目录的
 * card-meta.json，缺失时用 Scryfall /cards/collection 批量补齐（每批 75 张）。
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BATCH = 75;
// 筛选条的种类顺序，也是「主要种类」的判定顺序。
export const CARD_TYPES = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment',
  'Planeswalker', 'Battle', 'Land', 'Kindred'];

/** 从英文类型行取出全部牌张种类（部族统一成 Kindred）。 */
export function parseTypes(typeLine) {
  const head = String(typeLine || '').split('—')[0];
  const types = CARD_TYPES.filter(type => (type === 'Kindred'
    ? head.includes('Tribal') || head.includes('Kindred')
    : head.includes(type)));
  return types.length ? types : ['Other'];
}

/** 法术力值分档：0/1/2/3/4/5/6/7+（非整数费用归入最近的整数档）。 */
export function cmcBucket(cmc) {
  const value = Number(cmc);
  if (!Number.isFinite(value)) return 'unknown';
  if (value >= 7) return '7+';
  return String(Math.floor(value));
}

/** 颜色分档：空为无色 C，多个颜色为多色 M，单色保留该字母。 */
export function colorBucket(colors) {
  if (!colors) return 'C';
  return colors.length > 1 ? 'M' : colors;
}

export class CardMeta {
  constructor(store, scryfall) {
    this.store = store;
    this.scryfall = scryfall;
    this.job = null;
    this.data = null;
  }

  get file() { return join(this.store.dir, 'card-meta.json'); }

  load() {
    if (this.data) return this.data;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      this.data = raw && typeof raw === 'object' ? raw : {};
    } catch {
      this.data = {};
    }
    return this.data;
  }

  save() {
    const tmp = this.file + '.tmp';
    try {
      mkdirSync(this.store.dir, { recursive: true });
      writeFileSync(tmp, JSON.stringify(this.data));
      renameSync(tmp, this.file);
    } catch {
      rmSync(tmp, { force: true });
    }
  }

  /** 补齐这些牌名的分类数据（只请求缓存里没有的）。 */
  ensure(names) {
    const cache = this.load();
    const missing = [...new Set(names)].filter(name => name && !cache[name]);
    if (!missing.length) return Promise.resolve(cache);
    this.job ??= (async () => {
      try {
        for (let i = 0; i < missing.length; i += BATCH) await this.batch(missing.slice(i, i + BATCH));
        this.save();
      } finally {
        this.job = null;
      }
      return this.data;
    })();
    return this.job;
  }

  async batch(group) {
    let data = [];
    try {
      const result = await this.scryfall.json('/cards/collection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: group.map(name => ({ name })) }),
      });
      data = result?.data || [];
    } catch { return; }
    for (const card of data) this.put(card);
    // 双面牌用「A // B」查不到，退回正面名再查一次，仍按全名做键。
    const retry = group.filter(name => name.includes(' // ') && !data.some(card => card.name === name));
    if (!retry.length) return;
    try {
      const again = await this.scryfall.json('/cards/collection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: retry.map(name => ({ name: name.split(' // ')[0] })) }),
      });
      for (const card of again?.data || []) {
        const front = String(card.name || '').split(' // ')[0].toLowerCase();
        this.put({ ...card, name: retry.find(name => name.split(' // ')[0].toLowerCase() === front) || card.name });
      }
    } catch { /* 双面牌拿不到就留空，前端按「未知」处理 */ }
  }

  put(card) {
    const name = card?.name;
    if (!name) return;
    const images = card.image_uris || card.card_faces?.[0]?.image_uris || {};
    this.load()[name] = {
      type_line: card.type_line || '',
      cmc: Number.isFinite(card.cmc) ? card.cmc : 0,
      colors: Array.isArray(card.colors) ? card.colors.join('') : '',
      color_identity: Array.isArray(card.color_identity) ? card.color_identity.join('') : '',
      id: card.id || '',
      image: images.normal || images.large || images.small || '',
      at: Date.now(),
    };
  }

  /** 按 Scryfall id 反查默认卡图地址（未指定印刷版本的牌只有默认图）。 */
  imageOf(id) {
    if (!id) return '';
    for (const meta of Object.values(this.load())) if (meta.id === id) return meta.image || '';
    return '';
  }

  /** 给一行牌附加分类字段；没有数据时留空，前端按「未知」处理。 */
  attach(row) {
    const meta = this.load()[row.en_name];
    const colors = meta?.colors ?? row.color_identity ?? '';
    return {
      ...row,
      type_line: meta?.type_line || '',
      types: meta ? parseTypes(meta.type_line) : [],
      cmc: meta ? meta.cmc : null,
      cmc_bucket: meta ? cmcBucket(meta.cmc) : 'unknown',
      colors,
      color_bucket: colorBucket(colors),
      scryfall_id: meta?.id || '',
    };
  }

  async attachAll(rows) {
    if (!Array.isArray(rows) || !rows.length) return rows || [];
    await this.ensure(rows.map(row => row.en_name));
    return rows.map(row => this.attach(row));
  }
}
