import { setTimeout as delay } from 'node:timers/promises';
import { DAY, printingKey, validId } from './cache_store.mjs';

import { MtgchClient } from './mtgch_client.mjs';
import { USER_AGENT } from './version.mjs';

const api = 'https://api.scryfall.com';
const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
const front = name => name.split(' // ')[0].toLowerCase();
const image = uris => uris?.normal || uris?.border_crop || null;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
// 中文来源规则的版本号。写进缓存记录，来源判定或优先级一变就加一，
// 旧缓存按新规则重查一次；否则「官方优先」的修正对老缓存永远不生效。
// v2：官方优先、mtgch 只补缺失；v3：官方命中必须真的带中文文本（空壳印次不算）。
const ZH_SCHEMA = 3;
// 上一次没拿到中文资料的牌，这个间隔内不再向 mtgch 重试。
const MTGCH_RETRY = 10 * 60 * 1000;
// /cards/search 的查询串长度有限：实测 20 个 oracleid 可用、30 个返回 400
// "unclosed parentheses"。取 20 留出余量，超限时再对半拆。
const CHINESE_BATCH = 20;
// 印次是否真的带中文文本。有简中印次但没有中文牌名/文本的情况真实存在
// （实测 pl24 的 Dragon Tempest、mrd 的 Talisman of Impulse：lang=zhs 而 printed_name 为空），
// 拿它当「官方中文命中」会得到一条空壳记录，还会挡住 mtgch 的规范中文。
const zhText = print => {
  if (!print) return false;
  if (print.printed_name || print.printed_type_line || print.printed_text) return true;
  return (print.card_faces || []).some(face => face?.printed_name || face?.printed_text || face?.printed_type_line);
};
// 同一 oracle 可能落在多个印次上，取最新发行、且真的带中文文本的那个
// （与 chinese() 的 order=released desc 一致）。
const latestByOracle = prints => {
  const out = new Map();
  for (const print of prints) {
    const id = print?.oracle_id;
    if (!id || !zhText(print)) continue;
    const old = out.get(id);
    if (!old || String(print.released_at || '') > String(old.released_at || '')) out.set(id, print);
  }
  return out;
};

// Scryfall 的限流按端点分级（官方 /docs/api/rate-limits）：
// /cards/search、/cards/named、/cards/random、/cards/collection 各 2 次/秒，
// /cards/manifest 10 次/分，其余接口 10 次/秒；*.scryfall.io 直接文件源不设限。
// 统一按 100ms 排队会让批量补牌超过上限，触发 429（随后被限流 30 秒）。
const RATE_LIMITS = [
  ['/cards/manifest', 6000],
  ['/cards/search', 500], ['/cards/named', 500], ['/cards/random', 500], ['/cards/collection', 500],
];
const DEFAULT_INTERVAL = 100;
const FILE_ORIGIN = 'https://cards.scryfall.io/';
// 429 只再试一次：官方要求收到 429 必须主动降速，放大重试会变成请求风暴。
const MAX_429_RETRY = 1;
const MAX_BACKOFF = 30000;
// *.scryfall.io 不限速，但仍要限并发：单路串行会让一页卡图排成一条长队
// （实测单张 normal 图首字节约 1.6 秒，100 张串行就是几分钟）。6 路接近浏览器的连接数上限。
const FILE_CONCURRENCY = 6;
// 单次请求的默认超时。卡图首字节实测 1.6 秒、传输 2.5 秒左右，链路抖动时 12 秒会误杀。
const FETCH_TIMEOUT = 30000;

// Match Python str.strip()/re \s, including NEL and the four ASCII separators.
const stripPrintingField = value => value.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, '');

export function printingFields(setCode, collectorNumber, language) {
  if ([setCode, collectorNumber, language].some(value => typeof value !== 'string')) return null;
  const set = stripPrintingField(setCode).toLowerCase();
  const cn = stripPrintingField(collectorNumber);
  const lang = stripPrintingField(language).toLowerCase();
  if (!/^[a-z0-9]{2,10}$/.test(set) || !cn || [...cn].length > 32 || /[\x00-\x1f\x7f\p{White_Space}/\\|]/u.test(cn)
      || !/^(?:[a-z]{2,3})?$/.test(lang)) return null;
  return { set, cn, lang };
}

function imageRoute(id, face, lang) {
  return '/api/image?' + new URLSearchParams({ id, face, lang });
}

function englishRecord(en) {
  const faces = en.card_faces || [en];
  const images = faces.map(f => image(f.image_uris) || image(en.image_uris));
  const card = {
    id: en.id, oracle_id: en.oracle_id, en_name: en.name, zh_name: '',
    has_zh_print: false, zh_print_set: '', zh_print_set_name: '',
    layout: en.layout, separate_images: faces.length > 1 && faces.every(f => image(f.image_uris)),
    mana_cost: en.mana_cost || faces[0].mana_cost || '', cmc: en.cmc ?? null, scryfall_uri: en.scryfall_uri || '',
    commander_legal: en.legalities?.commander || '', prices: en.prices || {}, is_game_changer: Boolean(en.game_changer),
    color_identity: Array.isArray(en.color_identity) ? [...'WUBRG'].filter(c => en.color_identity.includes(c)).join('') || 'C' : '',
    faces: faces.map((f, i) => ({
      name: f.name, printed_name: '', printed_type_line: '', printed_text: '',
      type_line: f.type_line || '', oracle_text: f.oracle_text || '', mana_cost: f.mana_cost || '',
      power: f.power ?? null, toughness: f.toughness ?? null, loyalty: f.loyalty ?? null,
      image_url_en: images[i] ? imageRoute(en.id, i, 'en') : null, image_url_zh: null,
    })),
  };
  return { savedAt: Date.now(), zhChecked: false, card, images: { en: images, zh: [] } };
}

export class ScryfallClient {
  constructor(store, { fetchImpl = globalThis.fetch, mtgch = new MtgchClient({ fetchImpl }) } = {}) {
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.mtgch = mtgch;
    this.buckets = new Map();
    this.catalog = store.readCatalog() || { names: [], savedAt: 0 };
    this.pending = new Map();
    this.pendingPrintings = new Map();
    this.pendingImages = new Map();
    this.pendingRulings = new Map();
    // 上一次没拿到中文的牌，冷却期内不再重试，避免源不可用时每次查牌都多打两轮请求。
    this.mtgchTried = new Map();
  }

  rateBucket(url) {
    const href = String(url);
    if (href.startsWith(FILE_ORIGIN)) return { key: 'files', interval: 0 };
    const path = href.startsWith(api) ? href.slice(api.length) : href;
    for (const [prefix, interval] of RATE_LIMITS) {
      if (path.startsWith(prefix)) return { key: prefix, interval };
    }
    return { key: 'api', interval: DEFAULT_INTERVAL };
  }

  /** 把请求排进对应通道，保证两次请求的间隔不小于官方上限。 */
  queue(bucket, interval, url, options) {
    const state = this.buckets.get(bucket) || { lastStart: -Infinity, turn: Promise.resolve(), active: 0, waiters: [] };
    this.buckets.set(bucket, state);
    // 不限速的通道（卡图文件源）不排队，只限并发；限速通道严格串行，否则间隔算不准。
    if (interval <= 0) return this.concurrent(state, url, options);
    const run = state.turn.then(async () => {
      if (options?.signal?.aborted) return null;
      const wait = interval - (performance.now() - state.lastStart);
      if (wait > 0) {
        await delay(wait);
        if (options?.signal?.aborted) return null;
      }
      state.lastStart = performance.now();
      return this.send(url, options);
    });
    // 通道链不能因为单次失败而中断，否则后续请求再也排不进来。
    state.turn = run.then(() => {}, () => {});
    return run;
  }

  /** 不限速通道的并发池：拿到空位就发，凑满 FILE_CONCURRENCY 后排队等空位。 */
  concurrent(state, url, options) {
    const start = async () => {
      if (options?.signal?.aborted) return null;
      state.active += 1;
      try { return await this.send(url, options); }
      finally { state.active -= 1; state.waiters.shift()?.(); }
    };
    if (state.active < FILE_CONCURRENCY) return start();
    return new Promise(resolve => state.waiters.push(() => resolve(start())));
  }

  send(url, options) {
    const signal = options?.signal || AbortSignal.timeout(FETCH_TIMEOUT);
    return this.fetchImpl(String(url), {
      ...options, headers: { ...headers, ...options?.headers }, signal, redirect: 'error',
    });
  }

  async request(url, options = {}) {
    const { key, interval } = this.rateBucket(url);
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.queue(key, interval, url, options);
      if (!response) {
        if (options.signal?.aborted) options.signal.throwIfAborted();
        throw new Error('Scryfall 请求已取消');
      }
      if (response.status !== 429) {
        if (response.status === 404) return null;
        if (!response.ok) throw new Error('Scryfall HTTP ' + response.status);
        return response;
      }
      if (attempt >= MAX_429_RETRY) {
        throw new Error('Scryfall HTTP 429（已按 Retry-After 重试 ' + attempt + ' 次，仍被限流）');
      }
      const retryAfter = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000;
      await delay(Math.min(wait, MAX_BACKOFF));
      if (options.signal?.aborted) options.signal.throwIfAborted();
    }
  }

  async json(path, options) { return (await this.request(api + path, options))?.json() ?? null; }

  ensureCatalogNames() {
    if (Date.now() - this.catalog.savedAt <= 7 * DAY) return Promise.resolve(this.catalog.names);
    this.catalogJob ??= this.json('/catalog/card-names').then(data => {
      if (Array.isArray(data?.data) && data.data.length) {
        this.store.writeCatalog(data.data);
        this.catalog = { names: data.data, savedAt: Date.now() };
      }
    }).catch(() => {}).finally(() => { this.catalogJob = null; });
    return this.catalogJob.then(() => this.catalog.names);
  }

  async prefetchCollection(names) {
    const missing = [...new Set(names)].filter(name => !this.fresh(this.store.readCard(name)));
    const batch = async group => {
      const result = await this.json('/cards/collection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: group.map(name => ({ name })) }),
      });
      for (const en of result?.data || []) {
        // A concurrent detail request may already have fetched the Chinese printing.
        if (!this.fresh(this.store.readCard(en.name))) this.store.writeCard(englishRecord(en));
      }
      return result?.data || [];
    };
    for (let i = 0; i < missing.length; i += 75) {
      const group = missing.slice(i, i + 75);
      const found = new Set((await batch(group)).map(en => front(en.name)));
      const retry = group.filter(name => name.includes(' // ') && !found.has(front(name)));
      if (retry.length) await batch(retry.map(name => name.split(' // ')[0]));
    }
  }

  fresh(record) { return record && Date.now() - record.savedAt <= 30 * DAY; }

  async getCardRulings(id, { refresh = false } = {}) {
    if (this.pendingRulings.has(id)) return this.pendingRulings.get(id);
    const cached = this.store.readRulings(id);
    if (!refresh && this.fresh(cached)) return cached.rulings;
    const request = this.fetchRulings(id).catch(error => {
      if (cached) return cached.rulings;
      throw error;
    }).finally(() => this.pendingRulings.delete(id));
    this.pendingRulings.set(id, request);
    return request;
  }

  async fetchRulings(id) {
    const path = '/cards/' + id + '/rulings';
    const rulings = [];
    for (let page = 1; ; page++) {
      const list = await this.json(page === 1 ? path : path + '?page=' + page);
      if (!Array.isArray(list?.data)) throw new Error('无法读取 Scryfall 裁定列表');
      for (const { source, published_at, comment } of list.data) {
        rulings.push({ source, published_at, comment });
      }
      if (!list.has_more) break;
    }
    rulings.sort((a, b) => b.published_at.localeCompare(a.published_at));
    this.store.writeRulings(id, rulings);
    return rulings;
  }

  /**
   * 官方简体中文印次（ACR 及以前）。只查 zhs：繁中印次不是我们展示的中文，
   * 查它只会多一次请求；没有 zhs 的牌交给 mtgch 的规范中文。
   * 返回的是「真的带中文文本」的最新印次，空壳印次（有 lang:zhs 但没有中文牌名）不算命中。
   */
  async chinese(oracle) {
    if (!UUID.test(String(oracle || ''))) return null;
    const params = new URLSearchParams({ q: 'oracleid:' + oracle + ' lang:zhs', unique: 'prints', order: 'released', dir: 'desc' });
    const data = await this.json('/cards/search?' + params);
    return (data?.data || []).find(zhText) || null;
  }

  /**
   * 批量查官方中文印次。chinese() 每张牌一次 /cards/search，而 /cards/search 限 2 次/秒：
   * 导入 300 张牌就是 300 次请求、至少 150 秒。这里按 oracle_id 合并查询，同样 300 张约 15 次。
   * 返回 Map<oracle_id, 印次对象|null>，与 chinese() 的返回类型一致。
   */
  async batchChinese(oracles) {
    const ids = [...new Set((oracles || [])
      .filter(id => typeof id === 'string' && UUID.test(id)).map(id => id.toLowerCase()))];
    const out = new Map();
    for (let i = 0; i < ids.length; i += CHINESE_BATCH) {
      const chunk = ids.slice(i, i + CHINESE_BATCH);
      let prints;
      try {
        prints = await this.printsByIds(chunk, 'zhs');
      } catch {
        // 批量查询失败（查询过长、限流、超时）就退回逐张，不能让整批丢中文。
        for (const id of chunk) out.set(id, await this.chinese(id).catch(() => null));
        continue;
      }
      const found = latestByOracle(prints);
      for (const id of chunk) out.set(id, found.get(id) || null);
    }
    return out;
  }

  /** 一次 /cards/search 取一批 oracle 的中文印次；查询被拒时对半拆开重试。 */
  async printsByIds(ids, lang) {
    if (!ids.length) return [];
    const query = '(' + ids.map(id => 'oracleid:' + id).join(' or ') + ') lang:' + lang;
    try {
      const data = await this.json('/cards/search?' + new URLSearchParams({
        q: query, unique: 'prints', order: 'released', dir: 'desc',
      }));
      return data?.data || [];
    } catch (error) {
      if (ids.length === 1) throw error;
      const mid = ids.length >> 1;
      return [...await this.printsByIds(ids.slice(0, mid), lang),
        ...await this.printsByIds(ids.slice(mid), lang)];
    }
  }

  getCardDetails(name, { refresh = false } = {}) {
    const key = name.toLowerCase() + ':' + refresh;
    if (!this.pending.has(key)) this.pending.set(key, this.loadCard(name, refresh).finally(() => this.pending.delete(key)));
    return this.pending.get(key);
  }

  async loadCard(name, refresh) {
    let old = this.store.readCard(name);
    if (!old) {
      this.store.scanCards();
      const full = [...this.store.metaByName.keys()].find(key => front(key) === name.toLowerCase());
      if (full) old = this.store.readCard(full);
    }
    let record = old;
    try {
      if (refresh || !this.fresh(old)) {
        const named = mode => this.json('/cards/named?' + new URLSearchParams({ [mode]: name }));
        const en = await named('exact') || await named('fuzzy');
        if (!en) throw new Error('Scryfall 未找到此牌');
        record = englishRecord(en);
      }
      // 只有按当前来源规则补过的记录才直接返回；旧版本缓存的来源判定不同，重查一次。
      if (record.zhChecked && record.zhSchema === ZH_SCHEMA && !refresh) {
        const fromMtgch = record.zhSource === 'mtgch';
        const recent = Date.now() - (this.mtgchTried.get(record.card.id) || 0) < MTGCH_RETRY;
        if (fromMtgch || recent || record.card.zh_name) return record.card;
      }
      this.mtgchTried.set(record.card.id, Date.now());
      // 中文只有一份 oracle 级资料：有官方简中印次的牌（ACR 及以前）取 Scryfall，
      // BLB 及以后的新牌没有官方中文印次，取 mtgch 的规范中文。
      // 串行而不是并行：官方命中就完全不必问 mtgch，省掉一半请求（老牌占多数）。
      const zh = await this.chinese(record.card.oracle_id).catch(() => null);
      const remote = zh ? null : await this.mtgch.chinese({ oracleId: record.card.oracle_id, name: record.card.en_name });
      // 这一轮两个来源都没拿到中文时，不要用空值覆盖已经缓存好的中文资料
      // （断网、限流都会走到这里），保留旧快照等下一轮再补。
      const saved = this.applyChinese(record, zh, remote);
      return (saved || record).card;
    } catch (error) {
      if (old?.zhChecked) return old.card;
      if (!record) throw error;
      this.store.writeCard(record);
      return { ...record.card, zh_error: '中文资料查询暂不可用' };
    }
  }

  /**
   * 把两个来源的中文合并进记录并写缓存。中文只保留 oracle 级（一张牌一份中文，
   * 不按印次区分）：zh = Scryfall 官方中文印次（ACR 及以前，同时提供中文卡图），
   * remote = mtgch 规范中文（BLB 及以后的新牌没有官方中文印次，只能走这里）。
   * 返回 null 表示「这一轮什么都没拿到且已有旧中文」，调用方应保留旧快照而不是覆盖成空。
   */
  applyChinese(record, zh, remote) {
    if (!zh && !remote && record.zhChecked && record.card.zh_name) return null;
    // has_zh_print 只陈述事实：该牌是否存在官方中文印次（ACR 及以前为真），不驱动界面。
    const card = { ...record.card, has_zh_print: Boolean(zh), zh_print_set: zh?.set || '', zh_print_set_name: zh?.set_name || '' };
    const sources = [];
    const aliases = {};
    card.faces = card.faces.map((face, i) => {
      const z = zh?.card_faces?.[i] || (card.faces.length === 1 ? zh : null);
      sources.push(image(z?.image_uris) || image(zh?.image_uris));
      if (z?.printed_name) aliases[z.printed_name] = card.en_name;
      return { ...face, printed_name: z?.printed_name || '', printed_text: z?.printed_text || '',
        printed_type_line: z?.printed_type_line || '', image_url_zh: sources[i] ? imageRoute(card.id, i, 'zh') : null };
    });
    // 没有官方中文印次时才用 mtgch：它给的是规范中文，同样只落到 oracle 级，
    // 不会把某个印次的印刷文本挂到别的印次上，也不会产生中文卡图。
    if (!zh && remote) {
      const mtgchFaces = remote.faces || [];
      card.faces = card.faces.map((face, i) => {
        const m = mtgchFaces[i];
        if (!m) return face;
        if (m.printed_name) aliases[m.printed_name] = card.en_name;
        return { ...face, printed_name: m.printed_name || face.printed_name, printed_text: m.printed_text || face.printed_text,
          printed_type_line: m.printed_type_line || face.printed_type_line };
      });
    }
    card.zh_name = card.faces.map(f => f.printed_name).filter(Boolean).join(' // ') || remote?.name || '';
    card.zh_text_kind = zh ? 'official' : (remote ? 'normalized' : 'none');
    card.zh_data_source = zh ? { provider: 'scryfall' } : (remote ? { provider: 'mtgch', name_source: remote.name_source,
      text_source: remote.text_source, print: remote.print } : null);
    if (!zh && !remote) card.zh_error = '中文资料查询暂不可用';
    if (card.zh_name) aliases[card.zh_name] = card.en_name;
    this.store.addAliases(aliases);
    const saved = { ...record, card, zhChecked: true, zhSchema: ZH_SCHEMA,
      zhSource: zh ? 'scryfall' : (remote ? 'mtgch' : 'none'), images: { ...record.images, zh: sources } };
    this.store.writeCard(saved);
    return saved;
  }

  /**
   * 批量把中文资料预热进缓存。打开套牌页时 prefetchCollection 只取了英文元数据，
   * 之后每张牌各自去补中文（单张要 3–4 次请求、且 mtgch 是 1.1 秒串行）。
   * 这里用两个批量接口一次补齐，后续 getCardDetails 命中缓存直接返回，不再联网。
   * 返回补齐的张数。
   */
  async prefetchChinese(records) {
    const pending = [];
    for (const record of records || []) {
      if (!record?.card?.id || !validId(record.card.id)) continue;
      if (record.zhChecked && record.zhSchema === ZH_SCHEMA && record.card.zh_name) continue;
      pending.push(record);
    }
    if (!pending.length) return 0;
    // 同样先批量取官方中文，只把没有官方中文的牌交给 mtgch：
    // 一本牌册里老牌占多数，能省掉一整批 mtgch 请求。
    const zhMap = await this.batchChinese(pending.map(record => record.card.oracle_id)).catch(() => new Map());
    const needMtgch = pending.filter(record => !zhMap.get(String(record.card.oracle_id || '').toLowerCase()));
    const remoteMap = needMtgch.length
      ? await this.mtgch.batchChinese(needMtgch.map(record => ({ oracleId: record.card.oracle_id, name: record.card.en_name })))
        .catch(() => new Map())
      : new Map();
    let filled = 0;
    for (const record of pending) {
      const oracle = String(record.card.oracle_id || '').toLowerCase();
      const zh = zhMap.get(oracle) || null;
      const remote = zh ? null
        : remoteMap.get('o:' + oracle) || remoteMap.get('n:' + String(record.card.en_name).toLowerCase()) || null;
      // 后台预热不写「查过但没有」：批量失败多半是暂时的，留给单张路径去重试并报错。
      if (!zh && !remote) continue;
      if (this.applyChinese(record, zh, remote)) filled += 1;
    }
    return filled;
  }

  async loadPrinting(key, set, cn, lang) {
    const path = api + '/cards/' + [set, cn].map(encodeURIComponent).join('/');
    const localized = lang && await this.request(path + '/' + encodeURIComponent(lang));
    const response = localized || await this.request(path);
    const record = { savedAt: Date.now(), status: 'not_found' };
    if (response) {
      const data = await response.json();
      const faces = data.card_faces || [data];
      Object.assign(record, { status: 'ok', id: data.id, en_name: data.name, set_code: set,
        collector_number: cn, lang, resolved_lang: data.lang || 'en',
        images: faces.map(f => image(f.image_uris) || image(data.image_uris)),
        separate_images: faces.length > 1 && faces.every(f => image(f.image_uris)) });
    }
    return this.store.writePrinting(key, record);
  }

  async getPrintingImage(setCode, collectorNumber, lang, face = 0, { expectedName = '', signal } = {}) {
    const fields = printingFields(setCode, collectorNumber, lang);
    if (!fields || ![0, 1].includes(face)) return null;
    const { set, cn } = fields;
    lang = fields.lang;
    signal?.throwIfAborted();
    const key = printingKey(set, cn, lang);
    let record = this.store.readPrinting(key);
    const ttl = record?.status === 'not_found' ? DAY : 30 * DAY;
    if (!record || Date.now() - record.savedAt >= ttl) {
      // Metadata is shared across faces and callers. Each image download keeps its own signal.
      if (!this.pendingPrintings.has(key)) {
        this.pendingPrintings.set(key, this.loadPrinting(key, set, cn, lang)
          .finally(() => this.pendingPrintings.delete(key)));
      }
      record = await this.pendingPrintings.get(key);
    }
    signal?.throwIfAborted();
    if (record.status !== 'ok') return null;
    if (expectedName && front(record.en_name) !== front(expectedName)) return null;
    const source = record.images[face];
    if (!URL.canParse(source)) return null;
    // 只接受 Scryfall 文件源的 https 地址；校验在 imageOnce/downloadImage 里统一做。
    if (!String(source).startsWith(FILE_ORIGIN)) return null;
    const file = 'print_' + key + '_' + face + '.jpg';
    let bytes = this.store.readImage(file);
    if (!bytes) {
      bytes = await this.imageOnce(file, source, signal);
      if (!bytes) return null;
      if (source !== this.store.readPrinting(key)?.images?.[face]) return null;
    }
    const resolvedLang = record.resolved_lang;
    return { bytes, resolvedLang, fallback: Boolean(lang && resolvedLang && lang !== resolvedLang) };
  }

  async getCardImage(id, face, lang, signal) {
    const source = this.store.imageSource(id, face, lang);
    if (!source) return null;
    const key = id + '_' + face + '_' + lang + '.jpg';
    const cached = this.store.readImage(key);
    if (cached) return cached;
    const bytes = await this.imageOnce(key, source, signal);
    if (!bytes) return null;
    // 下载期间卡片元数据可能换成新图源，旧图不返回。
    if (source !== this.store.imageSource(id, face, lang)) return null;
    return bytes;
  }

  /**
   * 同一张图被多路同时要（格子、放大视图、中英切换）时只下载一次。
   * 调用方的 signal 只结束它自己的等待，不取消别人的下载；下载本身用默认超时。
   */
  async imageOnce(key, source, signal) {
    if (!this.pendingImages.has(key)) {
      this.pendingImages.set(key, this.downloadImage(key, source).finally(() => this.pendingImages.delete(key)));
    }
    const bytes = await this.pendingImages.get(key);
    signal?.throwIfAborted();
    return bytes;
  }

  async downloadImage(key, source) {
    const url = new URL(source);
    if (url.origin !== 'https://cards.scryfall.io' || url.username || url.password) return null;
    const response = await this.request(url, {});
    if (!response) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    this.store.writeImage(key, bytes);
    return bytes;
  }

  async autocomplete(q) {
    const data = await this.json('/cards/autocomplete?' + new URLSearchParams({ q }));
    return (data?.data || []).map(en_name => ({ en_name, zh_name: '', color_identity: '', source: 'scryfall' }));
  }
}
