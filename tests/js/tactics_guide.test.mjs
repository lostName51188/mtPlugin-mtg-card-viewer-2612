import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tokenContext, tokenizeRichText, buildTacticsGuide, safeUrl, withTacticsFile } from '../../plugins/mtg-card-viewer/core/tactics_guide.mjs';

const card = (en_name, extra) => ({en_name,qty:1,...extra});
const cards = [card('Brainstorm'),card('Ponder'),card('Silence'),card('First Face // Last Face',{zh_name:'前面 // 后面'})];
const names = new Map(['Exile','Sacrifice','Recover','Fork','Flicker','Persist','Silver Tower','反击','抓牌','银色塔'].map(n=>[n,{en_name:n}]));
const ctx = tokenContext(cards,[],names);
const hits = tokens => tokens.filter(t=>t.card).map(t=>t.card);
test('自由文本采用完整多词边界，保留套牌、中文正面和显式单词', () => {
  const input = 'Exile your library; Sacrifice four Treasures. Recover fork flicker persist. 反击/抓牌/法术力。';
  assert.deepEqual(hits(tokenizeRichText(input,ctx)),[]);
  assert.deepEqual(hits(tokenizeRichText('Brainstorm Ponder Silence 前面 First Face 银色塔 Silver Towers xSilver Tower Silver Tower',ctx)),
    ['Brainstorm','Ponder','Silence','First Face // Last Face','First Face // Last Face','银色塔','Silver Tower']);
  const tokens = tokenizeRichText('[[Exile]] / \x60Sacrifice\x60 / 「反击」',ctx);
  assert.deepEqual(hits(tokens),['Exile','Sacrifice','反击']);
  assert.equal(tokens.map(t=>t.text).join(''),'Exile / Sacrifice / 反击');
});
test('等长影子不偏移 URL 后方的英文、中文和弯引号', () => {
  const s = "İ e\u0301 https://test.example/Ponder）Grafdigger’s　Cage / Ponder";
  const tokens = tokenizeRichText(s,ctx);
  assert.equal(tokens.map(t=>t.text).join(''),s.normalize('NFC'));
  assert.deepEqual(hits(tokens),["Grafdigger's Cage",'Ponder']);
});
test('组合步骤、前提和产出使用受限词典', () => {
  const d = buildTacticsGuide({custom_combos:[{name:'本地串联',cards:['Ponder']}],
    spellbook_combos:[{id:12,tier:'infinite_engine',manaValueNeeded:0,uses:[{card:'Demo Piece',zones:['G'],quantity:2}],
      description:'Exile your library with Silver Tower.\nSacrifice four Treasures using Demo Piece.',
      easyPrerequisites:'Silver Tower and Brainstorm',notablePrerequisites:'\x60Exile\x60 is available.',
      produces:['Exile your library','Ponder']}]},{},cards,names);
  assert.equal(d.combos.length,2);
  const c = d.combos[0]; assert.equal(c.category,'resource_engine'); assert.equal(c.mana_needed,'MV 0');
  assert.deepEqual(c.steps.map(hits),[[],['Demo Piece']]);
  assert.deepEqual(c.prerequisites.map(hits),[['Brainstorm'],['Exile']]);
  assert.deepEqual(c.produces,['放逐自己的牌库','Ponder']);
  assert.deepEqual(c.uses[0],{card:'Demo Piece',zones:['坟场'],quantity:2,state:[]});
});
test('失审时屏蔽精校文本，缺调度、导师和组合时安全回退', () => {
  const hand = {core_plan:{summary:['Ponder']},tutors:{items:[{card:'Ponder'}]}};
  for (const [reviewed_list, approved] of [[false,false],[null,false],[true,true],[undefined,true],['false',false]]) {
    const d = buildTacticsGuide({reviewed_list,guide:{tactical_guide:hand}},{},cards);
    assert.equal(d.tutors.items.length,approved ? 1 : 0);
    assert.deepEqual(hits(d.core_plan.summary[0]),approved ? ['Ponder'] : []);
    assert.ok(d.mulligan.summary.length); assert.deepEqual(d.combos,[]);
  }
});
test('导师目标必须在牌库且有可靠元数据，结构化字段对齐', () => {
  const main = ['Tolaria West','Enlightened Tutor','Unknown Search'].map(n=>card(n));
  main.push(card('Rock',{type_line:'Artifact',cmc:0}),card('Mystery'),card('Leader',{role:'commander',type_line:'Artifact',cmc:0}));
  const snapshot = {guide:{pilot_targets:['Ghost','Mystery','Rock','Leader']},strategy:{tutors:['Unknown Search'],
    mulligan:{packages:[{groups:[['Rock']],same_turn:true}],bottom:['Rock'],lands:['A','B']}},
    tactical_profile:{win_lines:{lines:[{cards:['Rock'],classification:'direct_win',mana_needed:3}]}}};
  const d = buildTacticsGuide(snapshot,{},main);
  for (const t of d.tutors.items) assert.deepEqual(t.targets.flatMap(s=>s.cards),t.card === 'Unknown Search' ? [] : ['Rock']);
  assert.equal(d.mulligan.lands,2); assert.ok(d.mulligan.packages[0].sameTurn);
  assert.equal(d.core_plan.win_lines[0].mana_needed,'MV 3');
});
test('仅安全外链及根目录内的单一战术文件可用', async t => {
  for (const s of ['http://commanderspellbook.com','https://a:b@commanderspellbook.com','https://commanderspellbook.com.example','/relative']) assert.equal(safeUrl(s,true),'');
  assert.equal(safeUrl('https://commanderspellbook.com/combo/5',true),'https://commanderspellbook.com/combo/5');
  const root = await mkdtemp(join(tmpdir(),'guide-')); t.after(()=>rm(root,{recursive:true,force:true}));
  const dir = join(root,'tactics'); await mkdir(dir);
  await writeFile(join(root,'other.tactics.json'),'{"secret":true}');
  await writeFile(join(dir,'demo.guide.json'),'{"secret":true}');
  for (const file of ['../other.txt','demo.txt','demo.guide.json']) assert.deepEqual(await withTacticsFile(dir,file,(_,read)=>read()),{});
});

test('攻略用旧牌库译名和正面别名可识别为同一张套牌牌', () => {
  const item = card('Front // Back', { zh_name:'新版正面 // 新版背面', vault_zh_name:'旧版正面 // 旧版背面' });
  const ctx = tokenContext([item]);
  assert.deepEqual(hits(tokenizeRichText('旧版正面 // 旧版背面，再用旧版正面或新版正面。',ctx)), Array(3).fill(item.en_name));
});
