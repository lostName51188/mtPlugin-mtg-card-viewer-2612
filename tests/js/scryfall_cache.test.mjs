import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CacheStore, DAY, printingKey } from '../../plugins/mtg-card-viewer/core/cache_store.mjs';
import { ScryfallClient } from '../../plugins/mtg-card-viewer/core/scryfall_client.mjs';
import { MtgchClient } from '../../plugins/mtg-card-viewer/core/mtgch_client.mjs';
import { createApi } from '../../plugins/mtg-card-viewer/core/api_handlers.mjs';

const id = '00000000-1234-5678-abcd-000000000001';
const uris = label => ({normal:'https://cards.scryfall.io/normal/' + label + '.jpg'});
const base = {id,oracle_id:'abcdef12-1234-5678-abcd-001122334455',name:'Sol Ring',layout:'normal',
  color_identity:[],image_uris:uris('sol'),oracle_text:'Add {C}{C}.',legalities:{commander:'legal'}};
const translated = {printed_name:'阳光戒',printed_text:'加{C}{C}。',printed_type_line:'神器',image_uris:uris('zh'),set:'tst',set_name:'Test Set'};
const oid = n => 'abcdef12-1234-5678-abcd-00000000000' + n;
function setup(t, respond, limit, options = {}) {
  const dir = mkdtempSync(join(tmpdir(),'mtg-scry-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const store = new CacheStore(dir,limit), calls = [];
  const fetchImpl = async (input, options) => {
    const url = new URL(input);
    calls.push({url, options, time:performance.now()});
    assert.equal(options.headers['User-Agent'],'mtPlugin-mtg-card-viewer/1.3.0'); assert.equal(options.headers.Accept,'application/json');
    assert.ok(options.signal instanceof AbortSignal);
    const result = respond(url,options);
    if (result instanceof Response) return result;
    return result ? Response.json(result) : new Response(null,{status:404});
  };
  return {dir,store,calls,client:new ScryfallClient(store,{fetchImpl,...options})};
}

test('named 精确失败后 fuzzy；按最近发行查简中，中文别名与图片持久化', async t => {
  const {client,store,calls,dir} = setup(t,url => {
    if (url.searchParams.has('exact')) return null;
    if (url.searchParams.has('fuzzy')) return base;
    if (url.pathname === '/cards/search') {
      assert.equal(url.searchParams.get('order'),'released'); assert.equal(url.searchParams.get('dir'),'desc');
      assert.equal(url.searchParams.get('unique'),'prints');
      assert.equal(url.searchParams.get('q'),'oracleid:' + base.oracle_id + ' lang:zhs');
      return {data:[translated]};
    }
    if (url.hostname === 'cards.scryfall.io') return new Response(Buffer.from([0xff,0xd8,0xff]));
    assert.fail(url.href);
  });
  const card = await client.getCardDetails('Sol Rin');
  assert.equal(card.color_identity,'C'); assert.equal(card.faces[0].printed_type_line,'神器');
  assert.equal(card.zh_print_set_name,'Test Set'); assert.equal(card.has_zh_print,true);
  assert.equal(card.faces[0].image_url_zh,'/api/image?id='+id+'&face=0&lang=zh');
  assert.deepEqual(await client.getCardDetails('Sol Ring'),card);
  assert.equal(calls.length,3);
  assert.equal(store.aliases['阳光戒'],'Sol Ring');
  assert.ok(calls[1].time-calls[0].time >= 99);
  const bytes = await client.getCardImage(id,0,'zh');
  const cold = new ScryfallClient(new CacheStore(dir),{fetchImpl:assert.fail});
  assert.deepEqual(await cold.getCardImage(id,0,'zh'),bytes);
  assert.deepEqual(await cold.getCardDetails('Sol Ring'),card);
  assert.equal(calls.length,4);
});
test('collection 75 个一批，DFC 正面名二轮，中文点选才查询；无简中时转规范中文', async t => {
  const en = {...base,name:'Front // Back',layout:'transform',color_identity:['R','W'],image_uris:undefined,
    card_faces:['Front','Back'].map(name=>({name,image_uris:uris(name),oracle_text:name}))};
  const batches = [], langs = [], mtgchCalls = [];
  const mtgch = new MtgchClient({minInterval:0,fetchImpl:async input => {
    mtgchCalls.push(new URL(input));
    // 规范中文只给文本，不给中文卡图——BLB 之后的新牌没有官方中文印次。
    return Response.json({items:[{oracle_id:en.oracle_id,name:'正 // 背',scryfall_id:id,set:'tst',set_name:'Test Set',
      zhs_oracle:{name:'正',oracle_text:'正',type_line:'生物'},
      other_faces:[{face_name:'背面',zhs_oracle:{name:'背面',oracle_text:'背',type_line:'生物'}}]}]});
  }});
  const {client,store} = setup(t,(url,options) => {
    if (url.pathname === '/cards/collection') {
      const names = JSON.parse(options.body).identifiers.map(i=>i.name);
      batches.push(names);
      return {data:names.includes('Front') ? [en] : []};
    }
    if (url.pathname === '/cards/search') {
      langs.push(url.searchParams.get('q').split(':').at(-1));
      return null;
    }
    assert.fail(url.href);
  }, undefined, {mtgch});
  await client.prefetchCollection([en.name,...Array.from({length:75},(_,i)=>'Name '+i)]);
  assert.deepEqual(batches.map(b=>b.length),[75,1,1]); assert.deepEqual(batches[1],['Front']);
  assert.deepEqual(langs,[]);
  assert.deepEqual(mtgchCalls,[]);
  assert.equal(store.readCard(en.name).zhChecked,false);
  const card = await client.getCardDetails('Front');
  // 官方只查简体中文：繁中不是我们展示的中文，不查它。
  assert.deepEqual(langs,['zhs']);
  assert.equal(mtgchCalls.length,1);
  assert.equal(card.zh_text_kind,'normalized');
  assert.equal(card.has_zh_print,false);
  assert.equal(card.separate_images,true);
  assert.equal(card.color_identity,'WR'); assert.equal(card.faces[1].printed_name,'背面');
  assert.match(card.faces[1].image_url_en,/face=1&lang=en/);
  assert.equal(card.faces[1].image_url_zh,null);
  assert.equal(store.imageSource(id,1,'zh'),null);
  await client.getCardDetails(en.name);
  assert.deepEqual(langs,['zhs']); assert.equal(mtgchCalls.length,1);
});
test('批量预热：官方中文齐全时完全不请求 mtgch', async t => {
  const names = ['Sol Ring','Mana Crypt','Mox Diamond'];
  const mtgchCalls = [];
  const mtgch = new MtgchClient({minInterval:0,fetchImpl:async input => {
    mtgchCalls.push(new URL(input));
    return Response.json({items:[]});
  }});
  const {client,store} = setup(t,url => {
    if (url.pathname === '/cards/collection') {
      return {data:names.map((name,n) => ({...base,id:'00000000-1234-5678-abcd-00000000000'+n,oracle_id:oid(n),name}))};
    }
    if (url.pathname === '/cards/search') {
      const ids = (url.searchParams.get('q') || '').match(/[\da-f-]{36}/g) || [];
      return {data:ids.map(o => ({...translated,oracle_id:o,released_at:'2020-01-01'}))};
    }
    return null;
  }, undefined, {mtgch});
  await client.prefetchCollection(names);
  const records = names.map(name => store.readCard(name));
  assert.equal(await client.prefetchChinese(records),3);
  // 老牌都有官方简中印次，mtgch 一次都不该被问到。
  assert.deepEqual(mtgchCalls,[]);
  const saved = store.readCard(names[0]);
  assert.equal(saved.card.zh_text_kind,'official');
  assert.equal(saved.zhSchema,3);
});
test('旧来源规则的缓存按新规则重查一次，之后不再联网', async t => {
  const calls = [];
  const mtgch = new MtgchClient({minInterval:0,fetchImpl:async input => {
    calls.push(new URL(input));
    return Response.json({items:[]});
  }});
  const {client,store,dir} = setup(t,url => {
    if (url.searchParams.has('exact')) return base;
    if (url.pathname === '/cards/search') return {data:[translated]};
    return null;
  }, undefined, {mtgch});
  // 旧版本缓存：中文曾按「mtgch 优先」补过，没有来源版本号。
  store.writeCard({savedAt:Date.now(),zhChecked:true,zhSource:'mtgch',card:{...base,en_name:'Sol Ring',zh_name:'旧中文',
    faces:[{name:'Sol Ring',printed_name:'旧中文',printed_text:'旧规则',printed_type_line:'神器',oracle_text:'Add {C}{C}.'}]},
    images:{en:[uris('sol').normal],zh:[]}});
  const card = await client.getCardDetails('Sol Ring');
  assert.equal(card.zh_text_kind,'official');
  assert.equal(card.faces[0].printed_name,'阳光戒');
  assert.equal(store.readCard('Sol Ring').zhSchema,3);
  const cold = new ScryfallClient(new CacheStore(dir),{fetchImpl:async() => { throw Error('offline'); }});
  assert.equal((await cold.getCardDetails('Sol Ring')).zh_text_kind,'official');
});
test('带 lang:zhs 却没有中文牌名的空壳印次不算官方命中，继续取后面的真中文印次', async t => {
  // 实测：pl24 的 Dragon Tempest、mrd 的 Talisman of Impulse 都是 lang=zhs 而 printed_name 为空。
  const shell = {set:'pl24',released_at:'2024-01-01',image_uris:uris('shell')};
  const real = {...translated,printed_name:'龙袭风暴',set:'dtk',set_name:'Dragons of Tarkir',released_at:'2015-03-27'};
  const mtgchCalls = [];
  const mtgch = new MtgchClient({minInterval:0,fetchImpl:async input => {
    mtgchCalls.push(new URL(input)); return Response.json({items:[]});
  }});
  const {client} = setup(t,url => {
    if (url.searchParams.has('exact')) return {...base,name:'Dragon Tempest'};
    if (url.pathname === '/cards/search') return {data:[shell,real]};
    return null;
  }, undefined, {mtgch});
  const card = await client.getCardDetails('Dragon Tempest');
  assert.equal(card.zh_text_kind,'official');
  assert.equal(card.zh_name,'龙袭风暴');
  assert.equal(card.zh_print_set,'dtk');
  assert.equal(card.faces[0].printed_text,'加{C}{C}。');
  // 命中真官方中文后不该再问 mtgch。
  assert.deepEqual(mtgchCalls,[]);
});
test('官方只有空壳印次时落到规范中文，不留空白官方记录', async t => {
  const shell = {set:'mrd',released_at:'2003-10-02',image_uris:uris('shell')};
  const mtgchCalls = [];
  const mtgch = new MtgchClient({minInterval:0,fetchImpl:async input => {
    mtgchCalls.push(new URL(input));
    return Response.json({items:[{name:'Talisman of Impulse',oracle_id:base.oracle_id,
      zhs_oracle:{name:'冲动护符',oracle_text:'{T}：加{C}。',type_line:'神器',name_source:'MTGZH',text_source:'MTGZH'}}]});
  }});
  const {client} = setup(t,url => {
    if (url.searchParams.has('exact')) return {...base,name:'Talisman of Impulse'};
    if (url.pathname === '/cards/search') return {data:[shell]};
    return null;
  }, undefined, {mtgch});
  const card = await client.getCardDetails('Talisman of Impulse');
  assert.equal(mtgchCalls.length,1);
  assert.equal(card.zh_text_kind,'normalized');
  assert.equal(card.zh_name,'冲动护符');
  assert.equal(card.has_zh_print,false);
});
test('split 两面规则共用一个图源，无中文时仅展示英文，30 天后断网保留旧缓存', async t => {
  const split = {...base,name:'Fire // Ice',layout:'split',card_faces:[
    {name:'Fire',oracle_text:'damage'},{name:'Ice',oracle_text:'tap'}]};
  const {client,store} = setup(t,url => url.pathname === '/cards/named' ? split : null);
  const card = await client.getCardDetails('Fire // Ice');
  assert.equal(card.separate_images,false);
  assert.deepEqual(card.faces.map(f=>f.oracle_text),['damage','tap']);
  assert.equal(store.imageSource(id,0,'en'),store.imageSource(id,1,'en'));
  assert.equal(card.faces[1].image_url_zh,null); assert.equal(card.has_zh_print,false);
  store.writeCard({...store.readCard(split.name),savedAt:Date.now()-31*DAY});
  client.fetchImpl = async () => { throw Error('offline'); };
  assert.equal((await client.getCardDetails(split.name)).en_name,split.name);
});
test('过期词典保留旧值，刷新成功后 7 天内复用；autocomplete 不猜测颜色', async t => {
  const {dir,store,client,calls} = setup(t,url=>url.pathname==='/cards/autocomplete'?{data:['Sol Ring']}:{data:['New']});
  const stale = {names:['Old'],savedAt:Date.now()-8*DAY};
  writeFileSync(join(dir,'catalog-names.json'),JSON.stringify(stale));
  const offline = new ScryfallClient(store,{fetchImpl:async()=>{throw Error('offline');}});
  assert.deepEqual(await offline.ensureCatalogNames(),['Old']);
  client.catalog = stale;
  assert.deepEqual(await client.ensureCatalogNames(),['New']);
  await client.ensureCatalogNames(); assert.equal(calls.length,1);
  assert.deepEqual(await client.autocomplete('Sol'),[{en_name:'Sol Ring',zh_name:'',color_identity:'',source:'scryfall'}]);
});
test('裁定缓存按 UUID 原子替换，拒绝无效 ID', t => {
  const { store, dir } = setup(t, assert.fail);
  assert.equal(store.readRulings(id), null);
  for (const bad of [undefined, '', '../catalog-names', id + '/other']) {
    assert.throws(() => store.readRulings(bad), /ID/);
    assert.throws(() => store.writeRulings(bad, []), /ID/);
  }
  const before = Date.now();
  store.writeRulings(id, [{ comment: 'old' }]);
  store.writeRulings(id, []);
  const saved = JSON.parse(readFileSync(join(dir, 'rulings', id + '.json'), 'utf8'));
  assert.deepEqual(saved.rulings, []);
  assert.ok(saved.savedAt >= before && saved.savedAt <= Date.now());
  assert.deepEqual(new CacheStore(dir).readRulings(id), saved);
  assert.deepEqual(readdirSync(join(dir, 'rulings')), [id + '.json']);
});

test('并发裁定请求共用一次分页读取，同日保持原序，30 天内复用磁盘缓存', async t => {
  const ruling = (comment, published_at) => ({ comment, published_at, source: 'wotc' });
  const old = ruling('Older', '2021-01-01');
  const first = ruling('First', '2023-11-10');
  const second = ruling('Second', '2023-11-10');
  const { client, calls, dir } = setup(t, url => {
    assert.equal(url.origin + url.pathname, 'https://api.scryfall.com/cards/' + id + '/rulings');
    return url.search === '?page=2' ? { data: [second] } : { data: [old, { ...first, object: 'ruling' }], has_more: true };
  });
  const expected = [first, second, old];
  const results = await Promise.all([client.getCardRulings(id), client.getCardRulings(id, { refresh: true })]);
  assert.deepEqual(results, [expected, expected]);
  assert.equal(calls.length, 2);
  const path = join(dir, 'rulings', id + '.json');
  const saveAge = age => writeFileSync(path, JSON.stringify({ savedAt: Date.now() - age, rulings: expected }));
  saveAge(30 * DAY - 60000);
  const cold = new ScryfallClient(new CacheStore(dir), { fetchImpl: client.fetchImpl });
  assert.deepEqual(await cold.getCardRulings(id), expected);
  assert.equal(calls.length, 2);
  saveAge(30 * DAY + 1);
  let attempts = 0;
  cold.fetchImpl = async () => { attempts++; throw Error('offline'); };
  assert.deepEqual(await cold.getCardRulings(id), expected);
  assert.equal(attempts, 1);
  cold.fetchImpl = async () => Response.json({ data: [] });
  assert.deepEqual(await cold.getCardRulings(id), []);
  cold.fetchImpl = async () => Response.json({ data: [old] });
  assert.deepEqual(await cold.getCardRulings(id), []);
  assert.deepEqual(await cold.getCardRulings(id, { refresh: true }), [old]);
});

test('裁定接口校验 UUID，传递刷新参数，区分空裁定及上游错误', async t => {
  const { client, calls } = setup(t, () => ({ data: [] }));
  const call = routes({ scryfall: client });
  for (const bad of [{}, { id: 'bad' }]) assert.equal((await call('rulings', bad)).status, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual(await call('rulings', { id }), { id, rulings: [] });
  await call('rulings', { id, refresh: '0' });
  assert.equal(calls.length, 1);
  await call('rulings', { id, refresh: '1' });
  assert.equal(calls.length, 2);
  const other = '00000000-1234-5678-abcd-000000000002';
  client.fetchImpl = async () => new Response(null, { status: 503 });
  assert.deepEqual(await call('rulings', { id: other }), { id: other, rulings: [], error: 'Scryfall HTTP 503' });
  client.fetchImpl = async () => Response.json({ data: [] });
  assert.deepEqual(await call('rulings', { id: other }), { id: other, rulings: [] });
});

test('图片缓存超限按最近访问时间淘汰', t => {
  const {store,dir} = setup(t,assert.fail,8);
  store.writeImage('a.jpg',Buffer.alloc(4)); store.writeImage('b.jpg',Buffer.alloc(4));
  for (const file of ['a.jpg','b.jpg']) utimesSync(join(dir,'images',file),1,1);
  store.readImage('a.jpg');
  store.writeImage('c.jpg',Buffer.alloc(4));
  assert.deepEqual(readdirSync(join(dir,'images')).sort(),['a.jpg','c.jpg']);
});

test('两个实例交替写入共享图片目录时按实际总量淘汰', async t => {
  const {store,dir} = setup(t,assert.fail,8);
  const other = new CacheStore(dir,8);
  store.writeImage('a.jpg',Buffer.alloc(4));
  utimesSync(join(dir,'images','a.jpg'),1,1);
  await new Promise(resolve=>setTimeout(resolve,10));
  other.writeImage('b.jpg',Buffer.alloc(4));
  store.writeImage('c.jpg',Buffer.alloc(4));
  assert.deepEqual(readdirSync(join(dir,'images')).sort(),['b.jpg','c.jpg']);
});

function routes(deps) {
  const {routes} = createApi(deps);
  return (path, query) => routes.get('GET /api/'+path)(query);

}
test('图片路由先校验本地元数据白名单，已知 ID 返回二进制和长期强缓存头', async t => {
  const {client,store,calls} = setup(t,url => url.pathname==='/cards/named'?base:
    url.hostname==='cards.scryfall.io'?new Response(new Uint8Array([1,2,3])):null);
  const call = routes({store,scryfall:client});
  for (const q of [{id},{id:'invalid'},{id,face:'-1'},{id,lang:'jp'}]) assert.equal((await call('image',q)).status,404);
  assert.equal(calls.length,0);
  await client.getCardDetails(base.name);
  assert.equal((await call('image',{id,face:'1'})).status,404);
  const r = await call('image',{id});
  assert.equal(r.status,200); assert.equal(r.headers.get('content-type'),'image/jpeg');
  assert.equal(r.headers.get('Cache-Control'),'public, max-age=604800, immutable'); assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[1,2,3]);
});
test('列表立即返回、同一 etag 返回未变化；搜索去重并优先本地，单卡采用牌册颜色', async t => {
  const {client,store} = setup(t,assert.fail);
  const vault = {version:1, dictionary:[{en_name:'Sol Ring',zh_name:'阳光戒',color_identity:'C'}],
    lookupCard:async()=>({color_identity:'C'})};
  let focus = { card: null, seq: 0 };
  const session = {id:'abcdef12', state:{version:1}, getFocus: () => focus, listMentions:()=>[{en_name:'Sol Ring'}]};
  const warm = [];
  client.prefetchCollection = async names => { warm.push(names); };
  client.ensureCatalogNames = async () => [];
  client.autocomplete = async()=>[{en_name:'Sol Ring'},{en_name:'Sol Grail'}];
  client.getCardDetails = async()=>({color_identity:'W',zh_name:'阳光戒'});
  const call = routes({store,scryfall:client,vault,session});
  const query = {conversationId:'abcdef12'};
  const first = await call('conversation-cards',query);
  assert.equal(first.cards[0].en_name,'Sol Ring');
  assert.deepEqual(await call('conversation-cards',{...query,etag:first.etag}),{...query,etag:first.etag,focus,unchanged:true});
  focus = { card: 'Sol Ring', seq: 1 };
  const focused = await call('conversation-cards', {...query, etag:first.etag});
  assert.notEqual(focused.etag, first.etag);
  assert.deepEqual(focused.focus, focus);

  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(warm,[['Sol Ring']]);
  assert.deepEqual((await call('search',{q:'Sol'})).results.map(r=>r.en_name),['Sol Ring','Sol Grail']);
  assert.equal((await call('card',{name:'Sol Ring'})).card.color_identity,'C');
  vault.version++; vault.dictionary[0].in_vault_hint = 'owned';
  assert.equal((await call('conversation-cards',{...query,etag:first.etag})).cards[0].in_vault_hint,'owned');
});

test('更换中文印刷清除旧卡图，更换英文印刷移除旧 ID 白名单', async t => {
  const {store} = setup(t, assert.fail);
  const record = {
    card:{id, en_name:'Sol Ring', color_identity:'C'},
    images:{en:[uris('en').normal], zh:[uris('zh-old').normal]},
  };
  store.writeCard(record);
  store.writeImage(id + '_0_zh.jpg', Buffer.from('old print'));
  store.writeCard({...record, images:{...record.images, zh:[uris('zh-new').normal]}});
  assert.equal(store.readImage(id + '_0_zh.jpg'), null);
  assert.equal(store.imageSource(id, 0, 'zh'), uris('zh-new').normal);
  const newId = '00000000-1234-5678-abcd-000000000002';
  store.writeCard({...record, card:{...record.card, id:newId}});
  assert.equal(store.imageSource(id, 0, 'en'), null);
  assert.equal(store.imageSource(newId, 0, 'en'), uris('en').normal);
});

test('LRU 遍历后另一进程已删除图片或数据时视为未命中', async t => {
  const {store,dir} = setup(t,assert.fail,8);
  const fs = (await import('node:fs')).default;
  const {syncBuiltinESMExports} = await import('node:module');
  const original = fs.readdirSync;
  const imageDir = join(dir,'images');
  store.writeImage('a.jpg',Buffer.alloc(4));
  fs.readdirSync = function(path,...args) {
    const names = original.call(this,path,...args);
    if (path === imageDir && names.includes('a.jpg')) rmSync(join(imageDir,'a.jpg'));
    return names;
  };
  syncBuiltinESMExports();
  try {
    store.writeImage('b.jpg',Buffer.alloc(8));
    assert.equal(store.readImage('a.jpg'),null);
    assert.equal(store.readCard('已删除的数据'),null);
    assert.equal(store.readImage('b.jpg').length,8);
  } finally {
    fs.readdirSync = original;
    syncBuiltinESMExports();
  }
});

test('版本图合并不同面的元数据读取，保留 Unicode 编号并缓存实际回退语言', async t => {
  const {dir,store,client,calls} = setup(t,(u,opts) => {
    assert.equal(opts.redirect,'error');
    if (u.pathname.endsWith('/zhs')) return null;
    if (u.origin === 'https://api.scryfall.com') return {...base,name:'Front // Back',lang:'en',
      card_faces:['Front','Back'].map(name => ({image_uris:uris(name)}))};
    return new Response(u.pathname);
  });
  const load = (c,face) => c.getPrintingImage(' CMM ',' 123★ ',' ZHS ',face,{expectedName:'front'});
  const [a,b] = await Promise.all([load(client,0),load(client,1)]);
  assert.deepEqual(calls.filter(c=>c.url.hostname==='api.scryfall.com').map(c=>c.url.pathname),
    ['/cards/cmm/123%E2%98%85/zhs','/cards/cmm/123%E2%98%85']);
  assert.deepEqual(a,{bytes:Buffer.from('/normal/Front.jpg'),resolvedLang:'en',fallback:true});
  assert.equal(b.bytes.toString(),'/normal/Back.jpg');
  assert.equal(store.imageUrlById.size,0);
  const key = printingKey('cmm','123★','zhs');
  const saved = JSON.parse(readFileSync(join(dir,'printings',key+'.json'),'utf8'));
  assert.equal(saved.separate_images,true); assert.equal(saved.en_name,'Front // Back');
  assert.deepEqual(saved.images,[uris('Front').normal,uris('Back').normal]);
  const cold = new ScryfallClient(new CacheStore(dir),{fetchImpl:assert.fail});
  assert.deepEqual(await load(cold,1),b);
  store.writePrinting(key,{...saved,images:[uris('replacement').normal,saved.images[1]]});
  assert.equal(store.readImage('print_'+key+'_0.jpg'),null);
  assert.deepEqual(store.readImage('print_'+key+'_1.jpg'),b.bytes);
});

test('版本校验、命中、牌名不符与 404 负缓存（24 小时）', async t => {
  const {store,client,dir,calls} = setup(t,u => u.pathname.endsWith('/000') ? null :
    u.hostname === 'cards.scryfall.io' ? new Response('JPEG') : {...base,lang:'ja'});
  for (const args of [['x','1',''],['ab','1/2',''],['ab','a\\b',''],['ab','a b',''],
    ['ab','a|b',''],['ab','a\x7fb',''],['ab','x'.repeat(33),''],['ab','1','abcd'],['ab','1','',2]]) {
    assert.equal(await client.getPrintingImage(...args),null);
  }
  assert.equal(calls.length,0);
  const load = name => client.getPrintingImage('ab','A1','ja',0,{expectedName:name});
  const expected = {bytes:Buffer.from('JPEG'),resolvedLang:'ja',fallback:false};
  assert.deepEqual(await load('Sol Ring'),expected);
  assert.equal(await load('Other'),null);
  assert.deepEqual(await load('Sol Ring'),expected);
  assert.equal(calls.length,2);
  const key = printingKey('ab','A1','ja');
  assert.equal(store.readPrinting(key).status,'ok');
  const cold = new ScryfallClient(new CacheStore(dir),{fetchImpl:assert.fail});
  assert.deepEqual(await cold.getPrintingImage('ab','A1','ja',0,{expectedName:'Sol Ring'}),expected);
  const missing = () => client.getPrintingImage('ab','000','');
  assert.equal(await missing(),null); assert.equal(await missing(),null); assert.equal(calls.length,3);
  store.writePrinting(printingKey('ab','000',''),{savedAt:Date.now()-DAY,status:'not_found'});
  assert.equal(await missing(),null); assert.equal(calls.length,4);
});

test('版本图拒绝其他图源及 userinfo，成功元数据 30 天后刷新', async t => {
  let source = 'https://example.test/image.jpg';
  const {store,client,calls} = setup(t,() => ({...base,image_uris:{normal:source}}));
  const key = printingKey('ab','1','');
  for (const url of [source,'https://user@cards.scryfall.io/image.jpg','blob:https://cards.scryfall.io/image']) {
    source = url;
    assert.equal(await client.getPrintingImage('ab','1',''),null);
    store.writePrinting(key,{...store.readPrinting(key),savedAt:Date.now()-30*DAY});
  }
  assert.equal(calls.length,3);
  assert.ok(calls.every(c => c.url.hostname === 'api.scryfall.com'));
});

test('卡图文件源按 6 路并发下载，不再一路串行', async t => {
  const dir = mkdtempSync(join(tmpdir(),'mtg-img-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  let active = 0, peak = 0, calls = 0;
  const fetchImpl = async () => {
    calls += 1; active += 1; peak = Math.max(peak,active);
    await new Promise(resolve => setTimeout(resolve,20));
    active -= 1;
    return new Response(Buffer.from([0xff,0xd8,0xff]));
  };
  const client = new ScryfallClient(new CacheStore(dir),{fetchImpl});
  const started = performance.now();
  const urls = Array.from({length:12},(_,n)=>'https://cards.scryfall.io/normal/img'+n+'.jpg');
  const responses = await Promise.all(urls.map(url => client.request(new URL(url),{})));
  const elapsed = performance.now() - started;
  assert.equal(calls,12);
  assert.equal(responses.length,12);
  assert.ok(responses.every(response => response.status === 200));
  // 12 张、上限 6 路：峰值必须是 6；串行至少要 12×20=240ms，6 路约 40ms。
  assert.equal(peak,6);
  assert.ok(elapsed < 150,'12 张卡图耗时 '+Math.round(elapsed)+'ms，未并发');
});

test('同一张图多路并发只下载一次并共用结果', async t => {
  const dir = mkdtempSync(join(tmpdir(),'mtg-img-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  let calls = 0;
  const written = [];
  const store = { readCatalog:()=>null, imageUrlById:new Map(),
    imageSource:()=>'https://cards.scryfall.io/normal/sol.jpg',
    readImage:()=>null, writeImage:(key,data)=>written.push({key,size:data.length}) };
  const client = new ScryfallClient(store,{fetchImpl:async () => {
    calls += 1;
    await new Promise(resolve => setTimeout(resolve,20));
    return new Response(Buffer.from([1,2,3]));
  }});
  const results = await Promise.all([0,1,2,3].map(() => client.getCardImage(id,0,'en')));
  assert.equal(calls,1);
  assert.deepEqual(written,[{key:id+'_0_en.jpg',size:3}]);
  for (const bytes of results) assert.deepEqual([...bytes],[1,2,3]);
});
