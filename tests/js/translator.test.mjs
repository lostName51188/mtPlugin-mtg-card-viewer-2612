import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CacheStore, DAY } from '../../plugins/mtg-card-viewer/core/cache_store.mjs';
import { hasChinese, Translator } from '../../plugins/mtg-card-viewer/core/translator.mjs';

const env = { MTG_TRANSLATE_API_KEY: 'test-secret-abc', MTG_TRANSLATE_API_BASE: 'https://example.test/models///',
  MTG_TRANSLATE_MODEL: 'custom/model' };
const en = 'Draw a card.', zh = '抓一张牌。';
const ruling = { comment: en, published_at: '2026-02-04' };
const reply = texts => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(texts) }] } }] });
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mtg-translator-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new CacheStore(dir);
}
const offline = (store, env = {}) => new Translator(store, { env, fetchImpl: assert.fail });

test('hasChinese 识别汉字，严格校验翻译缓存键', t => {
  for (const value of ['', en, null, {}, undefined]) assert.equal(hasChinese(value), false);
  for (const value of ['A中', '戰場', '\u3400']) assert.equal(hasChinese(value), true);
  const store = setup(t);
  for (const key of ['../outside', 'a'.repeat(39), 'g'.repeat(40), null]) {
    assert.throws(() => store.readTranslation(key));
    assert.throws(() => store.writeTranslation(key, []));
  }
});

test('裁定只翻译缺中文的条目，以请求头认证，解析非思考部分并复用磁盘缓存', async t => {
  const store = setup(t);
  const existing = { comment: '已有中文' };
  const opts = { cardName: 'Test Card', zhName: '测试牌' };
  let calls = 0;
  const service = new Translator(store, { env: { ...env, GEMINI_API_KEY: 'unused', GOOGLE_API_KEY: 'unused' },
    fetchImpl(url, init) {
      calls++;
      assert.equal(url, 'https://example.test/models/custom%2Fmodel:generateContent');
      assert.ok(!url.includes(env.MTG_TRANSLATE_API_KEY));
      assert.equal(init.headers['x-goog-api-key'], env.MTG_TRANSLATE_API_KEY);
      assert.equal(init.headers['Content-Type'], 'application/json');
      assert.equal(init.redirect, 'error');
      assert.ok(init.signal instanceof AbortSignal);
      const body = JSON.parse(init.body);
      assert.equal(body.contents[0].role, 'user');
      assert.deepEqual(body.generationConfig,
        { temperature: 0.1, responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } });
      const input = JSON.parse(body.contents[0].parts[0].text.split('\n').at(-1));
      assert.deepEqual(input, { ...opts, texts: [en] });
      const fence = String.fromCharCode(96).repeat(3);
      return Response.json({ candidates: [{ content: { parts: [
        { thought: true, text: 'skip this' }, { text: fence + 'json\n[' }, { text: JSON.stringify(zh) + ']\n' + fence },
      ] } }] });
    } });
  const expected = { rulings: [{ ...existing, comment_zh: existing.comment, ai_translated: false },
    { ...ruling, comment_zh: zh, ai_translated: true }], translated: true, translation_error: '' };
  const batch = [existing, ruling];
  const results = await Promise.all([service.translateRulings(batch, opts), service.translateRulings(batch, opts)]);
  assert.deepEqual(results, [expected, expected]);
  assert.equal(calls, 1);
  const key = createHash('sha1').update(JSON.stringify({ v: 1, kind: 'rulings', cardName: opts.cardName, texts: [en] })).digest('hex');
  const disk = JSON.parse(readFileSync(join(store.dir, 'translations', key + '.json'), 'utf8'));
  assert.deepEqual(disk.translations, [zh]);
  assert.ok(disk.savedAt > Date.now() - DAY);
  const reopened = new Translator(new CacheStore(store.dir), { env, fetchImpl() { calls++; throw Error('offline'); } });
  assert.deepEqual(await reopened.translateRulings(batch, opts), expected);
  assert.equal(calls, 1);
});

test('全中文裁定直接返回原文', async t => {
  const store = setup(t);
  const service = offline(store);
  const original = { comment: zh };
  assert.deepEqual(await service.translateRulings([original]), {
    rulings: [{ ...original, comment_zh: zh, ai_translated: false }], translated: false, translation_error: '',
  });
});

test('仅因 thinkingConfig 或 thinkingBudget 返回 400 时去掉选项，最多重试一次', async t => {
  const store = setup(t);
  for (const [message, status, count, success] of [
    ['unknown THINKINGBUDGET', 400, 2, true], ['unknown thinkingConfig', 400, 2, false],
    ['unrelated', 400, 1, false], ['thinkingConfig', 503, 1, false],
  ]) {
    let calls = 0;
    const service = new Translator(store, { env, fetchImpl(_, init) {
      const config = JSON.parse(init.body).generationConfig;
      assert.equal('thinkingConfig' in config, ++calls === 1);
      if (success && calls === 2) return reply([zh]);
      return new Response(message, { status });
    } });
    const result = await service.translateRulings([ruling], { cardName: message + status });
    assert.equal(result.translated, success);
    assert.equal(calls, count);
  }
});

test('缓存过期时尝试更新，同一刷新模式去重，失败或缺密钥时仍可用旧译文', async t => {
  const store = setup(t);
  const key = createHash('sha1').update(JSON.stringify({ v: 1, kind: 'rulings', cardName: '', texts: [en] })).digest('hex');
  store.writeTranslation(key, [zh]);
  writeFileSync(join(store.dir, 'translations', key + '.json'), JSON.stringify({ savedAt: Date.now() - 31 * DAY, translations: [zh] }));
  for (const refresh of [true, false]) assert.deepEqual(await offline(store).translateTexts([en], { refresh }), [zh]);
  let calls = 0;
  const gate = deferred();
  const service = new Translator(store, { env, fetchImpl: async () => { calls++; await gate.promise; throw Error('offline'); } });
  const jobs = [false, true, true].map(refresh => service.translateTexts([en], { refresh }));
  assert.equal(calls, 2);
  gate.resolve();
  assert.deepEqual(await Promise.all(jobs), [[zh], [zh], [zh]]);
  assert.equal(service.pending.size, 0);
});

test('无缓存时缺密钥、网络及无效响应均保留原文，错误消息不含密钥', async t => {
  const store = setup(t);
  assert.equal(offline(store).configured, false);
  await assert.rejects(offline(store).translateTexts([en]), /未配置 AI 翻译服务/);
  for (const fetchImpl of [
    () => { throw Error('failed ' + env.MTG_TRANSLATE_API_KEY); },
    () => new Response(env.MTG_TRANSLATE_API_KEY, { status: 403 }),
    () => reply([]), () => reply(['  ']), () => reply([{}]), () => reply({}),
    () => Response.json({ candidates: [] }),
  ]) {
    const service = new Translator(store, { env, fetchImpl });
    const result = await service.translateRulings([ruling]);
    assert.deepEqual(result.rulings, [{ ...ruling, ai_translated: false, comment_zh: '' }]);
    assert.equal(result.translated, false);
    assert.ok(result.translation_error);
    assert.ok(!result.translation_error.includes(env.MTG_TRANSLATE_API_KEY));
  }
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

test('OpenAI 需要显式启用；兼容对象与数组并忽略推理内容', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wb-translator-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store = new CacheStore(dir);
  const implicit = new Translator(store,{env:{OPENAI_API_KEY:'unused'}});
  assert.equal(implicit.provider,'gemini'); assert.equal(implicit.configured,false);
  for (const [i, opt] of [{MTG_TRANSLATE_PROVIDER:'openai'},{MTG_TRANSLATE_OPENAI_BASE_URL:'https://example.test/v1/'}].entries()) {
    const service = new Translator(store, {env:{...opt,OPENAI_API_KEY:'test-secret'},fetchImpl:async(url, init)=>{
      assert.equal(init.headers.Authorization,'Bearer test-secret'); assert.equal(init.redirect,'error');
      assert.match(url,/\/v1\/chat\/completions$/);
      assert.match(JSON.parse(init.body).messages[0].content, /"translations"/);
      const answer = i ? ['译文'] : {translations:['译文']};
      return Response.json({choices:[{message:{reasoning_content:'思考',content:'<think>思考\n过程</think>'+JSON.stringify(answer)}}]});
    }});
    assert.equal(service.provider,'openai');
    const result = await service.translateRulings([ruling], { cardName: 'Test ' + i });
    assert.equal(result.translated, true);
    assert.deepEqual(result.rulings, [{ ...ruling, comment_zh: '译文', ai_translated: true }]);
  }
  const invalid = new Translator(store,{env:{MTG_TRANSLATE_PROVIDER:'openai',OPENAI_API_KEY:'test-secret'},fetchImpl:()=>{throw Error('test-secret')}});
  await assert.rejects(invalid.translateTexts(['other']), error=>!error.message.includes('test-secret'));
});

test('MTG_TRANSLATE_DISABLED=1 彻底禁用翻译，且非法/非 HTTPS 服务地址不在构造时崩溃', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-tr-sec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CacheStore(dir);
  const preSeed = new Translator(store, { env: { GEMINI_API_KEY: 'k' }, fetchImpl: async () => Response.json({ candidates: [{ content: { parts: [{ text: '["规则译文"]' }] } }] }) });
  assert.deepEqual(await preSeed.translateTexts(['Rule']), ['规则译文']);
  const disabled = new Translator(store, { env: { MTG_TRANSLATE_DISABLED: '1', GEMINI_API_KEY: 'k', GEMINI_API_BASE: 'http://evil.example/v1' } });
  assert.equal(disabled.configured, false);
  await assert.rejects(() => disabled.translateTexts(['Rule']), /已禁用/);

  const evil = new Translator(store, { env: { MTG_TRANSLATE_PROVIDER: 'openai', OPENAI_API_KEY: 'k', MTG_TRANSLATE_OPENAI_BASE_URL: 'http://localhost.evil.example/v1' } });
  assert.equal(evil.configured, false);
  await assert.rejects(() => evil.translateTexts(['Rule2']), /https/);

  const loop = new Translator(store, { env: { MTG_TRANSLATE_PROVIDER: 'openai', OPENAI_API_KEY: 'k', MTG_TRANSLATE_OPENAI_BASE_URL: 'http://127.0.0.1:8787/v1' } });
  assert.equal(loop.configured, true);
});
