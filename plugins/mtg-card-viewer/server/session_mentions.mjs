import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class SessionMentions {
  constructor(cacheDir, projectId, sessionId = randomUUID()) {
    this.id = sessionId;
    this.dir = join(cacheDir, projectId, 'sessions');
    this.path = join(this.dir, sessionId + '.json');
    try {
      this.state = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.state = { version: 0, cards: [] };
    }
    this.state.focus ??= { card: null, seq: 0, updatedAt: 0 };
    this.focusListeners = new Set();
    this.deckFocus = { deck_id: '', seq: 0 };
    this.deckListeners = new Set();
  }

  setDeckFocus(deckId) {
    this.deckFocus = { deck_id: deckId, seq: this.deckFocus.seq + 1 };
    for (const listener of this.deckListeners) listener({ ...this.deckFocus });
  }

  onDeckFocusChange(listener) {
    this.deckListeners.add(listener);
    return () => this.deckListeners.delete(listener);
  }

  getFocus() { return { ...this.state.focus }; }

  onFocusChange(listener) {
    this.focusListeners.add(listener);
    return () => this.focusListeners.delete(listener);
  }

  setFocus(cardName, cards = this.state.cards) {
    const focus = { card: cardName, seq: this.state.focus.seq + 1, updatedAt: Date.now() };
    this.save(cards, focus);
    for (const listener of this.focusListeners) listener(this.getFocus());
  }

  save(cards, focus = this.state.focus) {
    const state = { version: this.state.version + 1, cards, focus };
    mkdirSync(this.dir, { recursive: true });
    const tmp = this.path + '.tmp';
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, this.path);
    this.state = state;
  }

  recordMentions(cards, source, { focusCard } = {}) {
    if (!cards.length && !focusCard) return [];
    const entries = new Map(this.state.cards.map(row => [row.en_name.toLowerCase(), row]));
    const step = this.state.version + 1;
    const updated = [];
    for (const item of cards) {
      const card = typeof item === 'string' ? { en_name: item } : item;
      const name = card.en_name.trim();
      const key = name.toLowerCase();
      const old = entries.get(key);
      const row = { ...old, ...card, en_name: name, source, first_step: old?.first_step ?? step,
        last_step: step, last_order: updated.length, mentions: (old?.mentions || 0) + (card.mentions || 1) };
      entries.set(key, row);
      updated.push(row);
    }
    const mentions = [...entries.values()];
    if (focusCard) this.setFocus(focusCard, mentions);
    else this.save(mentions);
    return updated;
  }

  extractAndRecord(text, matcher) {
    return this.recordMentions(matcher.match([{ step_index: 0, text }]), 'paste');
  }

  listMentions() { return this.state.cards.slice(); }
  clearMentions() { this.save([]); }
}
