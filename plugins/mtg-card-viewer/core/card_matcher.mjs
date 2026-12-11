import { readFileSync } from 'node:fs';
const stop = new Set(JSON.parse(readFileSync(new URL('./stopwords.json', import.meta.url))).map(s => s.toLowerCase()));
const firstToken = /^(?:[a-z0-9]+|.)/iu;
const token = /[a-z0-9]+|[^\sa-z0-9]/giu;
const deckLine = /^\s*\d+x?\s+([A-Za-z][^(\n]+)/;
const mana = /\{(?:[WUBRGCXYZST\d]+(?:\/[WUBRGP\d]+)?)\}/i;
const jargon = /指挥官|套牌|换入|换出|抓牌|反击|法术力|施放/;
const han = /\p{Script=Han}/u;
const front = s => s.split(' // ')[0];
export const cleanZh = value => typeof value === 'string' ? value.trim().replace(/\*+$/, '').trim() : '';
export const preferredZh = (cachedZh, vaultZh) => cleanZh(cachedZh) || cleanZh(vaultZh);

function lines(text) {
  const result = [];
  let block = null;
  let body = [];
  for (const line of text.split(/\r?\n/)) {
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (block) {
      if (fence && fence[1].startsWith(block.marker) && !fence[2].trim()) {
        if (['', 'txt'].includes(block.lang) && body.filter(s => deckLine.test(s)).length >= 3)
          result.push(...body.filter(s => deckLine.test(s)));
        block = null;
      } else body.push(line);
    } else if (fence) {
      block = { marker: fence[1], lang: fence[2].trim().toLowerCase() };
      body = [];
    } else result.push(line);
  }
  return result;
}

function nearby(line, hit, strong) {
  const start = Math.max(0, hit.start - 30);
  const end = hit.end + 30;
  return mana.test(line.slice(start, end)) ||
    strong.some(other => other.card !== hit.card && other.end >= start && other.start <= end);
}

export class CardMatcher {
  constructor(vault = [], catalog = [], aliases = {}, meta = new Map()) {
    this.names = new Map();
    this.buckets = new Map();
    this.cards = new Map();
    this.messageHits = new WeakMap();
    const addName = (name, card) => {
      const key = name.trim().toLowerCase();
      if (!key || this.names.has(key)) return;
      this.names.set(key, card);
      const prefix = key.match(firstToken)[0];
      if (!this.buckets.has(prefix)) this.buckets.set(prefix, new Set());
      this.buckets.get(prefix).add(key.length);
    };
    const metaByFront = new Map();
    for (const item of meta.values()) {
      if (!item.en_name?.includes(' // ')) continue;
      const key = front(item.en_name).toLowerCase();
      metaByFront.set(key, metaByFront.has(key) ? null : item);
    }
    const add = (en_name, source, row = {}) => {
      const key = en_name.toLowerCase();
      if (this.cards.has(key)) return this.cards.get(key);
      const cached = meta.get(key) || (!en_name.includes(' // ') && metaByFront.get(key));
      const cachedZh = cleanZh(cached?.zh_name), vaultZh = cleanZh(row.zh_name);
      const card = { en_name, source, in_vault_hint: 'none', ...row, zh_name: preferredZh(cachedZh, vaultZh),
        color_identity: row.color_identity || cached?.color_identity || '',
        is_game_changer: row.is_game_changer ?? cached?.is_game_changer ?? false };
      this.cards.set(key, card);
      for (const name of [en_name, front(en_name), cachedZh, front(cachedZh), vaultZh, front(vaultZh)]) addName(name, card);
      return card;
    };
    for (const row of vault) add(row.en_name, 'vault', row);
    for (const { en_name } of meta.values()) {
      if (en_name?.includes(' // ')) add(en_name, 'catalog');
    }
    for (const name of catalog) {
      if (name.includes(' // ') && !this.names.has(name.toLowerCase())) add(name, 'catalog');
    }
    for (const name of catalog) {
      // Scryfall's name catalog may list a face separately from its local full name.
      if (!this.names.has(name.toLowerCase())) add(name, 'catalog');
    }
    for (const [zh, en] of Object.entries(aliases)) {
      const card = this.cards.get(en.toLowerCase()) || add(en, 'catalog');
      const clean = cleanZh(zh);
      if (!card.zh_name) card.zh_name = clean;
      addName(clean, card);
    }
    for (const [key, lengths] of this.buckets) this.buckets.set(key, [...lengths].sort((a, b) => b - a));
  }

  search(q) {
    const key = q.trim().toLowerCase();
    if (!key) return [];
    const exact = this.names.get(key);
    const found = new Set(exact ? [exact] : []);
    for (const [name, card] of this.names) {
      if (name.includes(key)) found.add(card);
      if (found.size >= 20) break;
    }
    return [...found];
  }

  lineHits(raw) {
    // Collapse Markdown card links to one explicit mention, including their bilingual label.
    const viewerLink = /http:\/\/127\.0\.0\.1:\d+\/\?[^\s)\]<>]+/gi;
    const extractCardFromLink = link => {
      try {
        return new URL(link).searchParams.get('card') || '';
      } catch {
        return '';
      }
    };
    const linked = raw
      .replace(/\[([^\]\n]*)\]\((http:\/\/127\.0\.0\.1:\d+\/\?[^)\s]+)\)/gi, (_, label, link) => {
        const name = extractCardFromLink(link);
        if (name) return ' [[' + name + ']] ';
        const trimmed = label.trim();
        const paren = /^.+?\s*\(([^()]+)\)$/.exec(trimmed);
        const explicit = paren ? paren[1].trim() : trimmed;
        if (explicit && this.names.has(explicit.toLowerCase())) return ' [[' + explicit + ']] ';
        return ' ' + label + ' ';
      })
      .replace(viewerLink, link => {
        const name = extractCardFromLink(link);
        return name ? ' [[' + name + ']] ' : ' ';
      });
    let line = linked
      .replace(/(?:https?:\/\/|file:\/\/\/|(?:^|\s)\/(?:Users|home|tmp)\/)[^\s<>）)]+/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    const lower = line.toLowerCase();
    const hits = [];
    const explicit = [...line.matchAll(/\[\[([^[\]]+)\]\]/g)];
    for (const m of explicit) {
      const name = m[1].trim();
      const card = this.names.get(name.toLowerCase()) || (!han.test(name) && /[a-z]/i.test(name) ?
        { en_name: name, zh_name: '', color_identity: '', in_vault_hint: 'none' } : null);
      if (card && !(han.test(name) && [...name].length === 1)) hits.push({ card, start: m.index, end: m.index + m[0].length, strong: true });
    }
    let until = 0;
    for (const m of lower.matchAll(token)) {
      const start = m.index;
      if (start < until || explicit.some(e => start >= e.index && start < e.index + e[0].length)) continue;
      for (const length of this.buckets.get(m[0]) || []) {
        const end = start + length;
        if (end > lower.length) continue;
        const key = lower.slice(start, end);
        const card = this.names.get(key);
        if (!card || (/[a-z0-9]$/i.test(key) && /[a-z0-9_]/i.test(lower[end] || '')) ||
            (/^[a-z0-9]/i.test(key) && /[a-z0-9_]/i.test(lower[start - 1] || ''))) continue;
        const zh = han.test(key);
        if (zh && [...key].length === 1) continue;
        const before = line.slice(0, start);
        const after = line.slice(end);
        const wrap = [['「','」'], ['《','》'], ['“','”'], ['‘','’'], ['"','"'], ["'","'"], ['`','`'], ['**','**']]
          .some(([a,b]) => before.endsWith(a) && after.startsWith(b));
        const list = /^\s*(?:[-*+]|\d+[.)]|\d+x?)\s+(?:\*\*|`)?$/.test(before);
        const deck = /^\s*\d+x?\s+$/.test(before);
        const bilingual = !zh && (/\p{Script=Han}\s*[(（]\s*$/u.test(before) && /^\s*[)）]/.test(after) ||
          /^\s*[(（]\s*\p{Script=Han}+[)）]/u.test(after));
        const strong = zh ? wrap || list || [...key].length >= 3 :
          !stop.has(key) || deck || (list && wrap) || bilingual;
        hits.push({ card, start, end, zh, strong });
        until = end;
        break;
      }
    }
    hits.sort((a, b) => a.start - b.start);
    // Treat both names in a bilingual parenthesis as a single high-confidence occurrence.
    const merged = [];
    for (const hit of hits) {
      const prev = merged.at(-1);
      if (prev?.card === hit.card && prev.zh !== hit.zh &&
          /^\s*[(（]\s*$/.test(line.slice(prev.end, hit.start)) && /^\s*[)）]/.test(line.slice(hit.end))) {
        prev.end = hit.end + 1;
        prev.strong = true;
      } else merged.push(hit);
    }
    const strong = merged.filter(h => h.strong);
    return merged.filter(h => h.strong || nearby(line, h, strong) ||
      (!h.zh && jargon.test(line.slice(Math.max(0, h.start - 30), h.end + 30))))
      .map(h => ({ card: h.card, matched_by: line.slice(h.start, h.end) }));
  }

  match(messages) {
    const found = new Map();
    let ordinal = 0;
    for (const message of messages) {
      const { step_index, text } = message;
      let hits = this.messageHits.get(message);
      if (!hits) {
        hits = lines(text).flatMap(line => this.lineHits(line));
        this.messageHits.set(message, hits);
      }
      for (const { card, matched_by } of hits) {
        const key = card.en_name.toLowerCase();
        const item = found.get(key) || { ...card, matched_by, mentions: 0, first_step: step_index };
        item.mentions++;
        item.last_order = ++ordinal;
        item.last_step = step_index;
        found.set(key, item);
      }
    }
    return [...found.values()];
  }
}
