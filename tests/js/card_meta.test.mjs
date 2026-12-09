import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CardMeta, CARD_TYPES, cmcBucket, colorBucket, parseTypes } from '../../plugins/mtg-card-viewer/core/card_meta.mjs';

const id = '00000000-1234-5678-abcd-000000000001';
const card = (name, extra = {}) => ({ id, name, type_line: 'Artifact', cmc: 1, colors: [],
  color_identity: [], image_uris: { normal: 'https://cards.scryfall.io/normal/a.jpg' }, ...extra });
const store = dir => ({ dir });

function setup(t, respond = () => ({ data: [] })) {
  const dir = mkdtempSync(join(tmpdir(), 'mtg-meta-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const scryfall = {
    json: async (path, options) => {
      calls.push({ path, body: options?.body ? JSON.parse(options.body) : null });
      return respond(path, options);
    },
  };
  return { dir, calls, meta: new CardMeta(store(dir), scryfall) };
}

test('种类解析覆盖多类别、部族、神器生物与未知', () => {
  assert.deepEqual(CARD_TYPES, ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment',
    'Planeswalker', 'Battle', 'Land', 'Kindred']);
  assert.deepEqual(parseTypes('Legendary Creature — Human Wizard'), ['Creature']);
  assert.deepEqual(parseTypes('Artifact Creature — Golem'), ['Creature', 'Artifact']);
  assert.deepEqual(parseTypes('Enchantment Creature — Saga'), ['Creature', 'Enchantment']);
  assert.deepEqual(parseTypes('Tribal Instant — Elf'), ['Instant', 'Kindred']);
  assert.deepEqual(parseTypes('Basic Land — Plains'), ['Land']);
  assert.deepEqual(parseTypes(''), ['Other']);
});

test('法术力值分档与颜色分档', () => {
  assert.equal(cmcBucket(0), '0');
  assert.equal(cmcBucket(2.5), '2');
  assert.equal(cmcBucket('3'), '3');
  assert.equal(cmcBucket(7), '7+');
  assert.equal(cmcBucket(15), '7+');
  assert.equal(cmcBucket(undefined), 'unknown');
  assert.equal(colorBucket(''), 'C');
  assert.equal(colorBucket('W'), 'W');
  assert.equal(colorBucket('WU'), 'M');
});

test('attach 读取本地缓存并补出筛选字段，缺数据留空按未知处理', async t => {
  const { meta } = setup(t);
  meta.put(card('Sol Ring', { type_line: 'Artifact', cmc: 1, color_identity: [] }));
  meta.put(card('Counterspell', { type_line: 'Instant', cmc: 2, colors: ['U'], color_identity: ['U'] }));
  const [ring, counter, missing] = await meta.attachAll([
    { en_name: 'Sol Ring', color_identity: '' }, { en_name: 'Counterspell', color_identity: '' },
    { en_name: 'Uncached Card', color_identity: 'R' },
  ]);
  assert.equal(ring.types[0], 'Artifact');
  assert.equal(ring.cmc_bucket, '1');
  assert.equal(ring.color_bucket, 'C');
  assert.equal(ring.scryfall_id, id);
  assert.equal(counter.cmc_bucket, '2');
  assert.equal(counter.color_bucket, 'U');
  // 没有元数据的牌退回牌册的颜色标识，种类与费用按未知处理，不编造。
  assert.equal(missing.color_bucket, 'R');
  assert.deepEqual(missing.types, []);
  assert.equal(missing.cmc, null);
  assert.equal(missing.cmc_bucket, 'unknown');
  assert.equal(missing.scryfall_id, '');
});

test('缺数据时按 75 张一批补齐并落盘缓存', async t => {
  const names = Array.from({ length: 80 }, (_, i) => 'Card ' + i);
  const { meta, calls, dir } = setup(t, (path, options) => {
    const requested = JSON.parse(options.body).identifiers.map(item => item.name);
    return { data: requested.map(name => card(name)) };
  });
  await meta.ensure(names);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.body.identifiers.length), [75, 5]);
  assert.equal(calls[0].path, '/cards/collection');
  const saved = JSON.parse(readFileSync(join(dir, 'card-meta.json'), 'utf8'));
  assert.equal(Object.keys(saved).length, 80);
  // 已有缓存不再重复请求。
  await meta.ensure(names);
  assert.equal(calls.length, 2);
});

test('双面牌退回正面名查询，仍按全名做键', async t => {
  const full = 'Bala Ged Recovery // Bala Ged Sanctuary';
  const { meta, calls } = setup(t, (path, options) => {
    const requested = JSON.parse(options.body).identifiers.map(item => item.name);
    return { data: requested.filter(name => name === 'Bala Ged Recovery').map(name => card(name)) };
  });
  await meta.ensure([full]);
  assert.deepEqual(calls.map(call => call.body.identifiers.map(item => item.name)), [[full], ['Bala Ged Recovery']]);
  assert.ok(meta.load()[full], '应按全名保存双面牌数据');
  assert.equal(meta.attach({ en_name: full, color_identity: '' }).scryfall_id, id);
});

test('Scryfall 不可用时静默降级：不抛错、不写坏缓存', async t => {
  const { meta } = setup(t, () => { throw new Error('offline'); });
  const rows = await meta.attachAll([{ en_name: 'Sol Ring', color_identity: '' }]);
  assert.equal(rows[0].cmc_bucket, 'unknown');
  assert.deepEqual(meta.load(), {});
  assert.equal(meta.imageOf(id), '');
});
