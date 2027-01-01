// シナリオの画面：世界の上で遊ぶ1回分の冒険を作る・直す。はじめは参加者の見え方で開き、制作者に切り替えると、背景や人の秘密が見える。
import { h, $, bringTo, twoStepButton } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { checkRuleData, checkScenario } from '../../engine/validate.mjs';
import { rulesFor } from '../../engine/resolve.mjs';
import { pastOf } from '../../engine/chronicle.mjs';
import { CREED, LINES, VOICE, castLacks, tidyCast } from '../../engine/cast.mjs';
import { faceImg } from '../art.mjs';
import { MAX_INCIDENTS, incidentsOf, incidentIdsOf, withIncidents } from '../../engine/incident.mjs';
import { getWorld, listScenarios, getScenario, stripMeta, backgrounds as loadBackgrounds } from '../catalog.mjs';
import { aiBox, coverHead, incidentPicker, jsonEditor, makeFields, readCards, readPills, readText, repaint, roleBox } from './shared.mjs';
import { makeDesk } from './desk.mjs';
import { namedInStory } from './names.mjs';
import { surveyWorlds, worldGroups } from './worlds.mjs';
import { gearLine, gearRow, withNow } from './extras.mjs';
import { scenarioChanges } from './changes.mjs';
import { ATTR, buildScenarioPrompt } from './prompts.mjs';
import { readWorld } from './world.mjs';
import { createFor } from '../charcreator/main.mjs';
import { describeOrigin } from '../charcreator/suggest.mjs';
import { playWith } from '../session/main.mjs';
import { go } from '../nav.mjs';
import { chosenWorld, chooseWorld } from '../place.mjs';

const EXAMPLE = new URL('../../docs/examples/scenario-minimal.json', import.meta.url);
const ATTITUDES = [['hostile', '敵対'], ['unfriendly', '冷たい'], ['neutral', '中立'], ['favorable', '好意的'], ['friendly', '友好的']];
const attitude = (id) => ATTITUDES.find(([k]) => k === (id ?? 'neutral'))?.[1] ?? '（決まっていません）';
const PVP = [['off', 'なし'], ['zones', '決まった場所でだけ'], ['always', 'どこでも']];
const NAME = '（題名のないシナリオ）';

const st = {
  ready: false, data: null, ctx: null, bgs: null, store: null, gm: null, example: null,
  worlds: [], worldId: null, world: null, people: [], // people：自分のキャラクター
  opts: { players: '1-4', size: 'normal', pvp: 'off' },
  // 作る欄。「新しいシナリオ」は世界ごと、「続きの話」は人と前の冒険ごとに1つあり、別々にAIへ頼める（混ざらない）
  forms: new Map(), // key → { key, worldId, incidents, picks（話に出したいもの）, from: 続きの話のもと { character, record, people, threads, off }（off は、この話では使わない約束）か null }
  asked: 0,
};
const root = () => $('#view-scenario');

const desk = makeDesk({
  kind: 'scenario', ns: 's', noun: 'シナリオ', fallback: NAME, render: () => render(),
  making: () => [...st.forms.values()].filter((f) => f.worldId === st.worldId).map((f) => [f.key, formTitle(f)]),
  emptyMode: () => newForm().key,
  list: () => (st.worldId ? listScenarios(st.worldId) : []),
  one: getScenario,
  lib: () => st.store.scenarios,
  visible: (x) => x.data.worldId === st.worldId,
  cover: (s) => s.locations?.find((l) => l.id === s.start?.locationId)?.background,
  meta: (s) => [people(s.players), s.sequel ? `${s.sequel.pcName || '名前なし'}の続きの話` : ''].filter(Boolean).join('・'),
  tags: () => (desk.peeked() && !d.maker ? h('span', { class: 'pill' }, '中身を見たことがあります') : null),
  wanted: () => null,
  check: (item) => checkScenario(st.ctx, { ...item.data, id: item.data.id || 'draft' }, st.world), // idは保存するときに決める
  adopt: (raw, item) => { const said = structuredClone(raw); return keep(unsaid(said, adopt(raw, item.data.worldId), item.data), item.data); },
  revise: (item, text, errors) => prompt({ pitch: text, current: item.data, errors }, incidentIdsOf(st.world, item.data), item.data),
  changes: (a, b) => scenarioChanges(a, b, { skill: skillName, attitude, face: (id) => (st.bgs.faces ?? []).find((f) => f.id === id)?.label ?? '知らない絵', fight: (mode) => PVP.find(([k]) => k === mode)?.[1] ?? '' }),
  blockOf: (at) => at.split('/').slice(0, ['locations', 'npcs', 'events'].includes(at.split('/')[0]) ? 2 : 1).join('/'),
  readable: (at) => at.startsWith('basic'),
  // 欄まで指している所は、自分で直せる（争える場所と始まりの場所は、制作者の見え方のときだけ欄が出る）。それ以外はAIに頼む
  handy: (at, maker) => (at.startsWith('basic/') ? maker || !['basic/zones', 'basic/locationId'].includes(at) : maker && at.split('/').length > 2),
  lacking: () => '題名を書くと保存できます。',
  next: (item) => nextSteps(item),
  named: namedInStory, openNames: false, others: null,
});
const { d } = desk;

const people = (p) => (p ? (p.min === p.max ? `${p.min ?? '?'}人` : `${p.min ?? '?'}〜${p.max ?? '?'}人`) : '');
let rules = null; // いま開いているシナリオのルール（描くたびに作り直す）
const skillName = (id) => (rules ?? rulesFor(st.data, st.world, null)).skills.get(id)?.name ?? ATTR[id] ?? '（この世界にない技能）';

/** 書きかけのシナリオと作る欄を引き継ぐ（ページの新しい版が届いたとき）。 */
export const scenarioState = () => ({ ...desk.dump(), worldId: st.worldId, opts: st.opts, forms: [...st.forms.values()].map((f) => ({ ...f, picks: [...f.picks], from: f.from && { ...f.from, off: [...f.from.off] } })) });
let keptWorld = null;
export function restoreScenario(saved) {
  if (!saved) return;
  let next = saved;
  if (!saved.forms && (saved.mode === 'new' || saved.from || saved.asks?.some(([k]) => k === 'new'))) { // 作る欄が1つだけだった、前の版から。ほかのものを開いていても、書きかけの文は移す
    const key = saved.from ? sequelKey(saved.from) : `new:${saved.worldId}`;
    next = { ...saved, mode: saved.mode === 'new' ? key : saved.mode, forms: [{ key, worldId: saved.worldId, from: saved.from, incidents: saved.opts?.incidents ?? [], picks: [] }], asks: (saved.asks ?? []).map(([k, text]) => [k === 'new' ? key : k, text]) };
  }
  for (const f of next.forms ?? []) st.forms.set(f.key, { ...f, picks: new Set(f.picks), from: f.from && { ...f.from, off: new Set(f.from.off) } });
  if (saved.opts) for (const k of Object.keys(st.opts)) st.opts[k] = saved.opts[k] ?? st.opts[k];
  desk.restore(next);
  keptWorld = saved.worldId ?? null;
}

export async function showScenario() {
  if (!st.ready) {
    root().replaceChildren(h('p', { class: 'hint' }, '読み込み中…'));
    let loaded;
    try { loaded = await Promise.all([loadRules(), loadBackgrounds(), createStore(), createGm(), fetch(EXAMPLE).then((r) => r.json())]); } catch (e) {
      root().replaceChildren(h('p', { class: 'status error' }, `読み込めませんでした。ページを読み込み直してください。（${e.message ?? e}）`));
      return;
    }
    const [{ data }, bgs, store, gm, example] = loaded;
    Object.assign(st, { data, bgs, store, gm, example, ctx: checkRuleData(data, bgs).ctx, ready: true });
  }
  st.worlds = (await surveyWorlds(st.store, [keptWorld, st.worldId])).worlds;
  const has = (id) => st.worlds.some((w) => w.id === id);
  // 書きかけのものを開いているなら、ほかの画面で世界を選び直していても、そのまま見せる
  const form = st.forms.get(d.mode);
  const writing = (d.mode === 'item' && (d.item.dirty || desk.busy(d.item.key))) || (form && (form.from || desk.aiOf(form.key).text || desk.busy(form.key)));
  const wanted = writing && has(st.worldId) ? st.worldId : [keptWorld, chosenWorld(), st.worldId, st.worlds[0]?.id].find(has) ?? null;
  keptWorld = null;
  await setWorld(wanted, { again: wanted === st.worldId });
  render();
}

/**
 * ほかの画面から「この世界のシナリオを作る」「この続きの話を作る」で来たとき。
 *   character: 続きの話の主人公（登録票のキャラクター）　after: 前の冒険の記録（engine/chronicle.mjs の記録1つ）
 */
export async function newScenarioFor({ worldId, character = null, after = null }) {
  chooseWorld(worldId);
  await go('scenario');
  if (!st.ready) return;
  await loadWorld(worldId);
  desk.goMode((character || after ? sequelForm(character, after) : newForm()).key);
  bringTo($('#view-scenario .ws-editor'));
}

/** 冒険の一覧から、保存していない変更や直したほうがよい所のあるシナリオ（key は、下書きならその目印）を開きに来たとき。 */
export async function openScenario(worldId, key) {
  chooseWorld(worldId);
  await go('scenario');
  if (!st.ready || !await loadWorld(worldId) || !await desk.open(key)) return;
  render();
  bringTo($(d.item.dirty ? '#view-scenario .ws-editor' : '#s-check'));
}
/** いまの世界の「新しいシナリオ」の欄。 */
function newForm() {
  const key = `new:${st.worldId}`;
  if (!st.forms.has(key)) st.forms.set(key, { key, worldId: st.worldId, from: null, picks: new Set(), incidents: startIncidents(st.world) });
  return st.forms.get(key);
}
/** 続きの話の欄。同じ人の同じ冒険の続きなら、書きかけの欄をそのまま使う。 */
function sequelForm(character, after) {
  const from = followUp(character, after);
  const key = sequelKey(from);
  const kept = st.forms.get(key);
  if (kept) { Object.assign(kept.from, { ...from, off: kept.from.off }); return kept; }
  // 前の冒険で起きていた異変が、この話でも起きていることにする（そうでないと、前のことを覚えていない別の世界の話になる）
  const ids = (after?.incidents ?? []).filter((id) => incidentsOf(st.world).some((x) => x.id === id));
  st.forms.set(key, { key, worldId: st.worldId, from, picks: new Set(), incidents: ids.length ? ids : startIncidents(st.world) });
  return st.forms.get(key);
}
const sequelKey = ({ character, record }) => `sequel:${character?.id ?? ''}:${record?.sid ?? ''}`;
const formTitle = ({ from }) => (from ? (from.character ? `${from.character.name || '名前なし'}の続きの話` : '続きの話') : '新しいシナリオ');

/** 続きの話のもと。約束と人は、同じ世界の前の冒険すべてから集める。 */
function followUp(character, after) {
  const past = character ? pastOf(character, { worldId: st.worldId, incidents: after?.incidents }) : null;
  const record = after ?? past?.recent[0] ?? null;
  const threads = [...new Set([...(record?.threads ?? []), ...(past?.threads.map((t) => t.text) ?? [])])].slice(0, 6);
  const known = [...(record?.people ?? []), ...(past?.people ?? [])];
  return { character, record, threads, off: new Set(), people: known.filter((p, i) => known.findIndex((q) => q.name === p.name) === i).slice(0, 8) };
}

/** 舞台の世界と、そのシナリオの一覧を読む。続けて別の世界を選んだら、先のものは捨てて false。 */
async function loadWorld(id) {
  const n = ++st.asked;
  const [w, mine] = await Promise.all([id ? getWorld(id) : null, st.store.characters.list().catch(() => [])]);
  if (n !== st.asked) return false;
  Object.assign(st, { worldId: id, world: w ? stripMeta(w) : null, people: mine });
  // 世界を書き換えて、選んであった異変がなくなっていたら、選び直す
  for (const f of st.forms.values()) if (f.worldId === id && !f.incidents.every((x) => incidentsOf(st.world).some((y) => y.id === x))) f.incidents = startIncidents(st.world);
  await desk.refresh();
  return n === st.asked;
}

/** 舞台の世界を変え、その世界のシナリオを開く。1本もなければ、作る欄を開く。again なら、いま開いているものをそのまま読み直す。 */
async function setWorld(id, { again = false } = {}) {
  if (!await loadWorld(id)) return;
  if (again && st.forms.has(d.mode)) return;
  if (again && d.item && await desk.open(d.item.key)) return;
  if (!await desk.resume()) await desk.openFirst();
}

/** 新しいシナリオで、はじめに選んでおく異変。世界ガチャで2つ同時に起きた世界なら、両方。 */
const startIncidents = (world) => (world?.gacha && incidentsOf(world).length <= MAX_INCIDENTS ? incidentsOf(world).map((x) => x.id) : incidentIdsOf(world, null));

// ---------- AIに頼む ----------

const prompt = (ask, incidents, draft = null) => {
  if (!st.world) throw new Error('舞台の世界が見つからないので、AIには頼めません。');
  const [min, max] = st.opts.players.split('-').map(Number);
  return buildScenarioPrompt(st.data, rulesFor(st.data, st.world, draft), withIncidents(st.world, incidents), st.bgs, st.example, { players: { min, max }, size: st.opts.size, pvp: st.opts.pvp, ...ask });
};

/** AIが返したシナリオを、抜けた欄を補って編集用の形にする。続きの話の印は、こちらで付ける。 */
function adopt({ sequel: _s, pitches: _p, pick: _k, ...raw } = {}, worldId) {
  if (!Array.isArray(raw.locations)) throw new Error('AIの返答をシナリオとして読めませんでした。もう一度試してください。');
  const rows = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object');
  // 文の欄に、数や一覧が入っていることがある。文に直せないものは、欄ごと落とす
  const words = (o, keys) => keys.filter((k) => o[k] !== undefined).forEach((k) => { const v = [o[k]].flat().filter((x) => ['string', 'number'].includes(typeof x)).join('\n'); if (v) o[k] = v; else delete o[k]; });
  words(raw, ['title', 'summary', 'background', 'theme', 'gmGuide']);
  // 列の欄に、1つの値だけが入っていることもある
  const list = (o, k, ok) => { if (o?.[k] !== undefined) o[k] = [o[k]].flat().filter(ok); };
  const turn = (o, k, fn) => { if (o?.[k] !== undefined) o[k] = [o[k]].flat().map(fn); };
  const [obj, str] = [(x) => x && typeof x === 'object' && !Array.isArray(x), (x) => typeof x === 'string' && x.trim()];
  for (const l of rows(raw.locations)) {
    words(l, ['name', 'public', 'secret']);
    // 番号や文だけの列と、中身のある列とを、取りちがえていることもある。読みかえられるものは直す
    turn(l, 'npcs', (x) => (obj(x) ? x.id ?? x.npc ?? x.name : x));
    list(l, 'npcs', str);
    turn(l, 'exits', (x) => (str(x) ? { to: x, label: `${rows(raw.locations).find((y) => y.id === x)?.name ?? x}へ` } : x));
    turn(l, 'clues', (x, i) => (str(x) ? { id: `${l.id}_c${i + 1}`, text: x } : x));
    for (const k of ['clues', 'exits', 'hazards']) list(l, k, obj);
    for (const h of l.hazards ?? []) list(h, 'onFail', obj);
  }
  for (const k of ['beats', 'finales']) {
    if (raw[k] === undefined) continue;
    turn(raw, k, (x) => (str(x) ? { name: '', text: x } : x)); // 名前を付けずに、文だけを並べてくることがある
    list(raw, k, obj);
    raw[k].forEach((x) => words(x, ['name', 'text']));
  }
  for (const e of rows(raw.events)) list(e, 'effects', obj);
  for (const n of rows(raw.npcs)) {
    words(n, ['name', 'public', 'secret', 'ties', 'motivation']);
    if (n.face !== undefined && (n.kind === 'monster' || !(st.bgs.faces ?? []).some((f) => f.id === n.face))) delete n.face; // 手持ちにない顔は、使えないので落とす
    const called = typeof n.stranger === 'string' ? n.stranger.trim().slice(0, 30) : '';
    if (called) n.stranger = called; else delete n.stranger;
    n.name ??= n.stranger;
    if (!n.name) delete n.name;
    for (const k of ['knows', 'inventory']) list(n, k, str);
    tidyCast(n);
    list(n.statblock, 'attacks', obj);
  }
  return {
    formatVersion: 1, version: '0.1.0', rulesVersion: st.data.core.rulesVersion, ...raw, worldId,
    ...Object.fromEntries(['locations', 'npcs', 'flags', 'events', 'endings'].map((k) => [k, rows(raw[k])])),
    start: raw.start && typeof raw.start === 'object' ? raw.start : {},
  };
}
/** 手直しの返事に、欄そのものがなければ、書き落としとみなして、元のものを残す（消すときは、空の列か空の文で返ってくる）。人物の内情も、同じ番号の人どうしで補う。next は、返事を読みとったもの。 */
function unsaid(raw, next, old) {
  const lost = (k) => raw?.[k] === undefined && (Array.isArray(old[k]) ? old[k].length : old[k]);
  const kept = Object.fromEntries(['flags', 'events', 'endings', 'background', 'theme', 'beats', 'finales', 'gmGuide', 'ruleExtensions'].filter(lost).map((k) => [k, old[k]]));
  const npcs = next.npcs.map((n) => {
    const [was, said] = [old.npcs?.find((x) => x.id === n.id), raw.npcs.find((x) => x?.id === n.id)];
    return was ? { ...n, ...Object.fromEntries(['ties', 'motivation', 'secret', 'stranger', 'knows', 'part', 'past', 'creed', 'voice'].filter((k) => said?.[k] === undefined && was[k] !== undefined).map((k) => [k, was[k]])) } : n;
  });
  return { ...next, ...kept, npcs };
}
/** 書き直した中身に、話の土台（id・起きている異変・だれの続きか）を元のまま付ける。世界からなくなった異変は外す（待つ間に別の世界へ移っていたら、確かめようがないので残す）。 */
function keep({ incidents: _i, ...next }, old) {
  const known = (old.incidents ?? []).filter((id) => st.world?.id !== next.worldId || incidentsOf(st.world).some((x) => x.id === id));
  return { ...next, id: old.id, ...(known.length ? { incidents: known } : {}), ...(old.sequel ? { sequel: old.sequel } : {}) };
}

async function writeNew(form, text, signal, gm) {
  const { opts: { pvp }, world } = st;
  const { from } = form;
  const incidents = [...form.incidents];
  const picks = pickedOf(form, world).map(({ kind, name, description }) => ({ kind, name, description }));
  const past = from ? { name: from.character?.name, record: from.record, people: from.people, threads: from.threads.filter((t) => !from.off.has(t)) } : null;
  const who = heroOf(form);
  const hero = who ? { name: who.name, text: [who.concept, describeOrigin(st.data, who.origin)].filter(Boolean).join('\n') } : null;
  const raw = await gm.json(prompt({ pitch: text, picks, past, hero }, incidents), { tier: 'complex', signal });
  signal.throwIfAborted();
  const sc = adopt(raw, world.id);
  // どの異変が起きているか、参加者どうしで争えるかは、選んだとおりにする
  if (incidents.length) sc.incidents = incidents; else delete sc.incidents;
  sc.pvp = { ...(sc.pvp ?? {}), mode: pvp };
  if (pvp !== 'zones') delete sc.pvp.zones;
  if (from) sc.sequel = { pcId: from.character?.id ?? null, pcName: from.character?.name ?? '', title: from.record?.title ?? '' };
  const item = desk.newDraft(sc);
  st.forms.delete(form.key); // 書き終えた欄は片づける
  desk.aiOf(form.key).text = '';
  return st.worldId === world.id ? desk.deliver(item, form.key) : desk.deliver(item, null, { where: `舞台の世界を「${world.title}」にすると、一覧に` });
}

// ---------- 画面 ----------

function render() {
  if (!st.ready) return;
  repaint(root(), h('div', { class: 'workshop' }, listSheet(), d.mode === 'item' ? scenarioSheet() : newSheet()));
}

function listSheet() {
  const opt = (w) => h('option', { value: w.id, selected: w.id === st.worldId }, w.title || '（名前のない世界）');
  const known = st.worlds.some((w) => w.id === st.worldId);
  const world = h('select', { id: 'sc-world' }, !known && st.worldId ? opt(st.world ?? { id: st.worldId, title: '（見つからない世界）' }) : null, worldGroups(st.worlds).map(([label, list]) => h('optgroup', { label }, list.map(opt))));
  world.addEventListener('change', async () => { chooseWorld(world.value); await setWorld(world.value); render(); });
  const list = desk.entries();
  const fresh = `new:${st.worldId}`;
  return h('section', { class: 'sheet ws-list' },
    h('h2', {}, 'シナリオ'),
    h('div', { class: 'field' }, h('label', { for: 'sc-world' }, '舞台の世界'), world),
    h('div', { class: 'make-buttons' }, h('button', { type: 'button', class: 'btn', id: 'btn-new-scenario', 'aria-pressed': String(d.mode === fresh), disabled: !st.world, onclick: () => desk.goMode(newForm().key) }, '新しいシナリオを作る')),
    list.length || [...st.forms.values()].some((f) => f.worldId === st.worldId && desk.busy(f.key)) ? desk.rowsView(list) : h('p', { class: 'hint' }, 'この世界のシナリオは、まだありません。'));
}

// ---------- 新しいシナリオ ----------

const PICKS = [['regions', '地域'], ['factions', '勢力']];
/** 話に出せる、世界の地域と勢力。目印は名前なので、世界を書き換えて並びが変わっても、選んだものは変わらない。 */
const pickable = (w) => PICKS.map(([key, kind]) => [kind, (w[key] ?? []).filter((x) => x.name).map((x, i) => ({ ...x, kind, id: `s-pick-${key}-${i}`, mark: `${key}/${x.name}` }))]).filter(([, list]) => list.length);
const pickedOf = (form, w) => pickable(w).flatMap(([, list]) => list.filter((x) => form.picks.has(x.mark)));

/** この世界の自分のキャラクター。新しく直したものから。 */
const heroesHere = () => st.people.filter((c) => c.worldId === st.worldId).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
/** だれの話として書くか。続きの話なら、その人。まだ選んでいなければ、この世界でいちばん新しいキャラクター。 */
const heroOf = (form) => (form.from ? form.from.character : form.hero === '' ? null : heroesHere().find((c) => c.id === form.hero) ?? heroesHere()[0]) ?? null;

/** だれの話にするか。選ぶと、その人の許せない相手や手放せない人が、話の中に出てくる。 */
function heroPick(form) {
  const list = heroesHere();
  if (form.from || !list.length) return null;
  const now = heroOf(form);
  const s = h('select', { id: 's-hero' }, list.map((c) => h('option', { value: c.id, selected: c.id === now?.id }, c.name || '名前なし')), h('option', { value: '', selected: !now }, '決めない（だれでも遊べる話）'));
  s.addEventListener('change', () => { form.hero = s.value; render(); });
  return h('div', { class: 'field' }, h('label', { for: 's-hero' }, 'だれの話にするか'), s,
    now ? h('p', { class: 'hint' }, `${now.name || 'この人'}の経緯や因縁が、そのまま話の種になります。`) : null);
}

function newSheet() {
  const w = st.world;
  if (!w) return h('section', { class: 'sheet ws-editor' }, h('p', { class: 'hint' }, '舞台にする世界がまだありません。「世界」の画面で作るか選ぶと、ここでシナリオを作れます。'));
  const form = st.forms.get(d.mode) ?? newForm();
  const ai = desk.aiOf(form.key);
  const { from } = form;
  const any = () => !!from || form.picks.size > 0;
  const [place, group] = [w.regions?.[0]?.name, w.factions?.[0]?.name];
  return h('section', { class: 'sheet ws-editor' },
    h('div', { class: 'sec' },
      h('h2', {}, formTitle(form)),
      h('div', { class: 'stage' }, h('b', {}, `舞台：${w.title}`), h('p', {}, w.summary), h('button', { type: 'button', class: 'btn small', onclick: () => readWorld(st.worldId) }, 'この世界を読む')),
      from ? pastCard(form) : null,
      aiBox(ai, {
        id: 's-idea', title: 'どんな話にしたいか（なくてもよい）', gm: st.gm, primary: true,
        placeholder: from ? '例：前の約束を果たしに行く。ところが、着いてみると思っていたより大きな話になっている'
          : incidentsOf(w).length ? '例：異変が起きた最初の朝。いつもの通学路で足止めされた人たちと、日が暮れるまでに家へ帰る'
          : place ? `例：${place}で、人が続けていなくなった。${group ? `${group}は何か知っているのに、話そうとしない` : '見た人は、だれも話したがらない'}` : '例：村の井戸が、ひと晩で枯れた。底に下りると、知らない通路が続いている',
        button: (text) => (text || any() ? 'この内容で作る' : 'おまかせで作る'),
        after: [heroPick(form), elementPicks(form, w), incidentPicker(w, form.incidents, { onChange: (ids) => { form.incidents = ids; render(); } }), h('div', { class: 'three-col' },
          option('players', '人数', [['1-1', '1人'], ['1-4', '1〜4人'], ['2-4', '2〜4人']]), option('size', '長さ', [['short', '短め（場所3〜4つ）'], ['normal', '普通（場所4〜6つ）']]), option('pvp', '参加者どうしの争い', PVP))],
        hint: '背景で起きたこと、始まりの状況、人物と敵、場所の位置関係を、AIがまとめて書きます。筋書きと結末は決めず、冒険の中でできていきます。中身は伏せておくので、自分でも遊べます。',
        run: (text, signal, gm) => writeNew(form, text, signal, gm),
      })));
}

function option(key, label, options) {
  const id = `s-opt-${key}`;
  const s = h('select', { id }, options.map(([v, text]) => h('option', { value: v, selected: st.opts[key] === v }, text)));
  s.addEventListener('change', () => { st.opts[key] = s.value; });
  return h('div', { class: 'field' }, h('label', { for: id }, label), s);
}

/** 話に出したい地域と勢力を、世界の設定から選ぶ札。選んだものは、説明も出す。 */
function elementPicks(form, w) {
  const rows = pickable(w);
  if (!rows.length) return null;
  const chosen = pickedOf(form, w);
  return h('div', { class: 'element-picks' },
    h('b', { class: 'act-label' }, 'この話に出したいもの（選ばなくてもよい）'),
    rows.map(([kind, list]) => h('div', { class: 'filters' }, h('span', { class: 'meta' }, kind), list.map((x) => toggle(x.id, x.name, form.picks.has(x.mark), () => { if (!form.picks.delete(x.mark)) form.picks.add(x.mark); render(); })))),
    chosen.length ? h('ul', { class: 'plain' }, chosen.map((x) => h('li', {}, h('b', {}, x.name), `：${x.description ?? ''}`))) : null);
}
const toggle = (id, label, on, onclick) => h('button', { type: 'button', class: 'filter', id, 'aria-pressed': String(on), onclick }, label);

/** 続きの話のもとになる、前の冒険。 */
function pastCard({ key, from }) {
  const r = from.record;
  return h('div', { class: 'past-card', inert: desk.busy(key) },
    r ? h('b', {}, `前の冒険「${r.title}」${r.ending ? `　結末：${r.ending}` : ''}`) : h('b', {}, 'この世界での冒険の記録は、まだありません'),
    r?.summary ? h('p', {}, r.summary) : null,
    readPills('会った人', from.people.map((p) => (p.relation ? `${p.name}（${p.relation}）` : p.name))),
    from.threads.length ? h('div', { class: 'read' }, h('h4', {}, 'この話で進める約束や謎（押すと外せます）'),
      h('div', { class: 'filters' }, from.threads.map((t, i) => toggle(`s-thread-${i}`, t, !from.off.has(t), () => { if (!from.off.delete(t)) from.off.add(t); render(); })))) : null,
    h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', onclick: () => notASequel(key) }, '続きではなく、新しい話にする')));
}
/** 続きの話の欄をやめて、新しいシナリオの欄へ。書いてあった文は持っていく。 */
function notASequel(key) {
  const next = newForm();
  if (!desk.busy(next.key)) desk.aiOf(next.key).text ||= desk.aiOf(key).text;
  desk.aiOf(key).text = '';
  st.forms.delete(key);
  desk.goMode(next.key);
}

// ---------- 1本のシナリオ ----------

const F = makeFields('s', () => desk.typed());

/** 保存したシナリオで、次にできること。この世界のキャラクターがまだいなければ、先に作ってもらう。 */
function nextSteps(item) {
  const heroes = st.people.filter((c) => c.worldId === st.worldId);
  const hero = heroes.find((c) => c.id === item.data.sequel?.pcId)?.id ?? null; // 続きの話なら、その主人公。そうでなければ、だれで遊ぶかは冒険の一覧で選ぶ
  const btn = (label, onclick, first) => h('button', { type: 'button', class: `btn${first && !desk.busy(item.key) ? ' primary' : ''}`, onclick }, label);
  return [heroes.length ? null : btn('この世界でキャラクターを作る', async () => { await go('create'); createFor(st.world); }, true),
    btn('このシナリオで遊ぶ', () => playWith({ characterId: hero, scenarioId: item.key }), heroes.length > 0)];
}
/** だれの、どの冒険の続きか。 */
const sequelText = ({ pcName, title }) => `${pcName || '名前のない人'}の${title ? `冒険「${title}」` : '前の冒険'}の続きの話です。`;

function scenarioSheet() {
  const { item } = d;
  const sc = item.data;
  const locked = desk.locked();
  const busy = desk.busy(item.key);
  rules = rulesFor(st.data, st.world, sc);
  const start = sc.locations?.find((l) => l.id === sc.start?.locationId);
  return h('section', { class: 'sheet ws-editor' },
    h('div', { class: 'sec' },
      coverHead({ art: (locked && d.rows.find((x) => x.id === sc.id)?.cover) || start?.background, title: sc.title || NAME, sub: st.world?.title, tags: desk.tags() }),
      sc.summary ? h('p', { class: 'cover-lead' }, sc.summary) : null,
      sc.sequel ? h('p', { class: 'hint' }, sequelText(sc.sequel)) : null,
      desk.behindBox(),
      desk.nextRow(),
      h('div', { class: 'row-actions' }, desk.copyButton(), item.base && !busy ? twoStepButton('削除する', '本当に削除する', desk.remove, 'btn small') : null),
      basic(sc, start),
      locked ? null : desk.reviseBox(st.gm, '例：最後の場所にもう一人、交渉で味方にできる人物を足して'),
      desk.changesView()),
    h('div', { class: 'sec' },
      roleBox({ id: 's-role', maker: d.maker, seen: desk.peeked(), hides: '背景で起きたこと、場所の秘密、人物の関係と思惑、手がかり', onSwitch: desk.setMaker, inside: d.maker ? inner(sc, locked || busy) : null }),
      locked ? null : desk.checkBlock()),
    desk.bar());
}

/** 参加者にも見せてよい部分。 */
const basic = (sc, start) => desk.part('basic', '導入',
  () => {
    const on = incidentsOf(st.world).filter((x) => incidentIdsOf(st.world, sc).includes(x.id)).map((x) => x.name);
    return [h('p', { class: 'opening' }, sc.start?.introduction || 'まだ書かれていません。'),
      h('dl', { class: 'facts' }, [['始まりの場所', start?.name], ['時刻', sc.start?.time], ['人数', people(sc.players)], ['参加者どうしの争い', fightText(sc)], ['起きている異変', on.join('、')]].filter(([, v]) => v).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))))];
  },
  () => {
    sc.players ??= { min: 1, max: 4 };
    sc.pvp ??= { mode: 'off' };
    const places = sc.locations.map((l) => [l.id, l.name]);
    return [F.text(sc, 'title', '題名', 'basic'), F.area(sc, 'summary', '紹介', 'basic', { hint: 'シナリオを選ぶときに、参加者が最初に読む文です。' }), F.area(sc.start, 'introduction', '導入（冒険の始まりに出る文）', 'basic'),
      h('div', { class: 'three-col' }, F.text(sc.start, 'time', '始まりの時刻', 'basic', { max: 40 }), F.number(sc.players, 'min', '人数（いちばん少なくて）', 'basic', { min: 1, max: 6 }), F.number(sc.players, 'max', '人数（いちばん多くて）', 'basic', { min: 1, max: 6 })),
      h('div', { class: 'two-col' }, F.choose(sc.pvp, 'mode', '参加者どうしの争い', 'basic', withNow(PVP, sc.pvp.mode, '選んでください'), (x) => { setTimeout(desk.changed); return x.value; }), d.maker ? F.choose(sc.start, 'locationId', '始まりの場所', 'basic', withNow(places, sc.start.locationId, '選んでください')) : null),
      sc.pvp.mode !== 'zones' ? null : !d.maker ? h('p', { class: 'hint' }, '争える場所は、制作者の見え方にすると選べます。')
        : h('div', { class: 'field' }, h('b', { class: 'act-label' }, '争える場所'), h('div', { class: 'filters', id: 'sf-basic-zones', tabindex: -1 }, places.map(([id, name]) => F.check(`s-zone-${id}`, name, (sc.pvp.zones ?? []).includes(id), (on) => { sc.pvp.zones = places.map(([x]) => x).filter((x) => (x === id ? on : (sc.pvp.zones ?? []).includes(x))); desk.typed(); })))),
      incidentFields(sc)];
  });

/** 起きている異変を選ぶ欄。世界のほうから消えた異変が残っていれば、外せるようにする。 */
function incidentFields(sc) {
  const set = (ids) => { if (ids.length) sc.incidents = ids; else delete sc.incidents; desk.changed(); };
  const known = (sc.incidents ?? []).filter((id) => incidentsOf(st.world).some((x) => x.id === id));
  const lost = (sc.incidents ?? []).length > known.length;
  const pick = incidentPicker(st.world, incidentIdsOf(st.world, sc), { onChange: set });
  return pick || lost ? h('div', { class: 'field', id: 'sf-basic-incidents', tabindex: -1 }, pick, lost ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', onclick: () => set(known) }, 'この世界にない異変を外す')) : null) : null;
}

const fightText = (sc) => {
  const mode = PVP.find(([k]) => k === sc.pvp?.mode)?.[1] ?? '（決まっていません）';
  return d.maker && sc.pvp?.mode === 'zones' ? `${mode}（${(sc.pvp.zones ?? []).map((id) => sc.locations.find((l) => l.id === id)?.name ?? '？').join('、')}）` : mode;
};

// ---------- 制作者だけが見る中身 ----------

/** 事実の印の呼び名。「（やり方は問わない）」のような補足は外す。 */
const flagName = (sc, id) => sc.flags?.find((f) => f.id === id)?.description?.replace(/（[^）]*）$/, '') || 'この話にない印';
/** 条件を、事実の印の呼び名を使った文の列にする。全部そろうと満たされる。 */
function conds(sc, c) {
  if (!c) return [];
  if (c.all) return c.all.flatMap((x) => conds(sc, x));
  if (c.any) return [c.any.map((x) => conds(sc, x).join('と')).join('、または')];
  if (c.not) return [`${conds(sc, c.not).join('と')}ではない`];
  return c.flag ? [`「${flagName(sc, c.flag)}」${c.eq === false ? 'がまだ' : ''}`] : [];
}
const mod = (n) => (n ? `（${n > 0 ? '+' : '−'}${Math.abs(n)}）` : '');

/** GMの手札。どれも、使わないことも、変えることもある。 */
const HANDS = [
  ['beats', '節目の案', '話の意味が変わる瞬間を、いくつか用意しておきます。順番はなく、使わないことも、PCのしたことに合わせて変えることもあります。'],
  ['finales', 'ラストの案', 'たがいに違う終わり方を、いくつか用意しておきます。GMは、冒険で起きたことに合うものを選ぶか、その場で作ります。'],
];

/** fixed なら、データの直接の書き換えはできない（公式のものと、AIが書いている間）。 */
function inner(sc, fixed) {
  const npc = (id) => sc.npcs.find((n) => n.id === id)?.name ?? 'いないはずの人物';
  const loc = (id) => sc.locations.find((l) => l.id === id)?.name ?? 'ない場所';
  const group = (key, title, list, hint, cards) => (list.length ? h('section', { class: 'gm-group', id: `sb-${key}` }, h('h3', {}, title, h('span', { class: 'count num' }, list.length)), hint ? h('p', { class: 'hint' }, hint) : null, cards) : null);
  const card = (key, i, title, read, edit) => desk.part(`${key}/${i}`, title || '（名前なし）', read, edit, { tag: 'h4' });
  const items = sc.ruleExtensions?.equipment ?? [];
  const { flags = [], events = [], endings = [] } = sc;
  const groups = [['npcs', '人物と魔物', sc.npcs.length], ['locations', '場所', sc.locations.length], ['flags', '事実の印', flags.length], ['events', '仕掛け', events.length], ['endings', '前の形の結末', endings.length], ['rules', 'この話だけの品物', items.length]].filter(([, , n]) => n);
  return h('div', { class: 'gm-inner' },
    h('nav', { class: 'toc', 'aria-label': '伏せてある中身の項目' }, groups.map(([key, title, n]) => h('button', { type: 'button', class: 'filter', onclick: () => bringTo($(`#sb-${key}`)) }, title, h('span', { class: 'num' }, ` ${n}`)))),
    desk.part('gm', '背景で起きたこと', () => [String(sc.background || 'まだ書かれていません。').split(/\n+/).map((x) => h('p', {}, x)), readText('描き方の控え', sc.gmGuide)],
      () => [F.maybe(sc, 'background', '背景で起きたこと', 'gm', { rows: 6, max: 4000, hint: '冒険が始まる前に、だれが何をして、いまどうなっているか。この先の筋書きは書きません。' }), F.maybe(sc, 'gmGuide', '描き方の控え（なくてもよい）', 'gm', { rows: 3, hint: '話の調子や、この話ならではの決まり。' })]),
    desk.part('theme', 'テーマと、節目・ラストの案', () => [readText('テーマ', sc.theme || 'まだ書かれていません。GMが、背景で起きたことから読みとります。'), ...HANDS.map(([k, label]) => (sc[k]?.length ? h('div', { class: 'read' }, h('h4', {}, label), readCards(sc[k].map((x) => ({ name: x.name, lines: [x.text] })))) : null))],
      () => [F.maybe(sc, 'theme', 'テーマ（なくてもよい）', 'theme', { rows: 3, max: 1000, hint: 'この話が、何についての話か。世の中の矛盾、生きることの難しさ、悪いやつをこらしめる痛快さ、など。' }),
        HANDS.map(([k, label, hint]) => h('div', { class: 'hand-edit' }, h('h4', {}, label), h('p', { class: 'hint' }, hint), F.rows(sc[k] ??= [], [{ key: 'name', label: '短い名前' }, { key: 'text', label: '起きること', wide: true }], `theme/${k}`, { addLabel: `${label}を足す`, onStructure: desk.changed })))]),
    group('npcs', '人物と魔物', sc.npcs, '役どころ・これまで・行動原理・口調を、始める前に決めておきます。GMは、用意のない場面でも、この控えのとおりに動かし、話させます。', [voices(sc), ...sc.npcs.map((n, i) => card('npcs', i, n.name, () => npcText(n), () => npcFields(n, i)))]),
    group('locations', '場所', sc.locations, null, sc.locations.map((l, i) => card('locations', i, l.name, () => placeText(sc, l, { npc, loc }), () => placeFields(l, i)))),
    group('flags', '事実の印', flags, '閉じた門が開いた、のような、道や仕掛けに関わる事実の印です。', desk.part('flags', '印の一覧', () => h('ul', { class: 'plain' }, flags.map((f) => h('li', {}, f.description || '（説明なし）', f.eventOnly ? h('span', { class: 'meta' }, '　決まった出来事でだけ変わります') : null))), () => flags.map((f, i) => F.text(f, 'description', `印 ${i + 1}`, `flags/${i}`)), { tag: 'h4' })),
    group('events', '仕掛け', events, 'こうなったら、こうなる、と決まっていることです。', events.map((e, i) => card('events', i, whenText(sc, e, { npc, loc }), () => h('p', {}, e.gmText), () => F.area(e, 'gmText', '起きること（GMが描写の材料にする文）', `events/${i}`)))),
    endings.length ? h('section', { class: 'gm-group', id: 'sb-endings' }, h('h3', {}, '前の形の結末', h('span', { class: 'count num' }, endings.length)), h('p', { class: 'hint' }, '前の形で書いた結末です。いまは使いません。最後の場面は、冒険で起きたことからGMが書きます。'), h('ul', { class: 'plain' }, endings.map((e) => h('li', {}, h('b', {}, e.title || '（名前なし）'), `：${e.text ?? ''}`)))) : null,
    group('rules', 'この話だけの品物', items, null, desk.part('rules', '品物の一覧', () => readCards(items.map((x) => ({ name: x.name, lines: [x.notes ?? x.description, x.price > 0 ? h('span', { class: 'meta' }, gearLine(st.world, x)) : null] }))), () => h('div', { class: 'list-edit' }, items.map((x, i) => h('div', { class: 'row-edit' }, gearRow(F, x, `rules/equipment/${i}`, { world: st.world, rules })))), { tag: 'h4' })),
    jsonEditor(sc, {
      label: 'シナリオのデータを直接書き換える（上級者向け）',
      onApply: fixed ? null : (obj) => { d.item.data = keep(adopt(obj, sc.worldId), { ...sc, incidents: obj.incidents }); desk.changed(); },
    }));
}

/** 話し方の見くらべ。並べて読むと、似ている二人に気づける。 */
function voices(sc) {
  const who = sc.npcs.filter((n) => n.voice);
  return who.length > 1 ? h('details', { class: 'voices' }, h('summary', {}, '話し方を見くらべる'),
    readCards(who.map((n) => ({ name: n.name, lines: [[n.voice.me && `「${n.voice.me}」`, n.voice.how].filter(Boolean).join('　'), ...(n.voice.lines ?? []).slice(0, 1).map((x) => `「${x}」`)] })))) : null;
}

const whenText = (sc, e, { npc, loc }) => {
  const t = e.trigger ?? {};
  return t.type === 'enterLocation' ? `「${loc(t.location)}」に入ったとき` : t.type === 'npcDefeated' ? `${npc(t.npc)}を倒したとき` : t.type === 'round' ? `始まりから${t.round}回目の行動のあと` : t.condition ? `${conds(sc, t.condition).join('と')}のあと` : '時間がたったとき';
};

const placeText = (sc, l, { npc, loc }) => [
  h('p', {}, l.public),
  readText('秘密', l.secret),
  l.clues?.length ? h('div', { class: 'read' }, h('h4', {}, '手がかり'), h('ul', { class: 'plain' }, l.clues.map((c) => h('li', {}, c.text, h('span', { class: 'meta' }, `　${c.discover?.skill ? `${skillName(c.discover.skill)}${mod(c.discover.modifier)}で見つかる` : '調べれば見つかる'}${c.setsFlag ? `。見つけると、「${flagName(sc, c.setsFlag)}」に印がつく` : ''}`))))) : null,
  l.hazards?.length ? h('div', { class: 'read' }, h('h4', {}, '危険'), h('ul', { class: 'plain' }, l.hazards.map((x) => h('li', {}, x.text, x.check?.skill ? h('span', { class: 'meta' }, `　${skillName(x.check.skill)}${mod(x.check.modifier)}で切り抜ける`) : null)))) : null,
  readText('いる人', (l.npcs ?? []).map(npc).join('、')),
  l.exits?.length ? h('div', { class: 'read' }, h('h4', {}, '出口'), h('ul', { class: 'plain' }, l.exits.map((x) => h('li', {}, `${x.label} → ${loc(x.to)}`, x.condition ? h('span', { class: 'meta' }, `　通れる条件：${conds(sc, x.condition).join('、')}`) : null)))) : null,
];

/** 手がかりや危険の、何で見つけるか・切り抜けるかを選ぶ欄。get() は { skill, modifier } か null、set(値) で書き換える。 */
function skillFields(at, label, none, get, set) {
  const id = (k) => `sf-${`${at}/${k}`.replaceAll('/', '-')}`;
  const now = get();
  const known = [...rules.skills.values()].map((s) => [s.id, s.name]);
  const skill = h('select', { id: id('skill') }, none ? h('option', { value: '' }, none) : null, now?.skill && !rules.skills.has(now.skill) && !ATTR[now.skill] ? h('option', { value: now.skill, selected: true }, '（この世界にない技能）') : null,
    h('optgroup', { label: '能力値' }, Object.entries(ATTR).map(([v, t]) => h('option', { value: v, selected: now?.skill === v }, t))), h('optgroup', { label: '技能' }, known.map(([v, t]) => h('option', { value: v, selected: now?.skill === v }, t))));
  const bonus = h('select', { id: id('modifier') }, [3, 2, 1, 0, -1, -2, -3, -4, -5, -6].map((n) => h('option', { value: n, selected: (now?.modifier ?? 0) === n }, n === 0 ? 'ふつう（±0）' : n > 0 ? `やさしい（+${n}）` : `難しい（−${-n}）`)));
  for (const el of [skill, bonus]) el.addEventListener('change', () => { set(skill.value ? { ...get(), skill: skill.value, modifier: Number(bonus.value) } : null); desk.typed(); });
  return h('div', { class: 'two-col' }, h('div', { class: 'field' }, h('label', { for: id('skill') }, label), skill), h('div', { class: 'field' }, h('label', { for: id('modifier') }, 'むずかしさ'), bonus));
}

function placeFields(l, i) {
  const at = `locations/${i}`;
  return [
    F.text(l, 'name', '名前', at), F.area(l, 'public', '見た目の説明（参加者に見せる）', at), F.area(l, 'secret', '秘密', at),
    F.choose(l, 'background', '絵', at, withNow([['', 'なし'], ...st.bgs.backgrounds.map((b) => [b.id, b.label])], l.background ?? '', '（使えない絵）')),
    (l.clues ?? []).map((c, k) => h('fieldset', { class: 'sub-fields' }, h('legend', {}, `手がかり ${k + 1}`), F.area(c, 'text', '何が分かるか', `${at}/clues/${k}`), skillFields(`${at}/clues/${k}`, '何で見つかるか', '調べれば見つかる', () => c.discover, (v) => { c.discover = v; }))),
    (l.hazards ?? []).map((x, k) => h('fieldset', { class: 'sub-fields' }, h('legend', {}, `危険 ${k + 1}`), F.area(x, 'text', '何が起きるか', `${at}/hazards/${k}`), skillFields(`${at}/hazards/${k}`, '何で切り抜けるか', '', () => x.check, (v) => { x.check = v; }))),
    (l.exits ?? []).map((x, k) => F.text(x, 'label', `出口 ${k + 1}の呼び名`, `${at}/exits/${k}`)),
    h('p', { class: 'hint' }, '手がかりや出口を増やす・減らすときは、AIに頼んでください。'),
  ];
}

const npcText = (n) => {
  const sb = n.statblock;
  return [
    h('p', { class: 'meta' }, [n.kind === 'monster' ? '魔物' : '人物', `はじめの態度：${attitude(n.attitude)}`, sb ? `HP${sb.hp}・回避${sb.dodge}${sb.dr ? `・防護点${sb.dr}` : ''}` : null, sb?.attacks?.length ? sb.attacks.map((a) => `${a.name}（命中${a.skill}・ダメージ${a.damage}）`).join('、') : null].filter(Boolean).join(' ／ ')),
    faceImg(n), n.public ? h('p', {}, n.public) : null,
    readText('役どころ', n.part), readText('これまで', n.past),
    n.creed ? h('div', { class: 'read' }, h('h4', {}, '行動原理'), h('ul', { class: 'plain' }, CREED.filter(([k]) => n.creed[k]).map(([k, label]) => h('li', {}, h('span', { class: 'meta' }, `${label}　`), n.creed[k])))) : null,
    n.voice ? h('div', { class: 'read' }, h('h4', {}, '口調'), h('ul', { class: 'plain' }, VOICE.filter(([k]) => n.voice[k]).map(([k, label]) => h('li', {}, h('span', { class: 'meta' }, `${label}　`), n.voice[k])), (n.voice.lines ?? []).map((x) => h('li', {}, `「${x}」`)))) : null,
    castLacks(n).length ? h('p', { class: 'hint' }, `${castLacks(n).join('・')}が、まだありません。ないところは、冒険の中でGMが考えます。`) : null,
    readText('名乗る前の呼び方', n.stranger), readText('ほかの人との関係', n.ties), readText('動機', n.motivation), readText('秘密', n.secret), readText('知っていること', [n.knows ?? []].flat().join('／')), n.stays ? h('p', { class: 'meta' }, 'この場所を離れません。') : null,
  ];
};
/** 行動原理と口調の欄。空にした欄は消し、全部が空なら、まとめごと消す。 */
function castFields(n, at) {
  const inner = (key, fields, hints) => {
    const x = n[key] ?? {};
    const sync = () => { if (Object.keys(x).length) n[key] = x; else delete n[key]; };
    const box = h('fieldset', { class: 'sub-fields' }, h('legend', {}, key === 'creed' ? '行動原理' : '口調'), fields.map(([k, label, max]) => F.maybe(x, k, label, `${at}/${key}`, { rows: k === 'me' ? 0 : 2, max, placeholder: hints[k] })));
    if (key === 'voice') {
      const id = `sf-${`${at}/voice/lines`.replaceAll('/', '-')}`;
      const ta = h('textarea', { id, rows: 3, maxlength: 400, placeholder: 'ふだんの一言\n追いつめられたときの一言\n気を許した相手への一言' });
      ta.value = (x.lines ?? []).join('\n');
      ta.addEventListener('input', () => { const lines = ta.value.split('\n').map((y) => y.trim()).filter(Boolean).slice(0, LINES); if (lines.length) x.lines = lines; else delete x.lines; });
      box.append(h('div', { class: 'field' }, h('label', { for: id }, `台詞の例（1行に1つ、${LINES}つまで）`), ta));
    }
    box.addEventListener('input', () => { sync(); desk.typed(); }); // 欄のほうが先に x を書き換えたあとで、人物に付ける・外す
    return box;
  };
  return [
    F.maybe(n, 'part', '役どころ（この話で何をする人か）', at, { rows: 2, max: 160, placeholder: '例：味方の顔をして、主人公の手柄を横から売る人' }),
    F.maybe(n, 'past', 'これまで（いまのこの人を作った出来事）', at, { rows: 3, max: 500, placeholder: '例：十年前、橋を落として逃げ、渡りきれなかった弟を見ていた。それから、先に渡れと言う人を信じない' }),
    inner('creed', CREED, { rule: '例：金を出した人の言うことだけを聞く。親の頼みでも、ただなら断る', never: '例：約束の紙だけは、燃やさない', crack: '例：子どもに礼を言われたとき' }),
    inner('voice', VOICE, { me: '例：わたし', you: '例：主人公は「お客さん」、女将は「姐さん」', how: '例：ていねい。結論から短く言い、訳は聞かれるまで言わない。困るとだまる' }),
  ];
}
const npcFields = (n, i) => {
  const at = `npcs/${i}`;
  const shown = h('span', {}, faceImg(n)); // 選んだ顔の見本
  const face = h('div', { class: 'face-field', hidden: n.kind === 'monster' }, F.choose(n, 'face', '顔の絵', at, withNow([['', 'なし'], ...(st.bgs.faces ?? []).map((f) => [f.id, f.label])], n.face ?? '', '（使えない絵）'), (x) => { shown.replaceChildren(faceImg({ face: x.value }) ?? ''); return x.value; }), shown);
  return [
    h('div', { class: 'two-col' }, F.text(n, 'name', '名前', at), F.maybe(n, 'stranger', '名乗る前の呼び方（なくてもよい）', at, { max: 30, placeholder: '例：剣を背負った若い男', hint: '名前が出るまで、画面ではこう呼びます。最初から知っている人なら空のまま。' })),
    h('div', { class: 'two-col' }, F.choose(n, 'kind', '人か魔物か', at, withNow([['npc', '人物'], ['monster', '魔物']], n.kind, '選んでください'), (x) => { face.hidden = x.value === 'monster'; return x.value; }), F.choose(n, 'attitude', 'はじめの態度', at, withNow(ATTITUDES, n.attitude ?? 'neutral', '選んでください'))),
    face,
    F.area(n, 'public', '見た目や評判（参加者に見せる）', at), n.kind === 'monster' ? null : castFields(n, at), F.maybe(n, 'ties', 'ほかの人との関係', at, { rows: 2, placeholder: '例：拓真の祖母。関口は毎朝パンを買いに来る客' }), F.area(n, 'motivation', '動機（何がしたいか）', at), F.area(n, 'secret', '秘密', at),
  ];
};
