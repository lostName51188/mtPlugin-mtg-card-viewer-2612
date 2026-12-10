import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { withTacticsFile, buildTacticsGuide, safeUrl } from './tactics_guide.mjs';
import { printingFields } from './scryfall_client.mjs';
import { validId } from './cache_store.mjs';
import { CardMatcher } from './card_matcher.mjs';
import { isInitialized, validDeckId } from './vault_client.mjs';

export function parseManaValue(cost, isLand = false) {
  if (isLand) return 0;
  let value = 0;
  for (const [, symbol] of (cost || '').matchAll(/\{([^}]+)\}/g)) {
    const first = symbol.toUpperCase().split('/')[0];
    if (/^\d+$/.test(first)) value += Number(first);
    else if (/^[WUBRGCS]$/.test(first)) value++;
  }
  return value;
}

export function deckStats(cards) {
  const stats = { total_cards: 0, unique_cards: new Set(cards.map(c => c.en_name)).size,
    true_land_count: 0, mdfc_land_count: 0, gc_count: 0, proxy_count: 0, in_transit_count: 0, unowned_count: 0,
    mana_curve: Object.fromEntries(['0','1','2','3','4','5','6','7+'].map(key => [key, 0])) };
  for (const c of cards) {
    stats.total_cards += c.qty;
    if (c.note_section_label === '地牌') stats.true_land_count += c.qty;
    else {
      if (c.is_mdfc) stats.mdfc_land_count += c.qty;
      stats.mana_curve[c.cmc >= 7 ? '7+' : Math.floor(c.cmc)] += c.qty;
    }
    if (c.is_game_changer) stats.gc_count++;
    if (c.physical_status === 'unowned') stats.unowned_count += c.qty;
    if (c.physical_status === 'proxy') stats.proxy_count += c.qty;
    if (c.physical_status === 'in_transit') stats.in_transit_count += c.qty;
  }
  stats.land_count = stats.true_land_count + stats.mdfc_land_count;
  return stats;
}

export function createApi({ store, vault, scryfall, session, translator, projectId, tacticsDir }) {
  const routes = new Map();
  const get = (path, handler) => routes.set('GET ' + path, handler);
  const fail = (status, error) => Response.json({ error }, { status });
  let matcher, dictionaryKey;
  function dictionary() {
    const key = [vault.version, scryfall?.catalog?.savedAt, store?.version].join('/');
    if (dictionaryKey !== key) {
      matcher = new CardMatcher(vault.dictionary, scryfall?.catalog?.names, store?.aliases, store?.metaByName);
      dictionaryKey = key;
    }
    return matcher;
  }

  const tacticsCache = new Map();
  async function deckTactics(deck, cards) {
    const names = dictionary().names;
    const notesHash = createHash('sha256').update(JSON.stringify([deck.deck_id,deck.notes_markdown,cards])).digest('hex');
    return withTacticsFile(tacticsRoot, deck.repo_txt_file, async (fileKey, read) => {
      const key = JSON.stringify([...fileKey, notesHash, dictionaryKey]);
      if (tacticsCache.has(key)) return tacticsCache.get(key);
      const pending = (async () => {
        const snapshot = await read();
        const combos = Array.isArray(snapshot.spellbook_combos) ? snapshot.spellbook_combos.filter(Boolean) : [];
        const tactics = combos.map(c => ({ id:String(c.id ?? ''), url:safeUrl(c.url,true),
          uses:(Array.isArray(c.uses) ? c.uses : []).map(u => typeof u === 'string' ? u : u?.card).filter(n=>typeof n === 'string'),
          produces:(Array.isArray(c.produces) ? c.produces : []).filter(n=>typeof n === 'string') }));
        return { tactics, tactics_guide:buildTacticsGuide(snapshot,deck,cards,names) };
      })();
      tacticsCache.set(key,pending);
      if (tacticsCache.size > 64) tacticsCache.delete(tacticsCache.keys().next().value);
      try { return await pending; }
      catch (err) { tacticsCache.delete(key); throw err; }
    });
  }

  const checkInitialized = () => vault.checkInitialized ? vault.checkInitialized() : isInitialized(vault.repoDir);
  const tacticsRoot = tacticsDir || (vault?.repoDir ? join(vault.repoDir, 'tactics') : '');
  function vaultStatus() {
    const initialized = checkInitialized();
    return { project_id: projectId, vault_initialized: initialized,
      vault_mode: vault.repoDir ? (initialized ? 'project' : 'uninitialized') : 'standalone' };
  }

  get('/api/vault/status', vaultStatus);

  const deckPrefetchState = { inFlight: new Set(), cooldownUntil: new Map() };
  function cached(name) {
    const record = store.readCard(name);
    if (record) return record;
    const front = name.split(' // ')[0].toLowerCase();
    const full = store.fullNameByFront?.get(front) || store.metaByName.get(front)?.en_name;
    return full && full.toLowerCase() !== name.toLowerCase() ? store.readCard(full) : null;
  }
  function prefetch(names) {
    const { inFlight, cooldownUntil } = deckPrefetchState;
    const now = Date.now();
    for (const [name, until] of cooldownUntil) if (until <= now) cooldownUntil.delete(name);
    const batch = [...new Set(names)].filter(name => !inFlight.has(name) && !cooldownUntil.has(name));
    if (batch.length) {
      for (const name of batch) inFlight.add(name);
      Promise.resolve().then(() => scryfall.prefetchCollection(batch))
        // 英文元数据到齐后紧接着批量补中文，避免每张牌各去补一次（单张 3–4 次请求）。
        .then(() => scryfall.prefetchChinese(batch.map(name => cached(name)).filter(Boolean)))
        .catch(() => {}).finally(() => {
          for (const name of batch) {
            inFlight.delete(name);
            if (!scryfall.fresh(cached(name))) cooldownUntil.set(name, Date.now() + 300000);
          }
        });
    }
    return names.some(name => inFlight.has(name));
  }
  const engineError = (e, status = 503) => Response.json({ error: e.message, error_code: e.code || 'VAULT_ERROR' },
    { status });
  get('/api/decks', async () => {
    try { return await vault.listDecks(); } catch (e) { return engineError(e); }
  });
  get('/api/deck', async ({ id }) => {
    if (!validDeckId(id)) return fail(400, '无效的套牌 ID');
    let data;
    try { data = await vault.getDeck(id); } catch (e) { return engineError(e, e.code === 'DECK_NOT_FOUND' ? 404 : 503); }
    if (!data.deck) return data;
    const stale = [];
    const guideCards = [];
    const cards = data.cards.map(c => {
      const record = cached(c.en_name);
      if (!scryfall.fresh(record)) stale.push(c.en_name);
      const card = record?.card, face = card?.faces?.[0];
      guideCards.push({en_name:c.en_name, full_name:card?.en_name, zh_name:c.zh_name || card?.zh_name,
        role:c.role, qty:c.qty, note_section_label:c.note_section_label, mana_cost:face?.mana_cost || card?.mana_cost || c.mana_cost,
        type_line:face?.type_line || c.primary_category, cmc:card?.cmc ?? c.cmc});
      const printings = c.printings || [];
      const printingUrls = {};
      if (printings.length) {
        const p = printings[0];
        const params = new URLSearchParams({ set: p.set_code, cn: p.collector_number,
          lang: p.lang || '', face: '0', name: c.en_name });
        printingUrls.printing_image_url = '/api/image?' + params;
        if (card?.separate_images || c.is_mdfc) {
          params.set('face', '1');
          printingUrls.printing_image_url_back = '/api/image?' + params;
        }
      }
      return { ...c, printings, ...printingUrls, card_id: card?.id || null, zh_name: c.zh_name || card?.zh_name || '',
        cmc: card?.cmc ?? parseManaValue(c.mana_cost, c.note_section_label === '地牌'),
        type_line: face?.type_line || c.primary_category, image_url_en: face?.image_url_en || null,
        image_url_zh: face?.image_url_zh || null, separate_images: Boolean(card?.separate_images),
        // has_zh_print 只表示「有官方中文印次」；中文能不能切要看 zh_text_kind。
        has_zh_print: Boolean(card?.has_zh_print), zh_text_kind: card?.zh_text_kind || 'none' };
    });
    const prefetching = prefetch(stale);
    return { ...data, cards, stats: deckStats(cards), missing_meta_count: cards.filter(c => !c.card_id).length,
      prefetching, ...await deckTactics(data.deck, guideCards) };
  });

  const warmed = new Set();
  get('/api/conversation-cards', ({ etag, sort }) => {
    const dict = dictionary();
    const conversationId = session.id;
    const { card, seq } = session.getFocus();
    const focus = { card, seq };
    const token = [session.id, session.state.version, seq, dictionaryKey, sort].join(':');
    if (etag === token) return { conversationId, etag: token, focus, unchanged: true };
    const cards = session.listMentions().map(row => ({ ...row, ...dict.names.get(row.en_name.toLowerCase()) }));
    const added = cards.map(row => row.en_name).filter(name => !warmed.has(name));
    if (added.length) {
      added.forEach(name => warmed.add(name));
      setImmediate(() => scryfall.prefetchCollection(added).catch(() => {}));
    }
    if (sort !== 'order') cards.sort((a,b) => b.last_step - a.last_step || b.last_order - a.last_order);
    return { conversationId, etag: token, cards, focus };
  });

  routes.set('POST /api/mentions/extract', async body => {
    const text = body?.text;
    if (typeof text !== 'string' || !text.trim()) return fail(400, '请粘贴文本');
    await scryfall.ensureCatalogNames();
    if (checkInitialized()) await vault.refresh();
    const cards = session.extractAndRecord(text, dictionary());
    return { cards };
  });

  get('/api/card', async ({ name, refresh }) => {
    if (!name?.trim()) return fail(400, '缺少牌名');
    name = dictionary().names.get(name.trim().toLowerCase())?.en_name || name.trim();
    const opts = { refresh: refresh === '1' };
    const [remote, local] = await Promise.all([
      scryfall.getCardDetails(name, opts).then(card => ({ card }), error => ({ card: null, error: error.message })),
      vault.lookupCard(name, opts),
    ]);
    if (remote.card) remote.card = { ...remote.card, color_identity: local.color_identity || remote.card.color_identity,
      zh_name: local.zh_name || remote.card.zh_name };
    return { ...remote, vault: local };
  });

  get('/api/stock', ({ name }) => name?.trim() ? vault.lookupCard(name, { refresh: true }) : fail(400, '缺少牌名'));

  get('/api/rulings', async ({ id, name = '', zhName = '', refresh }) => {
    if (!validId(id)) return fail(400, '无效的牌张 ID');
    try {
      const rulings = await scryfall.getCardRulings(id, { refresh: refresh === '1' });
      if (translator && rulings.length) {
        const meta = (!name || !zhName) ? store.cardMetaById(id) : null;
        const result = await translator.translateRulings(rulings, {
          cardName: name || meta?.en_name || '', zhName: zhName || meta?.zh_name || '', refresh: refresh === '1',
        });
        return { id, ...result };
      }
      return { id, rulings };
    } catch (error) {
      return { id, rulings: [], error: error.message };
    }
  });

  get('/api/search', async ({ q = '' }) => {
    if (!q.trim()) return { results: [] };
    await scryfall.ensureCatalogNames();
    const results = dictionary().search(q);
    if (results.length < 10) {
      const seen = new Set(results.map(item => item.en_name.toLowerCase()));
      for (const item of await scryfall.autocomplete(q).catch(() => [])) {
        const key = item.en_name.toLowerCase();
        if (!seen.has(key)) results.push(item);
        seen.add(key);
      }
    }
    return { results: results.slice(0, 20) };
  });

  get('/api/image', async ({ id, set, cn, face = '0', lang, name }, signal) => {
    if (!['0','1'].includes(face)) return fail(404, '未知卡图');
    // 卡图按 id/印次 + 面 + 语言唯一确定，内容不会再变，可以长期强缓存。
    const headers = { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800, immutable' };
    let bytes;
    if (id !== undefined) {
      lang ??= 'en';
      if (!validId(id) || !['en','zh'].includes(lang)) return fail(404, '未知卡图');
      bytes = await scryfall.getCardImage(id, Number(face), lang, signal);
    } else if (printingFields(set, cn, lang || '')) {
      const result = await scryfall.getPrintingImage(set, cn, lang || '', Number(face), { expectedName: name || '', signal });
      bytes = result?.bytes;
      // 语言回退的结果会随中文图补齐而改变，不能按「内容永不变化」强缓存。
      if (result?.fallback) {
        headers['X-Printing-Lang-Fallback'] = result.resolvedLang;
        headers['Cache-Control'] = 'private, max-age=86400';
      }
    }
    return bytes ? new Response(bytes, { headers }) : fail(404, '未知卡图');
  });
  get('/api/health', () => ({ ok: true, ...vaultStatus(), catalog_count: scryfall.catalog.names.length,
    vault_dict_count: vault.dictionary.length, translator_configured: translator.configured,
    translator_provider: translator.provider }));

  function record(names, source, { focusCard } = {}) {
    const dict = dictionary();
    const resolve = name => dict.names.get(name.trim().toLowerCase()) || store.metaByName.get(name.trim().toLowerCase()) || { en_name: name.trim() };
    const cards = names.map(resolve);
    const unique = new Map(cards.map(card => [card.en_name.toLowerCase(), card]));
    return session.recordMentions([...unique.values()], source, { focusCard: focusCard && resolve(focusCard).en_name });
  }
  function refreshKey(path, query) {
    if (path === '/api/rulings') return query.id?.toLowerCase();
    const name = query.name?.trim().toLowerCase();
    const canonical = dictionary().names.get(name)?.en_name.toLowerCase() || name;
    return store.metaByName.get(canonical)?.id || canonical;
  }
  return { setDeckFocus: id => session.setDeckFocus(id), onDeckFocusChange: cb => session.onDeckFocusChange(cb),
    routes, vaultStatus, record, dictionary, refreshKey, onFocusChange: listener => session.onFocusChange(listener) };
}
