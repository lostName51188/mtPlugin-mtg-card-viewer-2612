import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startHttp, preferredPort } from '../../plugins/mtg-card-viewer/server/http_server.mjs';
import { SessionMentions } from '../../plugins/mtg-card-viewer/server/session_mentions.mjs';
import { createApi } from '../../plugins/mtg-card-viewer/core/api_handlers.mjs';
import { CardMatcher } from '../../plugins/mtg-card-viewer/core/card_matcher.mjs';

test('项目端口冲突回退、HTML 注入、跨项目及跨站校验和刷新冷却', async t => {
  const projectId = 'a5cd01234567';
  const api = {refreshKey:(_,q)=>q.name.toLowerCase(), routes:new Map([
    ['GET /api/card',()=>({ok:true})],['POST /api/mentions/extract',()=>({cards:[]})],
  ])};
  const first = await startHttp({projectId,api,allowedOrigins:'https://preview.example'});
  t.after(()=>first.server.close());
  assert.equal(first.server.address().address,'127.0.0.1');
  assert.equal(first.server.address().port,preferredPort(projectId));
  const second = await startHttp({projectId,api});
  t.after(()=>second.server.close());
  assert.notEqual(first.baseUrl,second.baseUrl);
  const url = first.baseUrl;
  const page = await (await fetch(url+'/?project='+projectId)).text();
  const token = page.match(/name="viewer-token" content="([a-f0-9]{64})"/)[1];
  assert.match(page,new RegExp('src="/app.js\\?v=[^"]+project='+projectId));
  assert.doesNotMatch(page,new RegExp('[?&]token='+token));
  const conflict = await fetch(url+'/?project=other');
  assert.equal(conflict.status,409); assert.match(await conflict.text(), /该链接属于另一项目/);
  assert.equal((await fetch(url+'/api/card?project=other')).status,409);
  const deckPage = await (await fetch(url+'/decks?project='+projectId)).text();
  assert.ok(deckPage.includes('name="viewer-token" content="'+token+'"'));
  for (const asset of ['decks.js','decks.css']) assert.ok(deckPage.includes('/'+asset+'?v='));
  for (const document of [page, deckPage]) {
    const src = document.match(/src="(\/viewer_singleton\.js\?v=[\d.]+&amp;project=[^"]+)"/)[1];
    const response = await fetch(url + src.replace('&amp;', '&'));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/javascript/);
    assert.match(await response.text(), /window\.MTGViewerSingleton/);
    assert.ok(document.indexOf(src) < document.search(/src="\/(?:app|decks)\.js/));
  }
  for (const path of ['/decks','/decks.js','/decks.css','/viewer_singleton.js']) {
    const res = await fetch(url+path+'?project=other');
    assert.equal(res.status,409);
    assert.ok(res.headers.get('content-type').includes(path === '/decks' ? 'text/html' : 'application/json'));
  }
  const badHost = await new Promise((resolve,reject)=>{
    const req = request(url,{headers:{Host:'foreign.example'}},res=>{res.resume();resolve(res.statusCode)});
    req.on('error',reject);req.end();
  });
  assert.equal(badHost,403);
  const post = headers=>fetch(url+'/api/mentions/extract',{method:'POST',headers,body:'{"text":"Test"}'});
  assert.equal((await post({'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await post({'X-Viewer-Token':token})).status,200);
  assert.equal((await post({'Sec-Fetch-Site':'same-origin'})).status,200);
  assert.equal((await post({Origin:'https://preview.example'})).headers.get('access-control-allow-origin'),'https://preview.example');
  const force = headers=>fetch(url+'/api/card?name=Test&refresh=1',{headers});
  assert.equal((await force({})).status,403);
  assert.equal((await force({'X-Viewer-Token':token})).status,200);
  assert.equal((await force({'Sec-Fetch-Site':'none'})).status,429);
});

test('卡面翻译接口已移除，项目面板请求返回 404', async t => {
  const projectId = 'b6de01234568';
  const http = await startHttp({ projectId, api: createApi({ projectId }) });
  t.after(() => http.server.close());
  const response = await fetch(http.baseUrl + '/api/translate-rules?project=' + projectId + '&name=Deadpool', {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: '未知接口' });
});

test('提及持久化、按项目与进程实例隔离、中文提取及清空', t=>{
  const cache = mkdtempSync(join(tmpdir(),'wb-session-')); t.after(()=>rmSync(cache,{recursive:true,force:true}));
  const a = new SessionMentions(cache,'aaaa'), b = new SessionMentions(cache,'aaaa');
  const other = new SessionMentions(cache,'bbbb',a.id);
  const matcher = new CardMatcher([{en_name:'Sol Ring',zh_name:'阳光戒'}]);
  a.extractAndRecord('阳光戒 (Sol Ring)',matcher);
  assert.equal(a.listMentions()[0].mentions,1); assert.equal(a.listMentions()[0].source,'paste');
  assert.deepEqual(new SessionMentions(cache,'aaaa',a.id).listMentions(),a.listMentions());
  assert.deepEqual(b.listMentions(),[]); assert.deepEqual(other.listMentions(),[]);
  a.clearMentions(); assert.deepEqual(a.listMentions(),[]);
});


test('焦点事件校验项目、Host 和令牌，广播成功后可关闭活跃流', { timeout: 5000 }, async t => {
  const cache = mkdtempSync(join(tmpdir(), 'wb-events-'));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const session = new SessionMentions(cache, 'aaaa');
  const http = await startHttp({ projectId: 'aaaa', api: {
    onDeckFocusChange: cb => session.onDeckFocusChange(cb),
    onFocusChange: listener => session.onFocusChange(listener),
  } });
  t.after(() => http.server.close());
  const page = await (await fetch(http.baseUrl)).text();
  const headers = { 'X-Viewer-Token': page.match(/name="viewer-token" content="([^"]+)"/)[1] };
  const url = http.baseUrl + '/api/events?project=aaaa';
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url + '&project=bbbb', { headers })).status, 409);
  const hostStatus = await new Promise((resolve, reject) => {
    request(url, { headers: { ...headers, Host: 'foreign.example' } }, res => {
      res.resume(); resolve(res.statusCode);
    }).on('error', reject).end();
  });
  assert.equal(hostStatus, 403);
  const readers = await Promise.all([1, 2].map(async () => {
    const res = await fetch(url, { headers });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    return res.body.getReader();
  }));
  session.setDeckFocus('01');
  session.recordMentions(['Sol Ring'], 'tool', { focusCard: 'Sol Ring' });
  http.server.close();
  for (const reader of readers) {
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += Buffer.from(value).toString();
    }
    assert.equal(text, 'event: deck_focus\ndata: {"deck_id":"01","seq":1}\n\nevent: focus\ndata: {"card":"Sol Ring","seq":1}\n\n');
  }
  assert.ok(session.getFocus().updatedAt > 0);
  assert.deepEqual(new SessionMentions(cache, 'aaaa', session.id).getFocus(), session.getFocus());
});

test('版本图使用既有本地鉴权、编号解码与实际回退语言头', async t => {
  const args = [];
  const scryfall = {async getPrintingImage(...params) {
    args.push(params);
    return { bytes:Buffer.from([255,216,255]), resolvedLang:'en', fallback:params[2] === 'zhs' };
  }};
  const http = await startHttp({projectId:'aaaa',api:createApi({scryfall})});
  t.after(() => http.server.close());
  const page = await (await fetch(http.baseUrl)).text();
  const headers = {'X-Viewer-Token':page.match(/name="viewer-token" content="([^"]+)"/)[1]};
  const url = http.baseUrl + '/api/image?' + new URLSearchParams({set:'cmm',cn:'123★',name:'Front',face:'1'});
  assert.equal((await fetch(url)).status,403);
  for (const lang of ['zhs','']) {
    const res = await fetch(url+'&lang='+lang,{headers});
    assert.equal(res.status,200);
    assert.equal(res.headers.get('content-type'),'image/jpeg');
    assert.equal(res.headers.get('X-Printing-Lang-Fallback'),lang ? 'en' : null);
    assert.deepEqual([...new Uint8Array(await res.arrayBuffer())],[255,216,255]);
    const [set,cn,language,face,options] = args.at(-1);
    assert.deepEqual([set,cn,language,face,options.expectedName],['cmm','123★',lang,1,'Front']);
    assert.ok(options.signal instanceof AbortSignal);
  }
});
