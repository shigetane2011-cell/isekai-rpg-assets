// シナリオの画面：世界の上で遊ぶ1回分の冒険を作る・直す。はじめは参加者の見え方で開き、制作者に切り替えると秘密と結末が見える。
import { h, $, bringTo, twoStepButton } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore, makerSeen } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { checkRuleData, checkScenario } from '../../engine/validate.mjs';
import { rulesFor } from '../../engine/resolve.mjs';
import { pastOf } from '../../engine/chronicle.mjs';
import { faceImg } from '../art.mjs';
import { MAX_INCIDENTS, incidentsOf, incidentIdsOf, withIncidents } from '../../engine/incident.mjs';
import { listWorlds, getWorld, listScenarios, getScenario, stripMeta, backgrounds as loadBackgrounds } from '../catalog.mjs';
import { aiBox, coverHead, incidentPicker, jsonEditor, makeFields, readCards, readPills, readText, repaint, roleBox, sourceTag } from './shared.mjs';
import { makeDesk } from './desk.mjs';
import { scenarioChanges } from './changes.mjs';
import { ATTR, buildScenarioPrompt } from './prompts.mjs';
import { readWorld } from './world.mjs';
import { createFor } from '../charcreator/main.mjs';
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
  worlds: [], worldId: null, world: null, heroes: [], // heroes：この世界のキャラクターのid
  opts: { players: '1-4', size: 'normal', pvp: 'off', incidents: [] }, picks: new Set(),
  from: null, // 続きの話のもと { character, record, people, threads, off }（off は、この話では使わない約束）
  asked: 0,
};
const root = () => $('#view-scenario');

const desk = makeDesk({
  kind: 'scenario', ns: 's', noun: 'シナリオ', fallback: NAME, render: () => render(),
  modes: { new: '新しいシナリオ' }, emptyMode: 'new',
  list: () => (st.worldId ? listScenarios(st.worldId) : []),
  one: getScenario,
  lib: () => st.store.scenarios,
  visible: (x) => x.data.worldId === st.worldId,
  cover: (s) => s.locations?.find((l) => l.id === s.start?.locationId)?.background,
  meta: (s) => people(s.players),
  wanted: () => null,
  check: (item) => checkScenario(st.ctx, { ...item.data, id: item.data.id || 'draft' }, st.world), // idは保存するときに決める
  adopt: (raw, item) => ({ ...adopt(raw, item.data.worldId), id: item.data.id, ...(item.data.incidents ? { incidents: item.data.incidents } : {}) }),
  revise: (item, text, errors) => prompt({ pitch: text, current: item.data, errors }, incidentIdsOf(st.world, item.data), item.data),
  changes: (a, b) => scenarioChanges(a, b, { skill: skillName, attitude, face: (id) => (st.bgs.faces ?? []).find((f) => f.id === id)?.label ?? '知らない絵' }),
  blockOf: (at) => at.split('/').slice(0, ['locations', 'npcs', 'events', 'endings'].includes(at.split('/')[0]) ? 2 : 1).join('/'),
  readable: (at) => at.startsWith('basic'),
  lacking: () => '題名を書くと保存できます。',
  next: (item, primary) => nextSteps(item, primary),
  carry: (item) => ({ from: item.from }),
});
const { d } = desk;

const people = (p) => (p ? (p.min === p.max ? `${p.min ?? '?'}人` : `${p.min ?? '?'}〜${p.max ?? '?'}人`) : '');
let rules = null; // いま開いているシナリオのルール（描くたびに作り直す）
const skillName = (id) => (rules ?? rulesFor(st.data, st.world, null)).skills.get(id)?.name ?? ATTR[id] ?? '（この世界にない技能）';

/** 書きかけのシナリオを引き継ぐ（ページの新しい版が届いたとき）。 */
export const scenarioState = () => ({ ...desk.dump(), worldId: st.worldId, opts: st.opts, from: st.from && { ...st.from, off: [...st.from.off] } });
let keptWorld = null;
let keptNew = null;
export function restoreScenario(saved) {
  desk.restore(saved);
  if (!saved?.mode) return;
  keptWorld = saved.worldId;
  if (saved.opts) keptNew = { opts: saved.opts, from: saved.from && { ...saved.from, off: new Set(saved.from.off) } };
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
  st.worlds = await listWorlds().catch(() => []);
  const has = (id) => st.worlds.some((w) => w.id === id);
  const wanted = [keptWorld, chosenWorld(), st.worldId, st.worlds[0]?.id].find(has) ?? null;
  keptWorld = null;
  // 書きかけのものを開いているなら、ほかの画面で世界を選び直していても、そのまま見せる
  const writing = (d.mode === 'item' && (d.item.dirty || desk.busy(d.item.key))) || (d.mode === 'new' && (st.from || desk.aiOf('new').text || desk.busy('new')));
  if (writing && has(st.worldId)) { await loadWorld(st.worldId); if (d.mode === 'item' && !desk.shelf.get(d.item.key) && !desk.busy(d.item.key)) await desk.openFirst(); } else await setWorld(wanted, { again: wanted === st.worldId });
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
  st.from = character || after ? followUp(character, after) : null;
  // 前の冒険で起きていた異変が、この話でも起きていることにする（そうでないと、前のことを覚えていない別の世界の話になる）
  const ids = (after?.incidents ?? []).filter((id) => incidentsOf(st.world).some((x) => x.id === id));
  if (ids.length) st.opts.incidents = ids;
  desk.goMode('new');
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
  const [w, characters] = await Promise.all([id ? getWorld(id) : null, st.store.characters.list().catch(() => [])]);
  if (n !== st.asked) return false;
  if (id !== st.worldId) Object.assign(st, { picks: new Set(), from: null, opts: { ...st.opts, incidents: startIncidents(w) } });
  Object.assign(st, { worldId: id, world: w ? stripMeta(w) : null, heroes: characters.filter((c) => c.worldId === id).map((c) => c.id) });
  if (!st.opts.incidents.every((x) => incidentsOf(st.world).some((y) => y.id === x))) st.opts.incidents = startIncidents(st.world);
  await desk.refresh();
  return n === st.asked;
}

/** 舞台の世界を変え、その世界のシナリオを開く。1本もなければ、作る欄を開く。again なら、いま開いているものをそのまま読み直す。 */
async function setWorld(id, { again = false } = {}) {
  if (!await loadWorld(id)) return;
  if (again && d.mode === 'new') return;
  if (again && d.item && await desk.open(d.item.key)) return;
  if (keptNew) Object.assign(st, keptNew);
  keptNew = null;
  if (!await desk.resume()) await desk.openFirst();
}

/** 新しいシナリオで、はじめに選んでおく異変。世界ガチャで2つ同時に起きた世界なら、両方。 */
const startIncidents = (world) => (world?.gacha && incidentsOf(world).length <= MAX_INCIDENTS ? incidentsOf(world).map((x) => x.id) : incidentIdsOf(world, null));

// ---------- AIに頼む ----------

const prompt = (ask, incidents, draft = null) => {
  const [min, max] = st.opts.players.split('-').map(Number);
  return buildScenarioPrompt(st.data, rulesFor(st.data, st.world, draft), withIncidents(st.world, incidents), st.bgs, st.example, { players: { min, max }, size: st.opts.size, pvp: st.opts.pvp, ...ask });
};

/** AIが返したシナリオを、抜けた欄を補って編集用の形にする。 */
function adopt(raw, worldId) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.locations)) throw new Error('AIの返答をシナリオとして読めませんでした。もう一度試してください。');
  const rows = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object');
  for (const n of rows(raw.npcs)) if (n.face !== undefined && (n.kind === 'monster' || !(st.bgs.faces ?? []).some((f) => f.id === n.face))) delete n.face; // 手持ちにない顔は、使えないので落とす
  return {
    formatVersion: 1, version: '0.1.0', rulesVersion: st.data.core.rulesVersion, ...raw, worldId,
    ...Object.fromEntries(['locations', 'npcs', 'flags', 'events', 'endings'].map((k) => [k, rows(raw[k])])),
    start: raw.start && typeof raw.start === 'object' ? raw.start : {},
  };
}

async function writeNew(text, signal, gm) {
  const { opts, from, world } = st;
  const { incidents, pvp } = opts;
  const picks = PICKS.flatMap(([key, kind]) => (world[key] ?? []).filter((x, i) => st.picks.has(`${key}/${i}`)).map((x) => ({ kind, name: x.name, description: x.description })));
  const past = from ? { name: from.character?.name, record: from.record, people: from.people, threads: from.threads.filter((t) => !from.off.has(t)) } : null;
  const raw = await gm.json(prompt({ pitch: text, picks, past }, incidents), { tier: 'default', signal });
  signal.throwIfAborted();
  const sc = adopt(raw, world.id);
  // どの異変が起きているか、参加者どうしで争えるかは、選んだとおりにする
  if (incidents.length) sc.incidents = [...incidents]; else delete sc.incidents;
  sc.pvp = { ...(sc.pvp ?? {}), mode: pvp };
  if (pvp !== 'zones') delete sc.pvp.zones;
  const item = desk.newDraft(sc, { from: from?.character?.id ? { id: from.character.id, name: from.character.name } : null });
  if (st.worldId !== world.id) return desk.deliver(item, null, { where: `舞台の世界を「${world.title}」にすると、一覧に` });
  Object.assign(st, { from: null, picks: new Set() });
  return desk.deliver(item, 'new');
}

// ---------- 画面 ----------

function render() {
  if (!st.ready) return;
  repaint(root(), h('div', { class: 'workshop' }, listSheet(), d.mode === 'item' ? scenarioSheet() : newSheet()));
}

function listSheet() {
  const own = st.worlds.filter((w) => w.source === 'mine');
  const opt = (w) => h('option', { value: w.id, selected: w.id === st.worldId }, w.title || '（名前のない世界）');
  const known = st.worlds.some((w) => w.id === st.worldId);
  const world = h('select', { id: 'sc-world' }, !known && st.world ? opt(st.world) : null,
    own.length ? h('optgroup', { label: '自作' }, own.map(opt)) : null, h('optgroup', { label: '公式' }, st.worlds.filter((w) => w.source === 'builtin').map(opt)));
  world.addEventListener('change', async () => { chooseWorld(world.value); await setWorld(world.value); render(); });
  const list = desk.entries();
  return h('section', { class: 'sheet ws-list' },
    h('h2', {}, 'シナリオ'),
    h('div', { class: 'field' }, h('label', { for: 'sc-world' }, '舞台の世界'), world),
    h('div', { class: 'make-buttons' }, h('button', { type: 'button', class: 'btn', id: 'btn-new-scenario', 'aria-pressed': String(d.mode === 'new'), disabled: !st.world, onclick: () => { st.from = null; desk.goMode('new'); } }, '新しいシナリオを作る')),
    list.length ? desk.rowsView(list) : h('p', { class: 'hint' }, 'この世界のシナリオは、まだありません。'));
}

// ---------- 新しいシナリオ ----------

const PICKS = [['regions', '地域'], ['factions', '勢力']];

function newSheet() {
  const w = st.world;
  if (!w) return h('section', { class: 'sheet ws-editor' }, h('p', { class: 'hint' }, '舞台にする世界がまだありません。「世界」の画面で作るか選ぶと、ここでシナリオを作れます。'));
  const ai = desk.aiOf('new');
  const { from } = st;
  const any = () => !!from || st.picks.size > 0;
  const [place, group] = [w.regions?.[0]?.name, w.factions?.[0]?.name];
  return h('section', { class: 'sheet ws-editor' },
    h('div', { class: 'sec' },
      h('h2', {}, from?.character ? `${from.character.name || '名前なし'}の続きの話` : '新しいシナリオ'),
      h('div', { class: 'stage' }, h('b', {}, `舞台：${w.title}`), h('p', {}, w.summary), h('button', { type: 'button', class: 'btn small', onclick: () => readWorld(st.worldId) }, 'この世界を読む')),
      from ? pastCard(from) : null,
      aiBox(ai, {
        id: 's-idea', title: 'どんな話にしたいか（なくてもよい）', gm: st.gm, primary: true,
        placeholder: from ? '例：前の約束を果たしに行く。ところが、着いてみると思っていたより大きな話になっている'
          : incidentsOf(w).length ? '例：異変が起きた最初の朝。いつもの通学路で足止めされた人たちと、日が暮れるまでに家へ帰る'
          : place ? `例：${place}で、人が続けていなくなった。${group ? `${group}は何か知っているのに、話そうとしない` : '見た人は、だれも話したがらない'}` : '例：村の井戸が、ひと晩で枯れた。底に下りると、知らない通路が続いている',
        button: (text) => (text || any() ? 'この内容で作る' : 'おまかせで作る'),
        after: [elementPicks(w), incidentPicker(w, st.opts.incidents, { onChange: (ids) => { st.opts.incidents = ids; render(); } }), h('div', { class: 'three-col' },
          option('players', '人数', [['1-1', '1人'], ['1-4', '1〜4人'], ['2-4', '2〜4人']]), option('size', '長さ', [['short', '短め（場所3〜4つ）'], ['normal', '普通（場所4〜6つ）']]), option('pvp', 'ほかの参加者と戦うとき', PVP))],
        hint: '場所・人物・手がかり・結末まで、AIがまとめて書きます。中身は伏せておくので、自分でも遊べます。',
        run: writeNew,
      })));
}

function option(key, label, options) {
  const id = `s-opt-${key}`;
  const s = h('select', { id }, options.map(([v, text]) => h('option', { value: v, selected: st.opts[key] === v }, text)));
  s.addEventListener('change', () => { st.opts[key] = s.value; });
  return h('div', { class: 'field' }, h('label', { for: id }, label), s);
}

/** 話に出したい地域と勢力を、世界の設定から選ぶ札。選んだものは、説明も出す。 */
function elementPicks(w) {
  const rows = PICKS.map(([key, kind]) => [kind, (w[key] ?? []).map((x, i) => ({ ...x, at: `${key}/${i}` })).filter((x) => x.name)]).filter(([, list]) => list.length);
  if (!rows.length) return null;
  const chosen = rows.flatMap(([, list]) => list.filter((x) => st.picks.has(x.at)));
  return h('div', { class: 'element-picks' },
    h('b', { class: 'act-label' }, 'この話に出したいもの（選ばなくてもよい）'),
    rows.map(([kind, list]) => h('div', { class: 'filters' }, h('span', { class: 'meta' }, kind), list.map((x) => toggle(`s-pick-${x.at.replace('/', '-')}`, x.name, st.picks.has(x.at), () => { if (!st.picks.delete(x.at)) st.picks.add(x.at); render(); })))),
    chosen.length ? h('ul', { class: 'plain' }, chosen.map((x) => h('li', {}, h('b', {}, x.name), `：${x.description ?? ''}`))) : null);
}
const toggle = (id, label, on, onclick) => h('button', { type: 'button', class: 'filter', id, 'aria-pressed': String(on), onclick }, label);

/** 続きの話のもとになる、前の冒険。 */
function pastCard(from) {
  const r = from.record;
  return h('div', { class: 'past-card', inert: desk.busy('new') },
    r ? h('b', {}, `前の冒険「${r.title}」${r.ending ? `　結末：${r.ending}` : ''}`) : h('b', {}, 'この世界での冒険の記録は、まだありません'),
    r?.summary ? h('p', {}, r.summary) : null,
    readPills('会った人', from.people.map((p) => (p.relation ? `${p.name}（${p.relation}）` : p.name))),
    from.threads.length ? h('div', { class: 'read' }, h('h4', {}, 'この話で進める約束や謎（押すと外せます）'),
      h('div', { class: 'filters' }, from.threads.map((t, i) => toggle(`s-thread-${i}`, t, !from.off.has(t), () => { if (!from.off.delete(t)) from.off.add(t); render(); })))) : null,
    h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', onclick: () => { st.from = null; render(); } }, '続きではなく、新しい話にする')));
}

// ---------- 1本のシナリオ ----------

const F = makeFields('s', () => desk.typed());

/** 保存したシナリオで、次にできること。この世界のキャラクターがまだいなければ、先に作ってもらう。 */
function nextSteps(item, primary) {
  const btn = (label, onclick, first) => h('button', { type: 'button', class: `btn${primary && first ? ' primary' : ''}`, onclick }, label);
  const hero = item.from?.id ?? null; // 続きの話なら、その主人公。そうでなければ、だれで遊ぶかは冒険の一覧で選ぶ
  const some = hero ?? st.heroes[0];
  return [some ? null : btn('この世界でキャラクターを作る', async () => { await go('create'); createFor(st.world); }, true),
    btn('このシナリオで遊ぶ', () => playWith({ characterId: hero, scenarioId: item.key }), some)];
}

function scenarioSheet() {
  const { item } = d;
  const sc = item.data;
  const official = item.source === 'builtin';
  const busy = desk.busy(item.key);
  rules = rulesFor(st.data, st.world, sc);
  const small = (label, onclick) => h('button', { type: 'button', class: 'btn small', disabled: busy, onclick }, label);
  const start = sc.locations?.find((l) => l.id === sc.start?.locationId);
  return h('section', { class: 'sheet ws-editor' },
    h('div', { class: 'sec' },
      coverHead({ art: (official && d.rows.find((x) => x.id === sc.id)?.cover) || start?.background, title: sc.title || NAME, sub: st.world?.title, tags: [sourceTag(item.source), item.dirty ? h('span', { class: 'pill warn' }, item.base ? '未保存の変更' : '未保存') : null, makerSeen.has(sc.id) && !d.maker ? h('span', { class: 'pill' }, '中身を見たことがあります') : null] }),
      sc.summary ? h('p', { class: 'cover-lead' }, sc.summary) : null,
      item.from ? h('p', { class: 'hint' }, `${item.from.name || '名前なし'}の、前の冒険の続きとして作りました。`) : null,
      item.dirty || d.fresh ? null : h('div', { class: 'row-actions' }, nextSteps(item, !busy)),
      h('div', { class: 'row-actions' }, small(official ? '複製して手を加える' : '複製する', desk.duplicate), item.base ? twoStepButton('削除する', '本当に削除する', desk.remove, 'btn small') : null),
      basic(sc, start),
      official ? null : desk.reviseBox(st.gm, '例：最後の場所にもう一人、交渉で味方にできる人物を足して'),
      desk.changesView()),
    h('div', { class: 'sec' },
      roleBox({ id: 's-role', maker: d.maker, hides: '場所の秘密、人物の思惑、手がかり、結末', onSwitch: desk.setMaker, inside: d.maker ? inner(sc, official) : null }),
      official ? null : desk.checkBlock()),
    desk.bar());
}

/** 参加者にも見せてよい部分。 */
const basic = (sc, start) => desk.part('basic', '導入',
  () => {
    const on = incidentsOf(st.world).filter((x) => incidentIdsOf(st.world, sc).includes(x.id)).map((x) => x.name);
    return [h('p', { class: 'opening' }, sc.start?.introduction || 'まだ書かれていません。'),
      h('dl', { class: 'facts' }, [['始まりの場所', start?.name], ['時刻', sc.start?.time], ['人数', people(sc.players)], ['ほかの参加者と戦うとき', fightText(sc)], ['起きている異変', on.join('、')]].filter(([, v]) => v).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))))];
  },
  () => {
    sc.players ??= { min: 1, max: 4 };
    sc.pvp ??= { mode: 'off' };
    const places = sc.locations.map((l) => [l.id, l.name]);
    return [F.text(sc, 'title', '題名', 'basic'), F.area(sc, 'summary', '紹介', 'basic', { hint: 'シナリオを選ぶときに、参加者が最初に読む文です。' }), F.area(sc.start, 'introduction', '導入（冒険の始まりに出る文）', 'basic'),
      h('div', { class: 'three-col' }, F.text(sc.start, 'time', '始まりの時刻', 'basic', { max: 40 }), F.number(sc.players, 'min', '人数（いちばん少なくて）', 'basic', { min: 1, max: 6 }), F.number(sc.players, 'max', '人数（いちばん多くて）', 'basic', { min: 1, max: 6 })),
      h('div', { class: 'two-col' }, F.choose(sc.pvp, 'mode', 'ほかの参加者と戦うとき', 'basic', PVP, (x) => { setTimeout(desk.changed); return x.value; }), d.maker ? F.choose(sc.start, 'locationId', '始まりの場所', 'basic', places) : null),
      sc.pvp.mode !== 'zones' ? null : !d.maker ? h('p', { class: 'hint' }, '戦える場所は、制作者の見え方にすると選べます。')
        : h('div', { class: 'field' }, h('b', { class: 'act-label' }, '戦える場所'), h('div', { class: 'filters', id: 'sf-basic-zones', tabindex: -1 }, places.map(([id, name]) => F.check(`s-zone-${id}`, name, (sc.pvp.zones ?? []).includes(id), (on) => { sc.pvp.zones = places.map(([x]) => x).filter((x) => (x === id ? on : (sc.pvp.zones ?? []).includes(x))); desk.typed(); })))),
      incidentPicker(st.world, incidentIdsOf(st.world, sc), { onChange: (ids) => { sc.incidents = ids; desk.changed(); } })];
  });

const fightText = (sc) => {
  const mode = PVP.find(([k]) => k === sc.pvp?.mode)?.[1] ?? '（決まっていません）';
  return d.maker && sc.pvp?.mode === 'zones' ? `${mode}（${(sc.pvp.zones ?? []).map((id) => sc.locations.find((l) => l.id === id)?.name ?? '？').join('、')}）` : mode;
};

// ---------- 制作者だけが見る中身 ----------

/** 節目の呼び名。「（やり方は問わない）」のような補足は外す。 */
const flagName = (sc, id) => sc.flags.find((f) => f.id === id)?.description?.replace(/（[^）]*）$/, '') || 'この話にない節目';
/** 条件を、節目の呼び名を使った文の列にする。全部そろうと満たされる。 */
function conds(sc, c) {
  if (!c) return [];
  if (c.all) return c.all.flatMap((x) => conds(sc, x));
  if (c.any) return [c.any.map((x) => conds(sc, x).join('と')).join('、または')];
  if (c.not) return [`${conds(sc, c.not).join('と')}ではない`];
  return c.flag ? [`「${flagName(sc, c.flag)}」${c.eq === false ? 'がまだ' : ''}`] : [];
}
const mod = (n) => (n ? `（${n > 0 ? '+' : '−'}${Math.abs(n)}）` : '');

function inner(sc, official) {
  const npc = (id) => sc.npcs.find((n) => n.id === id)?.name ?? 'いないはずの人物';
  const loc = (id) => sc.locations.find((l) => l.id === id)?.name ?? 'ない場所';
  const group = (key, title, list, hint, cards) => (list.length ? h('section', { class: 'gm-group', id: `sb-${key}` }, h('h3', {}, title, h('span', { class: 'count num' }, list.length)), hint ? h('p', { class: 'hint' }, hint) : null, cards) : null);
  const card = (key, i, title, read, edit) => desk.part(`${key}/${i}`, title || '（名前なし）', read, edit, { tag: 'h4' });
  const items = sc.ruleExtensions?.equipment ?? [];
  const groups = [['locations', '場所', sc.locations.length], ['npcs', '人物と魔物', sc.npcs.length], ['flags', '物語の節目', sc.flags.length], ['events', '出来事', sc.events.length], ['endings', '結末', sc.endings.length], ['rules', 'この話だけの品物', items.length]].filter(([, , n]) => n);
  return h('div', { class: 'gm-inner' },
    h('nav', { class: 'toc', 'aria-label': '伏せてある中身の項目' }, groups.map(([key, title, n]) => h('button', { type: 'button', class: 'filter', onclick: () => bringTo($(`#sb-${key}`)) }, title, h('span', { class: 'num' }, ` ${n}`)))),
    desk.part('gm', 'GMへの指示', () => h('p', {}, sc.gmGuide || 'まだ書かれていません。'), () => F.area(sc, 'gmGuide', 'GMへの指示', 'gm')),
    group('locations', '場所', sc.locations, null, sc.locations.map((l, i) => card('locations', i, l.name, () => placeText(sc, l, { npc, loc }), () => placeFields(l, i)))),
    group('npcs', '人物と魔物', sc.npcs, null, sc.npcs.map((n, i) => card('npcs', i, n.name, () => npcText(n), () => npcFields(n, i)))),
    group('flags', '物語の節目', sc.flags, 'どこまで進んだかを、GMが覚えておくための印です。', desk.part('flags', '節目の一覧', () => h('ul', { class: 'plain' }, sc.flags.map((f) => h('li', {}, f.description || '（説明なし）', f.eventOnly ? h('span', { class: 'meta' }, '　決まった出来事でだけ変わります') : null))), () => sc.flags.map((f, i) => F.text(f, 'description', `節目 ${i + 1}`, `flags/${i}`)), { tag: 'h4' })),
    group('events', '出来事', sc.events, null, sc.events.map((e, i) => card('events', i, whenText(sc, e, { npc, loc }), () => h('p', {}, e.gmText), () => F.area(e, 'gmText', '起きること（GMが描写の材料にする文）', `events/${i}`)))),
    group('endings', '結末', sc.endings, null, sc.endings.map((e, i) => card('endings', i, e.title, () => [h('p', {}, e.text), e.condition ? h('div', { class: 'read' }, h('h4', {}, 'この結末になる条件（全部そろったとき）'), h('ul', { class: 'plain' }, conds(sc, e.condition).map((x) => h('li', {}, x)))) : null], () => [F.text(e, 'title', '結末の名前', `endings/${i}`), F.area(e, 'text', '結末の文（参加者が最後に読む文）', `endings/${i}`)]))),
    group('rules', 'この話だけの品物', items, null, desk.part('rules', '品物の一覧', () => readCards(items.map((x) => ({ name: x.name, lines: [x.notes ?? x.description] }))), () => items.map((x, i) => [F.text(x, 'name', '品物の名前', `rules/${i}`), F.area(x, 'notes', 'どんな品か', `rules/${i}`)]), { tag: 'h4' })),
    jsonEditor(sc, {
      label: 'シナリオのデータを直接書き換える（上級者向け）',
      onApply: official ? null : (obj) => { d.item.data = { ...adopt(obj, sc.worldId), id: sc.id }; desk.changed(); },
    }));
}

const whenText = (sc, e, { npc, loc }) => {
  const t = e.trigger ?? {};
  return t.type === 'enterLocation' ? `「${loc(t.location)}」に入ったとき` : t.type === 'npcDefeated' ? `${npc(t.npc)}を倒したとき` : t.type === 'round' ? `始まりから${t.round}回目の行動のあと` : t.condition ? `${conds(sc, t.condition).join('と')}のあと` : '時間がたったとき';
};

const placeText = (sc, l, { npc, loc }) => [
  h('p', {}, l.public),
  readText('秘密', l.secret),
  l.clues?.length ? h('div', { class: 'read' }, h('h4', {}, '手がかり'), h('ul', { class: 'plain' }, l.clues.map((c) => h('li', {}, c.text, h('span', { class: 'meta' }, `　${c.discover?.skill ? `${skillName(c.discover.skill)}${mod(c.discover.modifier)}で見つかる` : '調べれば見つかる'}${c.setsFlag ? `。見つけると、節目「${flagName(sc, c.setsFlag)}」に印がつく` : ''}`))))) : null,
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
    F.choose(l, 'background', '絵', at, [['', 'なし'], ...st.bgs.backgrounds.map((b) => [b.id, b.label])]),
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
    faceImg(n), n.public ? h('p', {}, n.public) : null, readText('秘密', n.secret), readText('動機', n.motivation),
  ];
};
const npcFields = (n, i) => {
  const at = `npcs/${i}`;
  const shown = h('span', {}, faceImg(n)); // 選んだ顔の見本
  const face = h('div', { class: 'face-field', hidden: n.kind === 'monster' }, F.choose(n, 'face', '顔の絵', at, [['', 'なし'], ...(st.bgs.faces ?? []).map((f) => [f.id, f.label])], (x) => { shown.replaceChildren(faceImg({ face: x.value }) ?? ''); return x.value; }), shown);
  return [
    F.text(n, 'name', '名前', at), h('div', { class: 'two-col' }, F.choose(n, 'kind', '人か魔物か', at, [['npc', '人物'], ['monster', '魔物']], (x) => { face.hidden = x.value === 'monster'; return x.value; }), F.choose(n, 'attitude', 'はじめの態度', at, ATTITUDES)),
    face,
    F.area(n, 'public', '見た目や評判（参加者に見せる）', at), F.area(n, 'secret', '秘密', at), F.area(n, 'motivation', '動機', at),
  ];
};
