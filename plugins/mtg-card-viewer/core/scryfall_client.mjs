import { setTimeout as delay } from 'node:timers/promises';
import { DAY, printingKey } from './cache_store.mjs';

import { USER_AGENT } from './version.mjs';

const api = 'https://api.scryfall.com';
const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
const front = name => name.split(' // ')[0].toLowerCase();
const image = uris => uris?.normal || uris?.border_crop || null;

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
  constructor(store, { fetchImpl = globalThis.fetch } = {}) {
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.turn = Promise.resolve();
    this.lastStart = -Infinity;
    this.catalog = store.readCatalog() || { names: [], savedAt: 0 };
    this.pending = new Map();
    this.pendingPrintings = new Map();
    this.pendingRulings = new Map();
  }

  async request(url, options = {}) {
    let response;
    this.turn = this.turn.then(async () => {
      if (options.signal?.aborted) return;
      while (performance.now() - this.lastStart < 100) await delay(100 - (performance.now() - this.lastStart));
      if (options.signal?.aborted) return;
      this.lastStart = performance.now();
      const signal = options.signal || AbortSignal.timeout(12000);
      response = Promise.resolve().then(() => this.fetchImpl(url, {
        ...options, headers: { ...headers, ...options.headers }, signal, redirect: 'error',
      }));
    });
    await this.turn;
    if (!response) options.signal?.throwIfAborted();
    const result = await response;
    if (result.status === 404) return null;
    if (!result.ok) throw new Error('Scryfall HTTP ' + result.status);
    return result;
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

  async chinese(oracle) {
    for (const lang of ['zhs', 'zht']) {
      const params = new URLSearchParams({ q: 'oracleid:' + oracle + ' lang:' + lang, unique: 'prints', order: 'released', dir: 'desc' });
      const data = await this.json('/cards/search?' + params);
      if (data?.data?.length) return data.data[0];
    }
    return null;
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
      if (record.zhChecked) return record.card;
      const zh = await this.chinese(record.card.oracle_id);
      // Preheated records contain the complete English aggregate, including face layout.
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
      card.zh_name = zh?.printed_name || card.faces.map(f => f.printed_name).filter(Boolean).join(' // ');
      if (card.zh_name) aliases[card.zh_name] = card.en_name;
      this.store.addAliases(aliases);
      this.store.writeCard({ ...record, card, zhChecked: true, images: { ...record.images, zh: sources } });
      return card;
    } catch (error) {
      if (old?.zhChecked) return old.card;
      if (!record) throw error;
      this.store.writeCard(record);
      return { ...record.card, zh_error: '中文印刷查询暂不可用' };
    }
  }

  async loadPrinting(key, set, cn, lang) {
    const path = '/cards/' + [set, cn].map(encodeURIComponent).join('/');
    const localized = lang && await this.json(path + '/' + encodeURIComponent(lang));
    const data = localized || await this.json(path);
    const record = { savedAt: Date.now(), status: 'not_found' };
    if (data) {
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
    if (expectedName && front(record.en_name) !== front(expectedName)) {
      this.store.writePrinting(key, { savedAt: Date.now(), status: 'not_found' });
      return null;
    }
    const source = record.images[face];
    if (!URL.canParse(source)) return null;
    const url = new URL(source);
    if (url.protocol !== 'https:' || url.origin !== 'https://cards.scryfall.io' || url.username || url.password) return null;
    const file = 'print_' + key + '_' + face + '.jpg';
    let bytes = this.store.readImage(file);
    if (!bytes) {
      const response = await this.request(url, { signal });
      if (!response) return null;
      bytes = Buffer.from(await response.arrayBuffer());
      if (source !== this.store.readPrinting(key)?.images?.[face]) return null;
      this.store.writeImage(file, bytes);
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
    const url = new URL(source);
    if (url.origin !== 'https://cards.scryfall.io' || url.username || url.password) return null;
    const response = await this.request(url, { signal });
    if (!response) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (source !== this.store.imageSource(id, face, lang)) return null;
    this.store.writeImage(key, bytes);
    return bytes;
  }

  async autocomplete(q) {
    const data = await this.json('/cards/autocomplete?' + new URLSearchParams({ q }));
    return (data?.data || []).map(en_name => ({ en_name, zh_name: '', color_identity: '', source: 'scryfall' }));
  }
}
