// 世界の画面：世界の設定を読む・作る・直す。はじめは参加者の見え方で開き、制作者に切り替えると世界の真相が見える。
import { h, $, askChoice, bringTo } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { checkRuleData, checkWorld, worldExtension } from '../../engine/validate.mjs';
import { buildRules } from '../../engine/points.mjs';
import { describeDraw, validDraw } from '../../engine/gacha.mjs';
import { fitIncidents, incidentsOf } from '../../engine/incident.mjs';
import { WEIGHT, getWorld, stripMeta, worldGacha, backgrounds as loadBackgrounds } from '../catalog.mjs';
import { aiBox, aiNote, askAi, coverHead, jsonEditor, makeFields, nextBar, readCards, readPills, readText, repaint, roleBox } from './shared.mjs';
import { makeDesk } from './desk.mjs';
import { draftShelf } from './drafts.mjs';
import { printOf } from './merge.mjs';
import { namedInWorld, rewrite } from './names.mjs';
import { surveyWorlds } from './worlds.mjs';
import { moneyFields } from './money.mjs';
import { gearLine, gearRow, skillLine, skillRow } from './extras.mjs';
import { worldChanges } from './changes.mjs';
import { buildWorldPrompt } from './prompts.mjs';
import { blankGacha, gachaPanel, wishField } from './gacha.mjs';
import { newScenarioFor } from './scenario.mjs';
import { createFor } from '../charcreator/main.mjs';
import { playWith } from '../session/main.mjs';
import { setBackdrop } from '../hero.mjs';
import { thumbImg, PAGE_ART } from '../art.mjs';
import { go } from '../nav.mjs';
import { chosenWorld, chooseWorld } from '../place.mjs';

const st = { ready: false, data: null, ctx: null, bgs: null, store: null, gm: null, template: null, gacha: blankGacha(), openIncidents: new Set(), people: [], stories: [] }; // people・stories：自分のキャラクターと、全部のシナリオ
const root = () => $('#view-world');
const NAME = '（名前のない世界）';

const TEXTS = ['title', 'summary', 'genre', 'tone', 'technology', 'magic', 'currency', 'religion', 'history', 'gmGuide', 'secrets'];
const LISTS = ['regions', 'factions', 'peoples', 'glossary'];

function blankWorld() {
  return {
    formatVersion: 1, id: '', version: '0.1.0', title: '', summary: '', genre: '', tone: '', technology: '', magic: '',
    reincarnation: { arrivals: true, allowedOrigins: ['native', 'reborn', 'transferred', 'summoned', 'possessed', 'other'], fromWorlds: '', commonKnowledge: '' },
    currency: '銀貨', regions: [], factions: [], peoples: [], religion: '', history: '', glossary: [],
    gmGuide: '', secrets: '', backgrounds: [], startingPoints: 120, ruleExtensions: {}, ruleRestrictions: {},
  };
}

const desk = makeDesk({
  kind: 'world', ns: 'w', noun: '世界', fallback: NAME, render: () => render(),
  making: () => [['gacha', 'ガチャで引いた世界'], ['idea', '思いつきの世界']],
  list: async () => {
    const { worlds, people, stories } = await surveyWorlds(st.store);
    Object.assign(st, { people, stories });
    return worlds;
  },
  one: getWorld,
  lib: () => st.store.worlds,
  visible: () => true,
  cover: (w) => w.backgrounds?.[0],
  meta: (w) => [WEIGHT[w.weight], w.genre].filter(Boolean).join('・'),
  picked: chooseWorld,
  wanted: chosenWorld,
  check: (item) => checkWorld(st.ctx, { ...item.data, id: item.data.id || 'draft' }), // idは保存するときに決める
  adopt: (raw, item) => {
    const old = item.data;
    const w = adopt(raw);
    w.id = old.id;
    // 手直しの返答から異変の欄がまるごと抜けていたら、消したのではなく書き漏らしとみなす
    if (raw.incidents === undefined && old.incidents) w.incidents = old.incidents;
    if (old.gacha) w.gacha = old.gacha;
    return w;
  },
  revise: (item, text, errors) => buildWorldPrompt(st.data, buildRules(st.data, worldExtension(item.data)), st.bgs, { pitch: text, current: item.data, errors }),
  changes: (a, b) => worldChanges(a, b, { origin: originName, item: itemName, art: artName }),
  blockOf: (at) => at.split('/')[0],
  readable: () => true,
  // 欄まで指している所と、選び直せば直る所は、自分で直せる。内部の番号のような、画面に欄のない所はAIに頼む
  handy: (at) => ['origins', 'art', 'rules/off'].includes(at) || at.split('/').length > (at.startsWith('basic') || at.startsWith('gm') ? 1 : 2),
  lacking: (blank) => `${blank.map((p) => ({ 'basic/title': '世界の名前', 'basic/summary': '紹介', 'basic/genre': 'ジャンル' })[p.at]).join('・')}を書くと保存できます。`,
  next: (item) => nextSteps(item),
  saved: (item) => chooseWorld(item.key),
  named: namedInWorld, openNames: true, others: { find: storiesWith, fix: rewriteStories },
});
const { d } = desk;

const originName = (id) => st.data.origins.origins.find((o) => o.id === id)?.name ?? '知らないもの';
const itemName = (id) => st.data.equipment.equipment.find((e) => e.id === id)?.name ?? '知らない品物';
const artName = (id) => st.bgs.backgrounds.find((b) => b.id === id)?.label ?? '知らない絵';

// ---------- 名前を変えたとき ----------

/** この世界の、保存した自作のシナリオと、書きかけのシナリオ [{ saved, draft }]。 */
async function ownStories(worldId) {
  const drafts = draftShelf('scenario').list();
  const saved = (await st.store.scenarios.list()).filter((s) => s.worldId === worldId);
  return [...saved.map((s) => ({ saved: s, draft: drafts.find((x) => x.key === s.id) ?? null })), ...drafts.filter((x) => !x.base && x.data.worldId === worldId).map((draft) => ({ saved: null, draft }))];
}
/** 前の名前が残っているシナリオの呼び名の列。 */
async function storiesWith(item, change) {
  const hit = (x) => !!x && rewrite(x, change) !== x;
  return (await ownStories(item.key)).filter((x) => hit(x.saved) || hit(x.draft?.data)).map(({ saved, draft }) => `シナリオ「${draft?.data.title || saved?.title || '題名なし'}」`);
}
async function rewriteStories(item, change) {
  for (const { saved, draft } of await ownStories(item.key)) {
    const next = saved && rewrite(stripMeta(saved), change);
    const kept = next && JSON.stringify(next) !== JSON.stringify(stripMeta(saved)) ? await st.store.scenarios.save(next) : null;
    if (!draft) continue;
    draft.data = rewrite(draft.data, change);
    if (kept && draft.stamp === saved.updatedAt) Object.assign(draft, { stamp: kept.updatedAt, print: printOf(stripMeta(kept)) }); // この下書きの元が、いま保存したものに変わった。もともと古い版から書いていたなら、そのまま
    draftShelf('scenario').put(draft);
  }
}

/** 書きかけの世界と、引いたガチャを引き継ぐ（ページの新しい版が届いたとき）。 */
export const worldState = () => ({ ...desk.dump(), gacha: st.gacha });
export function restoreWorld(saved) {
  if (saved?.gacha) st.gacha = { ...blankGacha(), ...saved.gacha };
  desk.restore(saved);
}

async function prepare() {
  if (st.ready) return true;
  root().replaceChildren(h('p', { class: 'hint' }, '読み込み中…'));
  let loaded;
  try { loaded = await Promise.all([loadRules(), loadBackgrounds(), createStore(), createGm(), worldGacha()]); } catch (e) {
    root().replaceChildren(h('p', { class: 'status error' }, `読み込めませんでした。ページを読み込み直してください。（${e.message ?? e}）`));
    return false;
  }
  const [{ data }, bgs, store, gm, template] = loaded;
  Object.assign(st, { data, bgs, store, gm, template, ctx: checkRuleData(data, bgs).ctx, ready: true });
  // 抽選表が変わったら、前の版のページで引いた結果はもう読めない
  if (st.gacha.draw && !validDraw(template, st.gacha.draw)) st.gacha.draw = null;
  if (!template.types.some((t) => t.id === st.gacha.typeId)) st.gacha.typeId = '';
  return true;
}

export async function showWorld() {
  if (!await prepare()) return;
  await desk.refresh();
  if (!await desk.resume()) {
    if (!d.mode) await desk.openFirst(chosenWorld());
    else if (d.mode === 'item' && !d.item.dirty && !desk.busy(d.item.key)) {
      // 書きかけでなければ、ほかの画面で選んだ世界に合わせ、中身も読み直す
      const now = d.rows.some((x) => x.id === chosenWorld()) ? chosenWorld() : d.item.key;
      if (!await desk.open(now)) await desk.openFirst(chosenWorld());
    }
  }
  render();
}

/** ほかの画面から「世界を作る」で来たとき。世界ガチャの欄を開く。go('world') のあとに呼ぶ。 */
export const newWorld = () => desk.goMode('gacha');

/** シナリオの画面から、舞台の世界を読みに来たとき。 */
export async function readWorld(id) {
  await go('world');
  if (await desk.open(id)) { render(); bringTo($('#view-world .ws-editor')); }
}

/** 冒険の一覧から、保存していない変更や直したほうがよい所のある世界を開きに来たとき。 */
export async function openWorld(id) {
  chooseWorld(id);
  await go('world');
  if (!await desk.open(id)) return;
  render();
  bringTo($(d.item.dirty ? '#view-world .ws-editor' : '#w-check'));
}

// ---------- AIの返答を受け取る ----------

const str = (v) => (v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(str).filter(Boolean).join('、') : typeof v === 'object' ? '' : String(v));
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

/** AIが返した世界を、抜けた欄や形の違う欄を補って、編集用の形にする。 */
function adopt(raw) {
  if (!plain(raw)) throw new Error('AIの返答を読めませんでした。もう一度試してください。');
  const blank = blankWorld();
  const re = plain(raw.reincarnation) ?? {};
  const w = {
    ...blank, ...raw,
    ...Object.fromEntries(TEXTS.map((k) => [k, str(raw[k]) || blank[k]])),
    ...Object.fromEntries(LISTS.map((k) => [k, (Array.isArray(raw[k]) ? raw[k] : []).filter(plain)])),
    reincarnation: {
      ...re, arrivals: re.arrivals !== false, allowedOrigins: Array.isArray(re.allowedOrigins) ? re.allowedOrigins.map(str).filter((id) => st.ctx.originIds.has(id)) : blank.reincarnation.allowedOrigins,
      fromWorlds: str(re.fromWorlds), commonKnowledge: str(re.commonKnowledge),
    },
    formatVersion: 1, version: str(raw.version) || blank.version, startingPoints: Number.isInteger(raw.startingPoints) ? raw.startingPoints : blank.startingPoints,
    backgrounds: (Array.isArray(raw.backgrounds) ? raw.backgrounds : []).filter((id) => st.ctx.bgIds.has(id)), // 手持ちにない絵は、使えないので落とす
    ruleExtensions: plain(raw.ruleExtensions) ?? {}, ruleRestrictions: plain(raw.ruleRestrictions) ?? {},
  };
  if (!/^[a-z][a-z0-9_]*$/.test(w.id)) w.id = '';
  for (const k of ['regions', 'factions', 'peoples']) freshIds(w[k]);
  for (const k of ['pitches', 'pick']) delete w[k]; // 企画の下書き。世界には残さない
  if (!['old', 'modern'].includes(w.era)) delete w.era;
  if (!['light', 'medium', 'heavy'].includes(w.weight)) delete w.weight;
  const jobs = jobsOf(raw, w);
  if (jobs.length) w.jobs = jobs; else delete w.jobs;
  // 異変のない世界なら、空の欄は持たせない
  const incidents = (Array.isArray(raw.incidents) ? raw.incidents : []).filter(plain);
  if (incidents.length) w.incidents = incidents; else delete w.incidents;
  if (w.defaultIncident && !incidents.some((x) => x.id === w.defaultIncident)) delete w.defaultIncident;
  return w;
}

/** この世界の境遇。知らない特徴や技能は外す。 */
function jobsOf(raw, w) {
  const own = (k) => (Array.isArray(w.ruleExtensions?.[k]) ? w.ruleExtensions[k] : []).map((x) => x?.id);
  const known = (ids, more) => (list) => (Array.isArray(list) ? list : []).filter((id) => ids.has(id) || more.includes(id));
  const [traits, skills] = [known(st.ctx.traitIds, own('traits')), known(st.ctx.skillIds, own('skills'))];
  const list = (Array.isArray(raw.jobs) ? raw.jobs : []).filter((j) => plain(j) && str(j.name) && str(j.note))
    .map((j, i) => ({ id: /^[a-z][a-z0-9_]*$/.test(str(j.id)) ? j.id : `job_${i + 1}`, name: str(j.name), note: str(j.note), traits: traits(j.traits), skills: skills(j.skills), ...(j.kit && buildRules(st.data, worldExtension(w)).kits.some((k) => k.id === j.kit) ? { kit: j.kit } : {}) }));
  freshIds(list);
  return list;
}

/** 番号がぶつかっている行に、新しい番号を振る。 */
function freshIds(list) {
  const seen = new Set();
  for (const x of list) {
    if (x.id && seen.has(x.id)) { let n = 2; while (list.some((y) => y.id === `${x.id}_${n}`)) n++; x.id = `${x.id}_${n}`; }
    seen.add(x.id);
  }
}

/** 引いた設定で、世界を書いてもらう。 */
function writeGacha() {
  const g = st.gacha;
  return askAi(desk.aiOf('gacha'), 'bar', async (signal, gm) => {
    const draw = structuredClone(g.draw);
    const { hide, wish } = g;
    const { type, items, incidents } = describeDraw(st.template, draw);
    const raw = await gm.json(buildWorldPrompt(st.data, buildRules(st.data), st.bgs, { pitch: wish.trim(), gacha: { template: st.template, draw } }), { tier: 'complex', signal });
    signal.throwIfAborted();
    const w = adopt(raw);
    delete w.incidents;
    if (incidents.length) w.incidents = fitIncidents(raw.incidents, incidents);
    // 選べる転生のしかたは抽選表で決まっているので、AIの返答ではなく表の値を使う
    Object.assign(w.reincarnation, { arrivals: type.arrivals, allowedOrigins: st.data.origins.origins.map((o) => o.id).filter((id) => type.allowedOrigins.includes(id)) });
    w.gacha = { seed: draw.seed, type: type.name, items: items.map((i) => ({ label: i.label, name: i.name, secret: i.secret })), hidden: hide };
    // 秘密の要素を見ながら引いたなら、もう制作者の立場
    return desk.deliver(desk.newDraft(w, { peeked: !hide }), 'gacha', { maker: !hide });
  });
}

// ---------- 画面 ----------

function render() {
  if (!st.ready) return;
  setBackdrop('world', d.mode === 'gacha' ? PAGE_ART.fate : PAGE_ART.world);
  const first = d.mode === 'item' && isFirstLook();
  repaint(root(), first ? startSheet() : null, h('div', { class: 'workshop' }, listSheet(first), mainSheet()));
}

/** まだ何も作っていない人への、はじめの札。 */
const startSheet = () => h('section', { class: 'sheet ws-start' },
  h('h2', {}, '世界の作り方'),
  h('div', { class: 'start-cards' }, [
    ['bg_fate', '世界ガチャで作る', '好きな言葉から、世界のおおまかな設定を引きます。気に入ったら、名前や地域や歴史はAIが書きます。', h('button', { type: 'button', class: 'btn primary', id: 'btn-gacha', onclick: () => desk.goMode('gacha') }, 'ガチャを引く（おすすめ）')],
    ['bg_scenario', '思いつきから作る', '「こんな世界がいい」と一言書くと、AIが設定をひとそろい書きます。白紙から自分で書くこともできます。', h('button', { type: 'button', class: 'btn', id: 'btn-idea', onclick: () => desk.goMode('idea') }, '思いつきを書く')],
    ['bg_world', '公式の世界で遊ぶ', 'はじめから入っている世界です。作らなくても、そのままキャラクターを作って遊べます。', h('button', { type: 'button', class: 'btn', onclick: () => bringTo($('#view-world .ws-editor')) }, '公式の世界を読む')],
  ].map(([art, title, text, btn]) => h('div', { class: 'start-card' }, thumbImg(art), h('h3', {}, title), h('p', {}, text), btn))));

const listSheet = (first) => h('section', { class: 'sheet ws-list' },
  h('h2', {}, '世界'),
  first ? null : h('div', { class: 'make-buttons' },
    h('button', { type: 'button', class: 'btn', id: 'btn-gacha', 'aria-pressed': String(d.mode === 'gacha'), onclick: () => desk.goMode('gacha') }, '世界ガチャで作る'),
    h('button', { type: 'button', class: 'btn', id: 'btn-idea', 'aria-pressed': String(d.mode === 'idea'), onclick: () => desk.goMode('idea') }, '思いつきから作る')),
  desk.rowsView());

function mainSheet() {
  if (d.mode === 'gacha') return gachaSheet();
  if (d.mode === 'idea') return ideaSheet();
  return d.item ? worldSheet() : h('section', { class: 'sheet ws-editor' }, h('p', { class: 'hint' }, '世界を選ぶと、ここで読めます。'));
}

function gachaSheet() {
  const ai = desk.aiOf('gacha');
  const sheet = gachaPanel(st.template, st.gacha, { render, busy: ai.busy, note: st.gm.available ? '気に入ったら、下の「この設定で世界を書いてもらう」を押してください。名前・地域・勢力・歴史・世界の真相まで、AIがまとめて書きます。' : st.gm.reason });
  if (st.gacha.draw) {
    sheet.append(nextBar('w-bar', {
      note: aiNote(ai, 'bar'), field: ai.busy ? null : wishField(st.gacha),
      buttons: ai.busy ? [] : [h('button', { type: 'button', class: 'btn primary', id: 'gacha-write', onclick: writeGacha }, 'この設定で世界を書いてもらう')],
    }));
  }
  return sheet;
}

const ideaSheet = () => h('section', { class: 'sheet ws-editor' },
  h('div', { class: 'sec' },
    h('h2', {}, '思いつきから作る'),
    aiBox(desk.aiOf('idea'), {
      id: 'w-idea', title: 'どんな世界にしたいか', button: 'この思いつきで書いてもらう', gm: st.gm, primary: true,
      placeholder: '例：魔法が電気の代わりになっている、大正時代ふうの帝都。異世界から勇者や魔王が転生してくる',
      hint: '名前・地域・勢力・歴史・世界の真相まで、AIがまとめて書きます。',
      check: (text) => (text ? '' : '思いつきがまだ書かれていません。一言でよいので書いてから、もう一度押してください。何も浮かばなければ、世界ガチャが向いています。'),
      run: async (text, signal, gm) => {
        const raw = await gm.json(buildWorldPrompt(st.data, buildRules(st.data), st.bgs, { pitch: text }), { tier: 'complex', signal });
        signal.throwIfAborted();
        return desk.deliver(desk.newDraft(adopt(raw)), 'idea');
      },
    })),
  h('div', { class: 'sec' },
    h('h3', {}, 'AIを使わずに書く'),
    h('p', { class: 'hint' }, '名前・紹介・ジャンルだけ書けば保存できます。ほかの欄は、あとから足せます。'),
    h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn', id: 'btn-blank', onclick: writeBlank }, '白紙から自分で書く'))));

/** 白紙の世界を開く。まだ何も書いていない白紙があれば、それを使う。 */
function writeBlank() {
  const data = blankWorld();
  const same = desk.shelf.list().find((x) => JSON.stringify(x.data) === JSON.stringify(data));
  desk.show(same ?? desk.newDraft(data), { at: 'basic/title' });
}

// ---------- 1つの世界 ----------

const F = makeFields('w', () => desk.typed());

/** 保存した世界で、次にできること。青くして先頭に置くのは、遊ぶのに足りないもの（キャラクター → シナリオ）を作るボタン。そろっていれば「遊ぶ」。 */
function nextSteps(item) {
  const heroes = st.people.filter((c) => c.worldId === item.key).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const ready = heroes.length > 0 && st.stories.some((s) => s.worldId === item.key);
  const btn = (label, onclick) => ({ label, onclick });
  const [play, hero, story] = [btn('この世界で遊ぶ', () => playWith({ characterId: heroes[0].id })),
    btn('この世界でキャラクターを作る', async () => { chooseWorld(item.key); await go('create'); createFor(item.data); }),
    btn('この世界のシナリオを作る', () => newScenarioFor({ worldId: item.key }))];
  const main = !isFirstLook() && !desk.busy(item.key);
  return (ready ? [play, hero, story] : heroes.length ? [story, hero] : [hero, story])
    .map(({ label, onclick }, i) => h('button', { type: 'button', class: `btn${main && !i ? ' primary' : ''}`, onclick }, label));
}

const BLOCKS = [
  ['basic', 'あらまし'], ['origins', '転生者'], ['regions', '地域'], ['factions', '勢力'], ['peoples', '種族・民'], ['glossary', '用語集'], ['lore', '信仰と歴史'],
  ['rules', 'この世界だけの技能と品物'], ['incidents', '異変'], ['art', '場面の絵'],
];

function worldSheet() {
  const { item } = d;
  const w = item.data;
  const locked = desk.locked();
  const busy = desk.busy(item.key);
  const parts = { basic, origins, regions: () => places('regions', '地域'), factions: () => places('factions', '勢力'), peoples: () => places('peoples', '種族・民'), glossary, lore, rules, incidents, art };
  const shown = BLOCKS.map(([key, title]) => [key, title, parts[key](w, title, locked)]).filter(([, , el]) => el);
  const all = BLOCKS.every(([key]) => d.edit.has(key));
  const count = (key) => ({ regions: 1, factions: 1, peoples: 1, glossary: 1, incidents: 1 }[key] && w[key]?.length ? ` ${w[key].length}` : '');
  const small = (label, onclick, extra = {}) => h('button', { type: 'button', class: 'btn small', onclick, ...extra }, label);
  const editAll = () => { d.edit = new Set(all ? [] : [...BLOCKS.map(([k]) => k), 'gm']); if (all) render(); else desk.reach('basic/title'); };

  return h('section', { class: 'sheet ws-editor' },
    h('div', { class: 'sec' },
      coverHead({ art: coverOf(w), title: w.title || NAME, sub: w.genre, tags: desk.tags() }),
      w.summary ? h('p', { class: 'cover-lead' }, w.summary) : null,
      w.gacha ? h('div', { class: 'filters' }, h('span', { class: 'hint' }, `世界ガチャの言葉「${w.gacha.seed}」から`), [w.gacha.type, ...(w.gacha.items ?? []).filter((x) => !x.secret || d.maker).map((x) => x.name)].map((x) => h('span', { class: 'pill' }, x))) : null,
      desk.behindBox(),
      desk.nextRow(),
      h('div', { class: 'row-actions' },
        locked ? null : small(all ? '読む形に戻す' : 'まとめて編集する', editAll, { id: 'w-edit-all', disabled: busy }),
        desk.copyButton(),
        item.base ? small('削除する', confirmRemove, { id: 'w-remove', disabled: busy }) : null),
      item.source === 'shared' ? h('div', { class: 'role-bar' }, h('p', {}, h('b', {}, '卓で一緒に遊ぶ人が作った世界です'), '直せるのは、作った人だけです。「写しを作って直す」を押すと、自分の世界として書き換えられます。世界の真相とGMへの指示は作った人だけが持っているので、写しには入りません。'))
        : roleBox({ id: 'w-role', maker: d.maker, seen: desk.peeked(), hides: '世界の真相と、GMへの指示', onSwitch: desk.setMaker, inside: d.maker ? secrets(w) : null }),
      locked ? null : desk.reviseBox(st.gm, '例：勢力をひとつ増やして、転生者を狩る秘密結社にする'),
      desk.changesView()),
    h('div', { class: 'sec' },
      h('nav', { class: 'toc', 'aria-label': 'この世界の項目' }, shown.map(([key, title]) => h('button', { type: 'button', class: 'filter', onclick: () => bringTo($(`#wb-${key}`)) }, title, h('span', { class: 'num' }, count(key))))),
      shown.map(([, , el]) => el),
      locked ? null : desk.checkBlock()),
    desk.bar());
}

/** 表紙の絵。公式の世界は、一覧に出しているものに合わせる。 */
const coverOf = (w) => (d.item.source === 'builtin' && d.rows.find((x) => x.id === w.id)?.cover) || w.backgrounds?.[0];

/** まだ何も作っていない人が、公式の世界を眺めているところか（青いボタンは、上の札の「ガチャを引く」に譲る）。 */
const isFirstLook = () => !desk.entries().some((x) => x.source !== 'builtin');

async function confirmRemove() {
  const { item } = d;
  const { people, stories } = await surveyWorlds(st.store);
  const [scenarios, mine] = [stories.filter((s) => s.worldId === item.base), people.filter((c) => c.worldId === item.base)];
  const left = [scenarios.length ? `シナリオ${scenarios.length}本（${scenarios.map((s) => `「${s.title}」`).join('')}）` : '', mine.length ? `キャラクター${mine.length}人（${mine.map((c) => c.name || '名前なし').join('、')}）` : ''].filter(Boolean);
  const pick = await askChoice({
    title: `「${desk.nameOf(item.data)}」を削除しますか`,
    body: [left.length ? `この世界には${left.join('と、')}があります。世界を消すと、新しい冒険に出られなくなります。` : '削除した世界は、元に戻せません。'],
    options: [{ id: 'remove', label: '削除する', danger: true }],
  });
  if (pick) desk.remove();
}

// ---------- 項目 ----------

const small = (...x) => h('p', { class: 'hint' }, ...x);
const NONE = () => small('まだ何も書かれていません。');

const basic = (w, title) => desk.part('basic', title,
  () => {
    const read = [readText('話の重さ', WEIGHT[w.weight]), readText('雰囲気', w.tone), readText('技術', w.technology), readText('魔法・超常', w.magic), readText('お金', w.currency)];
    return read.some(Boolean) ? h('div', { class: 'reads' }, read) : NONE();
  },
  () => [
    F.text(w, 'title', '世界の名前', 'basic'),
    F.area(w, 'summary', '紹介', 'basic', { hint: '世界を選ぶときに、参加者が最初に読む文です。' }),
    F.text(w, 'genre', 'ジャンル', 'basic', { placeholder: '例：剣と魔法の中世風／現代日本' }),
    F.area(w, 'tone', '雰囲気と描写の方針', 'basic'),
    h('div', { class: 'two-col' }, F.area(w, 'technology', '技術の水準', 'basic'), F.area(w, 'magic', '魔法・超常', 'basic')),
    moneyFields(w, [['短剣', st.data.equipment.equipment.find((e) => e.id === 'dagger').price], ['最初の所持金', st.data.core.creation.startingMoney]], () => desk.typed()),
  ]);

const origins = (w, title) => {
  const re = w.reincarnation;
  const all = st.data.origins.origins;
  const pick = (id, on) => {
    const set = new Set(re.allowedOrigins ?? []);
    if (on) set.add(id); else set.delete(id);
    re.allowedOrigins = all.map((x) => x.id).filter((x) => set.has(x));
    desk.typed();
  };
  return desk.part('origins', title,
    () => h('div', { class: 'reads' },
      re.arrivals === false ? h('p', {}, 'この世界には、別の世界から人は来ません。') : readText('どこから来るか', re.fromWorlds),
      readText('どう見られているか', re.commonKnowledge),
      readPills('キャラクター作成で選べる転生のしかた', all.filter((o) => re.allowedOrigins?.includes(o.id)).map((o) => o.name))),
    () => [
      F.check('w-arrivals', 'この世界には、別の世界から人が来る（転生・転移・召喚など）', re.arrivals !== false, (on) => {
        re.arrivals = on;
        if (!on) re.allowedOrigins = (re.allowedOrigins ?? []).filter((x) => !st.ctx.arrivalIds.has(x));
        if (!re.allowedOrigins?.length) re.allowedOrigins = ['native'];
        desk.changed();
      }),
      h('div', { class: 'field' }, h('b', { class: 'act-label' }, 'キャラクター作成で選べる転生のしかた'), h('div', { class: 'filters' }, all.map((o) => F.check(`wo-${o.id}`, o.name, (re.allowedOrigins ?? []).includes(o.id), (on) => pick(o.id, on))))),
      F.area(re, 'fromWorlds', '転生者はどこから来るか', 'origins', { placeholder: '例：地球の現代日本から／剣と魔法の異世界から' }),
      F.area(re, 'commonKnowledge', 'この世界で、転生者はどう見られているか', 'origins'),
    ]);
};

const PLACE = [{ key: 'name', label: '名前' }, { key: 'description', label: '説明', wide: true }];
const STANCE = { key: 'stance', label: '転生者への態度', wide: true };

/** 地域・勢力・種族の札。 */
function places(key, noun) {
  const list = d.item.data[key] ??= [];
  const hit = desk.changedAt();
  if (!list.length && desk.locked()) return null;
  return desk.part(key, noun,
    () => (list.length ? readCards(list.map((x, i) => ({ id: `wc-${key}-${i}`, name: x.name, changed: hit.has(`${key}/${i}`), lines: [x.description, x.stance ? [h('span', { class: 'meta' }, '転生者への態度：'), x.stance] : null] }))) : NONE()),
    () => F.rows(list, key === 'factions' ? [...PLACE, STANCE] : PLACE, key, { addLabel: `${noun.split('・')[0]}を足す`, onStructure: desk.changed }));
}

const TERM = [{ key: 'term', label: '用語' }, { key: 'meaning', label: '意味', wide: true }];
const glossary = (w, title, locked) => {
  const hit = desk.changedAt();
  return locked && !w.glossary?.length ? null : desk.part('glossary', title,
    () => (w.glossary.length ? readCards(w.glossary.map((g, i) => ({ id: `wc-glossary-${i}`, name: g.term, changed: hit.has(`glossary/${i}`), lines: [g.meaning] }))) : NONE()),
    () => F.rows(w.glossary, TERM, 'glossary', { addLabel: '用語を足す', onStructure: desk.changed }));
};

const lore = (w, title) => desk.part('lore', title,
  () => (w.religion || w.history ? h('div', { class: 'reads' }, readText('信仰', w.religion), readText('歴史', w.history)) : NONE()),
  () => [F.area(w, 'religion', '信仰', 'lore'), F.area(w, 'history', '歴史', 'lore')]);

// ---------- この世界だけの技能と品物 ----------

function rules(w, title, locked) {
  const ext = w.ruleExtensions ?? {};
  const off = w.ruleRestrictions ?? {};
  const mine = [...(ext.skills ?? []), ...(ext.traits ?? []), ...(ext.reincarnation ?? []), ...(ext.equipment ?? [])];
  const banned = ['skills', 'traits', 'reincarnation', 'equipment'].flatMap((k) => (off[k] ?? []).map((id) => ({ kind: k, id, name: (k === 'equipment' ? st.data.equipment.equipment : k === 'skills' ? st.data.skills.skills : st.data[k][k]).find((x) => x.id === id)?.name ?? '知らないもの' })));
  if (locked && !mine.length && !banned.length) return null;
  const card = (x, kind) => ({ name: x.name, lines: [x.description ?? x.notes, h('span', { class: 'meta' }, kind === 'skill' ? skillLine(x) : kind === 'item' ? gearLine(w, x) : kind)] });
  return desk.part('rules', title,
    () => [
      mine.length ? readCards([...(ext.skills ?? []).map((x) => card(x, 'skill')), ...(ext.traits ?? []).map((x) => card(x, '特徴')), ...(ext.reincarnation ?? []).map((x) => card(x, '転生技能')), ...(ext.equipment ?? []).map((x) => card(x, 'item'))]) : null,
      readPills('この世界では使えないもの', banned.map((x) => x.name)),
      mine.length || banned.length ? null : small('まだありません。AIに「潮の流れを読む技能を足して」のように頼むと、この世界だけの技能や品物を作れます。')],
    () => ruleFields(w, ext, off, banned));
}

function ruleFields(w, ext, off, banned) {
  const drop = (list, x) => { list.splice(list.indexOf(x), 1); desk.changed(); };
  const known = buildRules(st.data, worldExtension(w));
  const row = (list, x, fields) => h('div', { class: 'row-edit' }, fields, h('button', { type: 'button', class: 'btn small', onclick: () => drop(list, x) }, `「${x.name || '名前なし'}」を消す`));
  const more = h('select', { id: 'wf-rules-more' }, h('option', { value: '' }, '選ぶと足せます'),
    st.data.equipment.equipment.filter((e) => e.price > 0 && !(off.equipment ?? []).includes(e.id)).map((e) => h('option', { value: e.id }, e.name)));
  more.addEventListener('change', () => { (w.ruleRestrictions ??= {}).equipment = [...(off.equipment ?? []), more.value]; desk.changed(); });
  return [
    h('div', { class: 'list-edit' },
      (ext.skills ?? []).map((x, i) => row(ext.skills, x, skillRow(F, x, `rules/skills/${i}`))),
      (ext.equipment ?? []).map((x, i) => row(ext.equipment, x, gearRow(F, x, `rules/equipment/${i}`, { world: w, rules: known })))),
    small('新しく増やすときは、AIに「○○という技能を足して」と頼んでください。'),
    banned.length ? h('div', { class: 'field', id: 'wf-rules-off', tabindex: -1 }, h('b', { class: 'act-label' }, 'この世界では使えないもの'),
      h('div', { class: 'filters' }, banned.map((x) => h('button', { type: 'button', class: 'filter', onclick: () => drop(off[x.kind], x.id) }, `${x.name}を使えるように戻す`)))) : null,
    h('div', { class: 'field' }, h('label', { for: 'wf-rules-more' }, 'この世界では手に入らない品物を足す'), more),
    jsonEditor({ ruleExtensions: ext, ruleRestrictions: off }, {
      label: '細かい数字を直接書き換える（上級者向け）',
      onApply: (obj) => { w.ruleExtensions = obj.ruleExtensions ?? {}; w.ruleRestrictions = obj.ruleRestrictions ?? {}; desk.changed(); },
    }),
  ];
}

// ---------- 異変 ----------

/** 異変の欄。ふだんは1行だけで、異変のある世界では札を並べる。 */
function incidents(w, title, locked) {
  const list = incidentsOf(w);
  if (!list.length) {
    return locked ? null : desk.part('incidents', title,
      () => small('ありません。見慣れた日常に、ふしぎな出来事が入り込む世界（現代ものなど）で使います。'),
      () => addIncident(w, list), { editLabel: '異変を足す', onEdit: () => { d.edit.add('incidents'); newIncident(w, list); } });
  }
  const hit = desk.changedAt();
  return desk.part('incidents', title,
    () => [small('この世界の日常に入り込む出来事です。どれが起きているかは、シナリオごとに1つか2つ選びます。'), h('div', { class: 'incidents' }, list.map((x, i) => incidentCard(`wc-incidents-${i}`, x, hit.has(`incidents/${i}`), incidentText(x))))],
    () => [h('div', { class: 'incidents' }, list.map((x, i) => incidentCard(`wc-incidents-${i}`, x, false, incidentFields(w, x, i, list), true))), addIncident(w, list)]);
}

const addIncident = (w, list) => h('button', { type: 'button', class: 'btn small', id: 'w-incident-add', onclick: () => newIncident(w, list) }, '異変を足す');
function newIncident(w, list) {
  let n = list.length + 1;
  while (list.some((x) => x.id === `incident_${n}`)) n++;
  const x = { id: `incident_${n}`, name: '', summary: '', magic: '', fromWorlds: '', commonKnowledge: '', origins: [], factions: [], glossary: [], gmGuide: '', secrets: '' };
  w.incidents = [...list, x];
  st.openIncidents.add(x.id);
  desk.changed();
}

function incidentCard(id, x, changed, body, editing = false) {
  const more = h('details', { class: 'incident-more', open: editing || st.openIncidents.has(x.id) }, h('summary', {}, editing ? '記入欄' : 'くわしく'), h('div', { class: 'incident-body' }, body));
  more.addEventListener('toggle', () => { if (more.open) st.openIncidents.add(x.id); else st.openIncidents.delete(x.id); });
  return h('div', { class: `incident-card${changed ? ' changed' : ''}`, id }, thumbImg(x.backgrounds?.[0]), h('div', { class: 'incident-text' }, h('b', {}, x.name || '（名前のない異変）'), h('p', {}, x.summary)), more);
}

const incidentText = (x) => [
  readText('力の現れ方', x.magic), readText('別の世界から来る者', x.fromWorlds), readText('世間の受け止め方', x.commonKnowledge),
  readPills('主役になりやすい転生のしかた', (x.origins ?? []).map(originName)),
  x.factions?.length ? [h('h4', {}, 'この異変で動く勢力'), readCards(x.factions.map((f) => ({ name: f.name, lines: [f.description, f.stance ? [h('span', { class: 'meta' }, '異変に関わった者への態度：'), f.stance] : null] })))] : null,
  x.glossary?.length ? [h('h4', {}, '用語'), readCards(x.glossary.map((g) => ({ name: g.term, lines: [g.meaning] })))] : null,
];

function incidentFields(w, x, i, list) {
  const at = `incidents/${i}`;
  // この世界で選べるもののほか、選べなくなったのに選んだままのものも、外せるように出す
  const names = st.data.origins.origins.filter((o) => w.reincarnation?.allowedOrigins?.includes(o.id) || x.origins?.includes(o.id));
  return [
    F.text(x, 'name', '異変の名前', at), F.area(x, 'summary', '何が起きたか', at), F.area(x, 'magic', '力の現れ方', at), F.area(x, 'fromWorlds', '別の世界から来る者', at), F.area(x, 'commonKnowledge', '世間の受け止め方', at),
    h('div', { class: 'field', id: `wf-${at.replace('/', '-')}-origins`, tabindex: -1 }, h('b', { class: 'act-label' }, '主役になりやすい転生のしかた（ほかでも遊べます）'),
      h('div', { class: 'filters' }, names.map((o) => F.check(`wi-${x.id}-${o.id}`, o.name, (x.origins ?? []).includes(o.id), (on) => { x.origins = on ? [...(x.origins ?? []), o.id] : x.origins.filter((y) => y !== o.id); desk.typed(); })))),
    h('h4', {}, 'この異変で動く勢力'), F.rows(x.factions ??= [], [...PLACE, { ...STANCE, label: '異変に関わった者への態度' }], `${at}/factions`, { addLabel: '勢力を足す', onStructure: desk.changed }),
    h('h4', {}, '用語'), F.rows(x.glossary ??= [], TERM, `${at}/glossary`, { addLabel: '用語を足す', onStructure: desk.changed }),
    h('button', { type: 'button', class: 'btn small', onclick: () => {
      w.incidents = list.filter((y) => y !== x);
      if (w.defaultIncident === x.id) delete w.defaultIncident;
      if (!w.incidents.length) delete w.incidents;
      desk.changed();
    } }, 'この異変を消す'),
  ];
}

// ---------- 場面の絵 ----------

/** 使う絵だけを並べ、［絵を選ぶ］で全部を開く。先頭が世界の表紙になる。 */
function art(w, title, locked) {
  const used = (w.backgrounds ?? []).filter((id) => st.ctx.bgIds.has(id));
  if (locked && !used.length) return null;
  const set = (list) => { w.backgrounds = list; desk.changed(); };
  const lost = (w.backgrounds ?? []).length - used.length;
  return desk.part('art', title,
    () => (used.length ? h('ul', { class: 'art-used' }, used.map((id) => h('li', {}, thumbImg(id), h('span', {}, artName(id), id === coverOf(w) ? h('span', { class: 'pill' }, '表紙') : null)))) : small('まだ選んでいません。選ばなくても遊べます。')),
    () => [small('この世界に合う絵を選びます。「表紙にする」を押した絵が、世界の顔になります。'),
      lost ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', id: 'wf-art', onclick: () => set(used) }, `使えない絵${lost}枚を取り除く`)) : null,
      h('div', { class: 'art-picks' }, st.bgs.backgrounds.map((b) => {
      const on = used.includes(b.id);
      const cb = h('input', { type: 'checkbox', id: `w-art-${b.id}`, checked: on });
      cb.addEventListener('change', () => set(cb.checked ? [...used, b.id] : used.filter((x) => x !== b.id)));
      return h('div', { class: `art-pick${on ? ' on' : ''}` }, h('label', { for: `w-art-${b.id}` }, thumbImg(b.id), h('span', {}, cb, b.label)),
        !on ? null : used[0] === b.id ? h('span', { class: 'pill' }, '表紙') : h('button', { type: 'button', class: 'btn small', id: `w-cover-${b.id}`, 'aria-label': `${b.label}を表紙にする`, onclick: () => set([b.id, ...used.filter((x) => x !== b.id)]) }, '表紙にする'));
    }))],
    { editLabel: '絵を選ぶ' });
}

// ---------- GMだけが知ること ----------

const GUIDES = [['secrets', '真相'], ['gmGuide', 'GMへの指示']];
const secrets = (w) => {
  const list = incidentsOf(w);
  const pulled = w.gacha?.items?.length ? small(`世界ガチャで引いた設定：${w.gacha.items.map((i) => `${i.label}「${i.name}」`).join('、')}`) : null;
  return desk.part('gm', 'GMだけが知ること',
    () => [pulled, readText('世界の真相', w.secrets), readText('GMへの指示', w.gmGuide), list.flatMap((x) => GUIDES.map(([k, label]) => readText(`異変「${x.name}」の${label}`, x[k]))),
      w.secrets || w.gmGuide || list.some((x) => x.secrets || x.gmGuide) ? null : NONE()],
    () => [pulled, F.area(w, 'secrets', '世界の真相', 'gm'), F.area(w, 'gmGuide', 'GMへの指示', 'gm'), list.map((x, i) => GUIDES.map(([k, label]) => F.area(x, k, `異変「${x.name}」の${label}`, `gm/${i}`)))]);
};
