import { validId } from './cache_store.mjs';
import { CardMatcher } from './card_matcher.mjs';
import { isInitialized } from './vault_client.mjs';

export function createApi({ store, vault, scryfall, session, translator, projectId }) {
  const routes = new Map();
  const get = (path, handler) => routes.set('GET ' + path, handler);
  const fail = (status, error) => Response.json({ error }, { status });
  let matcher, dictionaryKey;
  function dictionary() {
    const key = [vault.version, scryfall.catalog.savedAt, store.version].join('/');
    if (dictionaryKey !== key) {
      matcher = new CardMatcher(vault.dictionary, scryfall.catalog.names, store.aliases, store.metaByName);
      dictionaryKey = key;
    }
    return matcher;
  }

  function vaultStatus() {
    const initialized = isInitialized(vault.repoDir);
    return { project_id: projectId, vault_initialized: initialized,
      vault_mode: vault.repoDir ? (initialized ? 'project' : 'uninitialized') : 'standalone' };
  }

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
    if (isInitialized(vault.repoDir)) await vault.refresh();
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

  get('/api/image', async ({ id, face = '0', lang = 'en' }) => {
    if (!validId(id) || !['0','1'].includes(face) || !['en','zh'].includes(lang)) return fail(404, '未知卡图');
    const bytes = await scryfall.getCardImage(id, Number(face), lang);
    return bytes ? new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' } })
      : fail(404, '未知卡图');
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
  return { routes, vaultStatus, record, dictionary, refreshKey, onFocusChange: listener => session.onFocusChange(listener) };
}
