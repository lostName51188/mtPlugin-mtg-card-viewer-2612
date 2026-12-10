import { setTimeout as delay } from 'node:timers/promises';

// mtgch.com (SBWSZ) 公共读取接口：BLB 及以后新牌的中文（规范中文）唯一来源。
// 官方印刷中文在 ACR（2024-07-05）之后停止；BLB 本身已是 0。oracle 中文一直存在，
// 但断点之后只有这个源的规范中文，所以中文按 oracle 取、不按印次取。
// 文档：https://mtgch.com/api/v2/docs  规范：https://mtgch.com/api/v2/openapi.json
const DEFAULT_BASE = 'https://mtgch.com/api/v2';
const headers = { 'User-Agent': 'WorkBuddy-MTG-Card-Viewer/0.1', Accept: 'application/json' };
// /result 每个 IP 每分钟 60 次；留出余量，按 1.1 秒串行。
const MIN_INTERVAL = 1100;
// 一次 /result 最多塞 75 个 oracle_id（实测 75 张 200、80 张 400：查询串过长被拒）。
const BATCH_SIZE = 75;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const first = value => (typeof value === 'string' && value.trim() ? value.trim() : '');
const pick = (...values) => values.map(first).find(Boolean) || '';
const fold = value => value.toLowerCase();

/**
 * 逐面提取中文资料。中文只保留 oracle 级：规范中文（zhs_oracle）优先，
 * 印刷中文（zhs_card）只在没有规范中文时兜底——中文不按印次区分，
 * 也不把某个印次的印刷文本当成该牌的默认中文。
 */
function faceZh(face) {
  const oracle = face?.zhs_oracle || null;
  const printed = face?.zhs_card || null;
  const flavor = face?.zhs_flavor || null;
  const hasOracle = Boolean(oracle && (oracle.oracle_text || oracle.name || oracle.type_line));
  const hasPrint = Boolean(printed && (printed.printed_text || printed.name || printed.type_line));
  return {
    printed_name: pick(oracle?.face_name, oracle?.name, printed?.face_name, printed?.name),
    printed_text: pick(oracle?.oracle_text, printed?.printed_text),
    printed_type_line: pick(oracle?.type_line, printed?.type_line),
    flavor_text: pick(oracle?.flavor_text, flavor?.flavor_text, printed?.flavor_text),
    kind: hasOracle ? 'normalized' : (hasPrint ? 'printed' : 'none'),
    name_source: pick(oracle?.name_source, printed?.source),
    text_source: pick(oracle?.text_source, printed?.source, flavor?.text_source),
  };
}

/** 把一个印刷项（主面 + other_faces）整理成与本插件卡面顺序一致的中文资料。 */
function normalize(item) {
  if (!item) return null;
  const faces = [item, ...(item.other_faces || [])].map(faceZh);
  if (!faces.some(face => face.printed_name || face.printed_text)) return null;
  const oracle = item.zhs_oracle || null;
  const printed = item.zhs_card || null;
  const fullName = pick(oracle?.name, printed?.name) ||
    faces.map(face => face.printed_name).filter(Boolean).join(' // ');
  const kind = faces.some(face => face.kind === 'normalized') ? 'normalized'
    : faces.some(face => face.kind === 'printed') ? 'printed' : 'none';
  return {
    provider: 'mtgch',
    kind,
    name: fullName,
    faces,
    print: {
      scryfall_id: item.scryfall_id || '',
      set: item.set || '',
      set_name: item.set_name || '',
      set_translated_name: item.set_translated_name || '',
      collector_number: item.collector_number || '',
      source: pick(oracle?.text_source, printed?.source),
      multiverse_id: printed?.multiverse_id ?? null,
    },
    name_source: pick(oracle?.name_source, printed?.source),
    text_source: pick(oracle?.text_source, printed?.source),
  };
}

/** 同名不同印次时，优先选带规范中文、且主面资料完整的。 */
function best(items, wanted) {
  const exact = items.filter(item => fold(item.name || '') === fold(wanted) ||
    (item.face_name && fold(item.face_name) === fold(wanted)) ||
    (item.other_faces || []).some(face => face.face_name && fold(face.face_name) === fold(wanted)));
  const pool = exact.length ? exact : items;
  const score = item => {
    const faces = [item, ...(item.other_faces || [])];
    const oracle = faces.filter(face => face.zhs_oracle?.oracle_text || face.zhs_oracle?.name).length;
    const printed = faces.filter(face => face.zhs_card?.printed_text || face.zhs_card?.name).length;
    return (item.zhs_oracle ? 100 : 0) + oracle * 10 + (item.zhs_card ? 1 : 0) + printed * 0.1;
  };
  return pool.sort((a, b) => score(b) - score(a))[0] || null;
}

/** 批量结果的查找键：有 oracle_id 按 oracle_id，否则按牌名。 */
function batchKey(entry) {
  if (entry?.oracleId && UUID.test(entry.oracleId)) return 'o:' + fold(entry.oracleId);
  return entry?.name ? 'n:' + fold(entry.name) : '';
}

/** 无法按 oracle_id 归位时，用牌名（含各面名）认领结果。 */
function matchByName(chunk, item) {
  const names = new Set([item.name, item.face_name, ...(item.other_faces || []).map(face => face.face_name)]
    .filter(Boolean).map(fold));
  const frontName = fold((item.name || '').split(' // ')[0]);
  for (const entry of chunk) {
    const key = batchKey(entry);
    if (!key.startsWith('n:')) continue;
    if (names.has(fold(entry.name))) return key;
  }
  for (const entry of chunk) {
    const key = batchKey(entry);
    if (!key.startsWith('n:')) continue;
    if (fold((entry.name || '').split(' // ')[0]) === frontName) return key;
  }
  return '';
}

export class MtgchClient {
  constructor({ fetchImpl = globalThis.fetch, base = process.env.MTGCH_API_BASE || DEFAULT_BASE,
    minInterval = MIN_INTERVAL, timeout = 12000 } = {}) {
    this.fetchImpl = fetchImpl;
    this.base = base.replace(/\/+$/, '');
    this.minInterval = minInterval;
    this.timeout = timeout;
    this.turn = Promise.resolve();
    this.lastStart = -Infinity;
    this.pending = new Map();
  }

  async request(path, params) {
    const url = this.base + path + '?' + new URLSearchParams(params);
    let response;
    this.turn = this.turn.then(async () => {
      while (performance.now() - this.lastStart < this.minInterval) {
        await delay(this.minInterval - (performance.now() - this.lastStart));
      }
      this.lastStart = performance.now();
      response = Promise.resolve().then(() => this.fetchImpl(url, {
        headers, redirect: 'error', signal: AbortSignal.timeout(this.timeout),
      }));
    });
    await this.turn;
    let result = await response;
    if (result.status === 429) {
      const retry = Math.min(Number(result.headers.get('retry-after')) || 2, 10);
      await delay(retry * 1000);
      this.lastStart = performance.now();
      result = await this.fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(this.timeout) });
    }
    if (result.status === 404) return null;
    if (!result.ok) throw new Error('mtgch HTTP ' + result.status);
    return result.json();
  }

  async search(q, { pageSize = 20, unique = 'oracle_id', prefer } = {}) {
    const params = { q, view: 0, page_size: String(pageSize), unique, order: 'released', dir: 'desc' };
    if (prefer) params.prefer = prefer;
    const data = await this.request('/result', params);
    return Array.isArray(data?.items) ? data.items : [];
  }

  /** 规范中文优先、印刷中文兜底；任何失败都返回 null 交给 Scryfall 兜底。 */
  async chinese({ oracleId, name }) {
    const key = (oracleId && UUID.test(oracleId) ? 'o:' + oracleId.toLowerCase() : '') + '|n:' + fold(name || '');
    if (!this.pending.has(key)) {
      this.pending.set(key, this.resolve({ oracleId, name }).catch(() => null).finally(() => this.pending.delete(key)));
    }
    return this.pending.get(key);
  }

  /**
   * 批量取中文资料。导入一本牌册要补几百张牌，逐张走 resolve() 每张两次请求、
   * 又都排在 1.1 秒的串行队列后面，300 张就是十来分钟。这里按 75 张一批合并查询，
   * 同样的 300 张只要 4–8 次请求。
   * 返回 Map，键见 batchKey()（'o:<oracle_id>' 或 'n:<牌名小写>'）。
   */
  async batchChinese(entries) {
    const list = [];
    const seen = new Set();
    for (const entry of entries || []) {
      const key = batchKey(entry);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push(entry);
    }
    const out = new Map();
    for (let i = 0; i < list.length; i += BATCH_SIZE) {
      await this.resolveChunk(list.slice(i, i + BATCH_SIZE), out);
    }
    return out;
  }

  async resolveChunk(chunk, out) {
    try {
      for (const [key, value] of await this.searchMany(chunk, '')) out.set(key, value);
      // 极少数牌 /result 不带规范中文，再用 chinese:zhs 补一轮印刷中文。
      // 多数批次第一轮就齐，省掉这次请求。
      const missing = chunk.filter(entry => !out.get(batchKey(entry)));
      if (missing.length) {
        for (const [key, value] of await this.searchMany(missing, ' chinese:zhs')) out.set(key, value);
      }
    } catch {
      // 整批失败（限流、超时、查询被拒）时退回逐张：宁可慢，也不能整批丢中文。
      for (const entry of chunk) out.set(batchKey(entry), await this.chinese(entry).catch(() => null));
    }
  }

  /** 一次 /result 查一批牌；带 chinese:zhs 时只取有官方简体中文印刷资料的印次。 */
  async searchMany(chunk, filter) {
    const byOracle = chunk.every(entry => entry.oracleId && UUID.test(entry.oracleId));
    const terms = byOracle
      ? chunk.map(entry => 'oracle_id:' + entry.oracleId.toLowerCase())
      : chunk.map(entry => 'name="' + String(entry.name || '').replace(/"/g, '') + '"');
    const q = '(' + terms.join(' or ') + ')' + filter;
    const items = await this.search(q, {
      pageSize: Math.min(100, Math.max(chunk.length, 20)), unique: 'oracle_id', prefer: 'chinese,default',
    });
    const out = new Map();
    for (const item of items) {
      const key = item.oracle_id ? 'o:' + fold(item.oracle_id) : '';
      const value = normalize(item);
      if (!value) continue;
      const target = key && chunk.some(entry => batchKey(entry) === key) ? key : matchByName(chunk, item);
      if (target) out.set(target, value);
    }
    return out;
  }

  async resolve({ oracleId, name }) {
    const base = oracleId && UUID.test(oracleId) ? 'oracle_id:' + oracleId.toLowerCase() : 'name="' + (name || '').replace(/"/g, '') + '"';
    if (!oracleId && !name) return null;
    const wanted = name || '';
    // 1) 规范中文（oracle 级）：这是默认展示的中文，与印次无关。
    const oracle = await this.search(base, { pageSize: 20, prefer: 'chinese,default' });
    const normalized = normalize(best(oracle, wanted));
    if (normalized) return normalized;
    // 2) 规范中文缺失时，才用带印刷中文的印次兜底。
    const printed = await this.search(base + ' chinese:zhs', { pageSize: 20, unique: 'scryfall_id' });
    return normalize(best(printed, wanted));
  }
}
