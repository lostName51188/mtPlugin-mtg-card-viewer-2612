import { createHash } from 'node:crypto';
import { DAY } from './cache_store.mjs';

export const hasChinese = text => typeof text === 'string' && /[\u3400-\u9fff]/.test(text);
const validTexts = (values, length) => Array.isArray(values) && values.length === length &&
  values.every(value => typeof value === 'string' && value.trim());
const isDisabled = value => /^(?:1|true|yes|on)$/i.test(String(value || '').trim());
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function validateApiBase(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return '翻译服务地址不是有效的 URL';
  }
  if (parsed.username || parsed.password) return '翻译服务地址不允许包含凭据';
  if (parsed.protocol === 'https:') return '';
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return '';
  return '翻译服务地址必须使用 https://（仅本地回环地址允许 http://）';
}

export class Translator {
  constructor(store, { fetchImpl = globalThis.fetch, env = process.env } = {}) {
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.disabled = isDisabled(env.MTG_TRANSLATE_DISABLED);
    this.configError = '';
    this.apiKey = '';
    this.apiBase = '';
    this.model = '';
    this.provider = 'gemini';
    if (!this.disabled) {
      this.apiKey = env.MTG_TRANSLATE_API_KEY || env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '';
      this.apiBase = (env.MTG_TRANSLATE_API_BASE || env.GEMINI_API_BASE ||
        'https://generativelanguage.googleapis.com/v1beta/models').replace(/\/+$/, '');
      this.model = env.MTG_TRANSLATE_MODEL || env.GEMINI_DEFAULT_MODEL || 'gemini-2.5-flash';
      this.provider = env.MTG_TRANSLATE_PROVIDER === 'openai' || env.MTG_TRANSLATE_OPENAI_BASE_URL ? 'openai' : 'gemini';
      if (this.provider === 'openai') {
        this.apiKey = env.MTG_TRANSLATE_API_KEY || env.MTG_TRANSLATE_OPENAI_API_KEY || env.OPENAI_API_KEY || '';
        this.apiBase = (env.MTG_TRANSLATE_OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
        this.model = env.MTG_TRANSLATE_MODEL || 'gpt-4o-mini';
      }
      if (this.apiKey) this.configError = validateApiBase(this.apiBase);
    }
    this.pending = new Map();
  }

  get configured() { return !this.disabled && Boolean(this.apiKey) && !this.configError; }

  async translateTexts(texts, { cardName = '', zhName = '', refresh = false } = {}) {
    const key = createHash('sha1').update(JSON.stringify({ v: 1, kind: 'rulings', cardName, texts })).digest('hex');
    const pendingKey = key + ':' + refresh;
    if (this.pending.has(pendingKey)) return this.pending.get(pendingKey);
    const load = async () => {
      if (this.disabled) throw new Error('AI 翻译已禁用');
      let cached;
      try {
        const record = this.store.readTranslation(key);
        if (validTexts(record?.translations, texts.length)) {
          cached = record.translations;
          if (!refresh && Date.now() - record.savedAt <= 30 * DAY) return cached;
        }
        if (this.configError) throw new Error(this.configError);
        if (!this.configured) throw new Error(this.disabled ? 'AI 翻译已禁用' : '未配置 AI 翻译服务');
        const parsed = await this.generate(texts, cardName, zhName);
        this.store.writeTranslation(key, parsed);
        return parsed;
      } catch (error) {
        if (cached) return cached;
        const message = String(error?.message || 'AI 翻译请求失败');
        if (this.apiKey && message.includes(this.apiKey)) {
          const fallback = '翻译请求失败';
          throw new Error(fallback.includes(this.apiKey) ? 'Request failed' : fallback);
        }
        throw new Error(message);
      }
    };
    const request = load().finally(() => this.pending.delete(pendingKey));
    this.pending.set(pendingKey, request);
    return request;
  }

  async generate(texts, cardName, zhName) {
    const prompt = [
      '你是专业万智牌（Magic: The Gathering）简体中文官方裁判与本地化译者。请将下列文本翻译为简体中文。',
      '使用万智牌简体中文官方术语，如触发式异能、起动式异能、替代性效应、非战斗伤害、法术力、结算、堆叠、操控、战场、坟墓场、放逐、永久物、指示物、指挥官、牌库、抓牌、弃牌、横置、重置、法术力值、施放、目标。',
      '原样保留法术力与符号，如 {T}、{1}、{R}、{W}、{U}、{B}、{G}、{C}、{X}、+1/+1。',
      '结合所提供的中英文牌名，保持本牌译名一致。',
      '翻译官方规则裁定。',
      this.provider === 'openai' ? '只返回 JSON 对象 {"translations": [...]}，译文数量和顺序与输入一致。' :
      '仅返回与输入文本数组等长、顺序一致的纯 JSON 字符串数组，不要添加编号或额外说明。',
      JSON.stringify({ cardName, zhName, texts }),
    ].join('\n');
    if (this.provider === 'openai') {
      const response = await this.fetchImpl(this.apiBase + '/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.apiKey },
        signal: AbortSignal.timeout(25000), redirect: 'error',
        body: JSON.stringify({ model: this.model, messages: [{ role: 'user', content: prompt }] }),
      });
      if (!response.ok) throw new Error('AI 翻译服务 HTTP ' + response.status);
      const data = await response.json();
      // Reasoning is separate from the answer. Some compatible servers also wrap it in the content.
      const content = data.choices?.[0]?.message?.content || '';
      const output = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      const parsed = JSON.parse(output.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
      const textsOut = parsed?.translations ?? parsed;
      if (!validTexts(textsOut, texts.length)) throw new Error('AI 翻译返回的文本与原文不匹配');
      return textsOut;
    }
    const generationConfig = { temperature: 0.1, responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } };
    const send = () => this.fetchImpl(this.apiBase + '/' + encodeURIComponent(this.model) + ':generateContent', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      signal: AbortSignal.timeout(25000), redirect: 'error',
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig }),
    });
    let response = await send();
    if (response.status === 400 && /thinkingConfig|thinkingBudget/i.test(await response.text())) {
      delete generationConfig.thinkingConfig;
      response = await send();
    }
    if (!response.ok) throw new Error('AI 翻译服务 HTTP ' + response.status);
    const data = await response.json();
    const parts = data.candidates?.[0]?.content?.parts || [];
    const output = parts.filter(part => part.thought !== true).map(part => part.text || '').join('').trim();
    const parsed = JSON.parse(output.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
    if (!validTexts(parsed, texts.length)) throw new Error('AI 翻译返回的文本与原文不匹配');
    return parsed;
  }

  async translateRulings(rulings, { cardName = '', zhName = '', refresh = false } = {}) {
    const missing = rulings.filter(r => !hasChinese(r.comment));
    try {
      const translations = missing.length ? await this.translateTexts(missing.map(r => r.comment),
        { cardName, zhName, refresh }) : [];
      let index = 0;
      return { rulings: rulings.map(r => hasChinese(r.comment)
        ? { ...r, comment_zh: r.comment, ai_translated: false }
        : { ...r, comment_zh: translations[index++], ai_translated: true }),
        translated: Boolean(missing.length), translation_error: '' };
    } catch (error) {
      return { rulings: rulings.map(r => ({ ...r, comment_zh: '', ai_translated: false })),
        translated: false, translation_error: error.message };
    }
  }
}
