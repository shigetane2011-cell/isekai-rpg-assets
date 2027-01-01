// 転生者登録票（キャラクター作成画面）。
// 数値はすべて engine/points.mjs で計算し、保存とAI呼び出しは app/adapters を通す。
import { checkAs, buildRules, hasPastLife, canTakeSpecial, pointBreakdown } from '../../engine/points.mjs';
import { takeKit, isAutoGear } from '../../engine/gear.mjs';
import { hasNews, takeNews } from '../../engine/chronicle.mjs';
import { gearPanel } from './gear.mjs';
import * as lists from './lists.mjs';
import { panelAttrs, hasTrait, panelSkills, addTrait, removeTrait, panelTraits, panelReinc } from './lists.mjs';
import { recordsPanel, finishEdit, isRewritten } from './records.mjs';
import { worldExtension } from '../../engine/validate.mjs';
import { incidentsOf, withIncidents } from '../../engine/incident.mjs';
import { listWorlds, getWorld, listScenarios, characterGacha, listHeroes, DEFAULT_WORLD, WEIGHT } from '../catalog.mjs';
import { blankFate, fatePanel, fateResult, fateTitle, refitFate } from './fate.mjs';
import { looksModern } from '../../engine/fate.mjs';
import { setBackdrop } from '../hero.mjs';
import { thumbImg, originArt, PAGE_ART } from '../art.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { chosenWorld, chooseWorld } from '../place.mjs';
import { h, $, armTwice, askChoice, askLeave, bringTo, notify } from '../dom.mjs';
import { ORIGIN_FIELDS, blankOrigin, getField, setField, allowedOrigins, originDefOf, fieldLabel } from './suggest.mjs';
import { blankAi, aiBusy, stopAi, fillOrigin, renderProposal, waiting } from './propose.mjs';
import { evaluate, renderSummary, renderSave, wireSave } from './summary.mjs';
import { renderGuide, wireGuide, showNameFields } from './guide.mjs';
import { renderLibrary, toggleLibrary, markOpened, refreshTrips, tripOf, askRemove } from './library.mjs';
import { nextBar } from '../workshop/shared.mjs';
import { newScenarioFor } from '../workshop/scenario.mjs';


const DRAFT_KEY = 'isekai-trpg.draft';
export const POINT_STEPS = [0, 1, 2, 4, 8, 12, 16, 20, 24];
export const ATTR_NAME = { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' };
export const DIFF_NAME = { easy: '易', average: '普', hard: '難' };

export const state = {
  data: null,
  rules: null,
  store: null,
  gm: null,
  ch: null,
  isSample: false, // 見本を、まだ書き換えずに見ている
  sampleText: '',
  start: null, // 「はじめ方」を出しているとき { world: 名前を添える世界 }
  step: null, // 手順の札を自分で開いたとき { now, saved, open }
  byHand: false, // 白紙から、自分で書いて作っている
  base: null, // 開いたとき・保存したときの中身。自分で直した分と、別の端末で直された分を見分ける
  chose: false, // この人の世界を、自分で決めた（ほかの世界を見ただけでは変えない）
  table: null, // 卓に加わる人を作りに来ているとき { title, worldId, open(), back(id) }
  trips: {}, // 途中の冒険 { キャラクターのid: [{ id, table, title }] }
  points: false, // ほかの画面から、ポイントを使いに来た
  tab: 'origin',
  world: null,
  worldList: [],
  noScenario: false, // いまの世界に、遊べるシナリオがまだない
  skillTag: 'all',
  skillQuery: '',
  ownedOnly: false,
  traitKind: 'advantage',
  traitQuery: '',
  traitGroup: 'all',
  reincGroup: 'all',
  reincQuery: '',
  gearGroup: '',
  gearQuery: '',
  allKits: false,
  recordEdit: null, // 手直し中の冒険の記録 { sid, draft }
  fate: blankFate(),
  fateTemplate: null,
  library: [],
  libraryReady: false,
  saving: false,
  savedAt: '',
  ai: blankAi(),
};

// ---------- キャラクターの雛形と補助 ----------

function blankCharacter() {
  const { core } = state.rules ?? state.data;
  return {
    id: null,
    name: '',
    concept: '',
    rulesVersion: core.rulesVersion,
    worldId: state.world?.id ?? DEFAULT_WORLD,
    incident: '', // どの異変に関わる人か（異変のある世界だけ。決めなくてよい）
    pointsTotal: state.world?.startingPoints ?? core.creation.startingPoints,
    attributes: Object.fromEntries(core.attributes.map((a) => [a.id, a.base])),
    derivedBought: { hp: 0, mp: 0, will: 0, per: 0 },
    skills: {},
    customSkills: [],
    traits: [],
    reincarnation: [],
    origin: blankOrigin(),
    equipment: [{ id: 'clothes', qty: 1, equipped: true }],
    money: core.creation.startingMoney,
    state: { hp: null, mp: null, conditions: [] },
  };
}

function normalize(ch) {
  const base = blankCharacter();
  return {
    ...base, ...ch,
    // 前の決まり（どの能力値も1点10pt）で書きかけた人は、初めのポイントをいまの決まりに合わせる
    ...(ch.rulesVersion && ch.rulesVersion !== base.rulesVersion && !ch.history?.length ? { rulesVersion: base.rulesVersion, pointsTotal: Math.max(ch.pointsTotal ?? 0, base.pointsTotal) } : {}),
    attributes: { ...base.attributes, ...(ch.attributes ?? {}) },
    derivedBought: { ...base.derivedBought, ...(ch.derivedBought ?? {}) },
    skills: { ...(ch.skills ?? {}) },
    customSkills: [...(ch.customSkills ?? [])],
    traits: [...(ch.traits ?? [])],
    reincarnation: [...(ch.reincarnation ?? [])],
    equipment: [...(ch.equipment ?? base.equipment)],
    origin: {
      ...base.origin, ...(ch.origin ?? {}),
      past: { ...base.origin.past, ...(ch.origin?.past ?? {}) },
      encounter: { ...base.origin.encounter, ...(ch.origin?.encounter ?? {}) },
      present: { ...base.origin.present, ...(ch.origin?.present ?? {}) },
    },
  };
}

/** 選んだ異変を重ねた世界。決めていなければ土台のまま。AIへの依頼と転生ガチャに使う。 */
export const sceneWorld = () => withIncidents(state.world, state.ch?.incident ? [state.ch.incident] : []);
/** その世界にない異変は、決めていないことにする。 */
function keepIncident() {
  if (!incidentsOf(state.world).some((x) => x.id === state.ch.incident)) state.ch.incident = '';
}

/** 世界と、その世界のルール（追加・制限）を読む。見つからなければ、はじめの世界に置き換える。 */
async function useWorld(id) {
  let world = await getWorld(id).catch(() => null);
  state.lostWorld = world ? null : id; // なくなっていて、自動で置き換えた世界
  world ??= await getWorld(DEFAULT_WORLD);
  state.world = world;
  state.rules = buildRules(state.data, worldExtension(world));
  state.noScenario = false;
  countScenarios();
}

/** 遊べるシナリオがない世界なら、作り込む前に知らせ、保存したあとの行き先も変える。卓の世界は、卓で遊ぶので調べない。 */
async function countScenarios() {
  const { world } = state;
  const list = world.source === 'shared' ? null : await listScenarios(world.id).catch(() => null);
  if (state.world !== world || !state.ch || state.noScenario === (list?.length === 0)) return;
  state.noScenario = list?.length === 0;
  renderWorldField();
  renderGuide();
}

const sayLostWorld = () => { if (state.lostWorld && state.lostWorld !== DEFAULT_WORLD) setStatus(`選んでいた世界が見つからないので、「${state.world.title}」に変えました。`, true); };

/** いまの登録票の世界を切り替える。 */
async function applyWorld(id) {
  const { ch } = state;
  const blank = isBlank();
  await useWorld(id);
  if (state.ch !== ch) return;
  ch.worldId = state.world.id;
  if (blank) ch.pointsTotal = blankCharacter().pointsTotal; // 世界ごとの初期ポイントに合わせる
  keepIncident();
  renderWorldField();
  if (state.fateTemplate) { refitFate(state.fate, fateEnv()); renderFate(); }
  commit();
  sayLostWorld();
}

/** 世界の欄で選んだとき。ほかの画面でも、この世界を初めの世界にする。 */
async function pickWorld(id) {
  state.chose = true;
  await applyWorld(id);
  chooseWorld(state.world.id);
  renderWorldField();
}

/** 世界を決めたあとで、ほかの世界を見て戻ってきたときの1行。そちらに変えるかは、自分で決めてもらう。 */
function seenWorld() {
  const id = chosenWorld();
  const seen = !state.ch.id && !state.isSample && id !== state.ch.worldId && state.worldList.find((w) => w.id === id);
  return seen ? [`いま見ていたのは『${seen.title}』です。`, h('button', { type: 'button', class: 'text-link', onclick: () => pickWorld(id) }, 'この世界に変える')] : [];
}

function pickIncident(id) {
  state.ch.incident = id;
  renderWorldField();
  if (state.fateTemplate) { refitFate(state.fate, fateEnv()); renderFate(); }
  commit();
}

// ---------- 転生ガチャ ----------

/** 背景の絵。ガチャを開いている間は運命の間、ふだんは世界に合わせた受付。 */
function paintBackdrop() {
  const base = looksModern(state.world) ? PAGE_ART.createModern : PAGE_ART.create;
  setBackdrop('create', state.fate.open ? PAGE_ART.fate ?? base : base);
}

const fateEnv = () => ({ template: state.fateTemplate, data: state.data, rules: state.rules, world: sceneWorld(), total: state.ch.pointsTotal });

/** ガチャの間は、登録票と手順の札をしまって、引くことだけに集中できるようにする。 */
function renderFate() {
  const sec = $('#fate-sec');
  const f = state.fate;
  sec.hidden = !f.open;
  $('#sheet').hidden = f.open;
  document.body.classList.toggle('drawing', f.open);
  paintBackdrop();
  if (!f.open || !state.fateTemplate) return;
  const incidents = incidentsOf(state.world);
  const seen = seenWorld();
  hold(() => sec.replaceChildren(...fatePanel(f, fateEnv(), {
    render: renderFate,
    drawn: () => bringTo($('#fate-result')),
    close: () => { f.open = false; renderFate(); renderGuide(true); showTop(); },
    places: [
      h('div', { class: 'field' }, h('label', { for: 'fate-world' }, '世界'), h('select', { id: 'fate-world', onchange: (e) => pickWorld(e.target.value) }, worldOptions()), seen.length ? h('p', { class: 'hint' }, seen) : null),
      incidents.length ? h('div', { class: 'field' }, h('label', { for: 'fate-incident' }, '関わる異変'), h('select', { id: 'fate-incident', onchange: (e) => pickIncident(e.target.value) }, incidentOptions(incidents))) : null,
    ],
    actions: fateActions,
  }).filter(Boolean)));
}

/** 引いた運命の使い道。作りかけの人から引きに来たのなら「写す」を、白紙からなら「新しく作る」を青くする。 */
function fateActions(spent, special) {
  const blank = isBlank() || state.isSample;
  const canMerge = !blank && !isPlayed();
  const bare = !!special && !state.fate.picked.length; // 引いた候補を見ないまま進まないように、選ぶまでは候補へ送る
  const btn = (id, label, onclick, primary) => h('button', { type: 'button', class: `btn${primary ? ' primary' : ''}`, id, onclick }, label);
  return nextBar('fate-bar', {
    text: special ? `選んだ${special} ${spent} / ${state.rules.core.creation.reincarnationLimit}pt` : 'この運命で、登録票を作れます。',
    buttons: [
      bare ? btn('fate-pick', `${special}を選ぶ ↓`, () => { bringTo($('#fate-cheats')); $('.cheat input:not(:disabled)').focus({ preventScroll: true, focusVisible: true }); }, true) : null,
      canMerge ? btn('fate-merge', 'いまの登録票に写す', () => applyFate(false), !bare) : null,
      btn('fate-new', canMerge ? '新しく作る' : bare ? '選ばずに作る' : 'この運命で作る', () => applyFate(true), !bare && !canMerge),
    ],
  });
}

export async function toggleFate(open = !state.fate.open) {
  try { state.fateTemplate ??= await characterGacha(); } catch { setStatus('転生ガチャを読み込めませんでした。少し待ってから、もう一度押してください。', true); return; }
  state.fate.open = open;
  if (open) { setStatus(''); toggleLibrary(false); }
  renderFate();
  renderGuide(true);
  if (open) { bringTo($('#fate-sec')); $('#fate-seed')?.focus({ preventScroll: true }); }
}

/** 引いた運命を登録票に写す。書いてある欄は変えず、前に写した運命の分だけを入れ替える。fresh なら、新しい人に写す。 */
async function applyFate(fresh) {
  if (!fresh && isPlayed()) return;
  if (fresh && !(await leaveSheet('新しく作る'))) return;
  const r = fateResult(state.fate, fateEnv());
  if (fresh && !isBlank()) await loadCharacter({ ...blankCharacter(), incident: state.ch.incident });
  const ch = state.ch;
  const og = ch.origin;
  const old = og.fate;
  const put = (key, value, oldValue) => { if (!og.present[key]?.trim() || og.present[key] === oldValue) og.present[key] = value; };
  put('race', r.race.name, old?.race.name);
  put('standing', r.job.name, old?.job.name);
  og.type = r.method.origin;
  if (r.method.who && !og.encounter.who) og.encounter.who = r.method.who;
  for (const id of old?.cheats ?? []) { const def = state.rules.reincarnation.get(id); if (def && hasTrait(id)) removeTrait(def, 'reincarnation'); }
  const added = [];
  for (const def of r.cheats) {
    if (!hasTrait(def.id)) addTrait(def, 'reincarnation');
    const need = def.requiresTrait ? state.rules.traits.get(def.requiresTrait) : null;
    if (need && !hasTrait(need.id)) { addTrait(need, 'traits'); added.push(need.name); }
  }
  og.fate = { ...r.record, cheats: r.cheats.map((c) => c.id) };
  const kit = isAutoGear(ch) ? state.rules.kits?.find((k) => k.id === jobKit()) : null;
  if (kit) { takeKit(state.rules, ch, kit); ch.kit = kit.id; }
  state.tab = 'origin';
  state.fate.open = false;
  state.start = null;
  state.byHand = false;
  renderFate();
  commit();
  showTop(`「${r.method.name}／${r.race.name}／${r.job.name}」の運命を登録票に写しました。${added.length ? `必要な「${added.join('、')}」も加えました。` : ''}`);
}

function clearFate() {
  delete state.ch.origin.fate;
  commit();
}

const worldOptions = () => state.worldList.map((w) => h('option', { value: w.id, selected: w.id === state.ch.worldId }, `${w.title}${{ mine: '（自作）', shared: '（卓の世界）' }[w.source] ?? ''}`));
const incidentOptions = (list) => [h('option', { value: '' }, '決めない（どの異変のシナリオでも）'), ...list.map((x) => h('option', { value: x.id, selected: x.id === state.ch.incident }, x.name))];

function renderWorldField() {
  paintBackdrop();
  $('#f-world').replaceChildren(...worldOptions());
  const w = state.world;
  const re = w.reincarnation ?? {};
  const types = allowedOrigins(state.data, w).map((o) => o.name).join('・');
  $('#world-hint').textContent = `${WEIGHT[w.weight] ? `話の重さ：${WEIGHT[w.weight]}。` : ''}${w.genre}。${re.arrivals === false ? '転生者の来ない世界。' : re.fromWorlds ? `${String(re.fromWorlds).startsWith('転生者') ? '' : '転生者は'}${re.fromWorlds}` : ''}選べる転生のしかた：${types}`;
  $('#world-seen').replaceChildren(...seenWorld());
  $('#world-empty').replaceChildren(...(state.noScenario ? ['この世界のシナリオは、まだありません。この人を保存したあとでも作れます。', h('button', { type: 'button', class: 'btn small', id: 'btn-make-scenario', onclick: () => makeScenario() }, 'シナリオを作る')] : []));
  const list = incidentsOf(w);
  $('#incident-field').hidden = !list.length;
  $('#f-incident').replaceChildren(...incidentOptions(list));
  $('#incident-hint').textContent = list.find((x) => x.id === state.ch.incident)?.summary ?? 'この世界で起こる出来事です。選ぶと、転生ガチャとAIの考える内容がそれに合ったものになります。別の異変のシナリオでも使えます。';
}

export const makeScenario = () => newScenarioFor({ worldId: state.world.id });

let draftTimer = null;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    const { ch, isSample, base, chose, byHand } = state;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ch, isSample, base, chose, byHand })); } catch { /* 下書きは任意 */ }
  }, 400);
}

/** 状態を変えたら必ずこれを呼ぶ。集計と現在のタブを描き直す。 */
export function commit({ panel = true } = {}) {
  if (state.isSample && textOf(state.ch) !== state.sampleText) state.isSample = false; // 書き換えた見本は、もう自分の人
  saveDraft();
  hold(() => {
    setStatus(''); // 前に押したことの知らせは、次に何かを変えたら消す
    renderSummary();
    renderGuide();
    if (panel) renderPanel();
    renderBadges();
    if (state.ai.plan.result?.asking) renderProposal(); // 反映するか聞いている間に直した分も、減るものに数える
  });
  syncJson();
}

/** 知らせを出す。画面を下へ送っていて見えないときは、画面の下にも出し、読んでいる所は動かさない。 */
export function setStatus(text, isError = false) {
  const el = $('#status');
  const top = () => $('#sheet').getBoundingClientRect().top;
  const was = top();
  el.textContent = text;
  el.classList.toggle('error', isError);
  if ($('#view-create').hidden) return;
  const bar = $('.bar').getBoundingClientRect().bottom;
  const away = top() < bar || el.getBoundingClientRect().top < bar - 4;
  if (away && !holding && top() !== was) scrollBy({ top: top() - was, behavior: 'instant' });
  notify(text && away ? text : '', isError);
}

/** 登録票の頭を見せて、そこに知らせを出す。 */
export function showTop(text = '') {
  $('#sheet-top').scrollIntoView({ block: 'start', behavior: 'instant' });
  if (text) setStatus(text);
}

/** 押すと「本当に〜」に変わり、もう一度押すと実行するボタン。 */
const twoStep = (key, btn, label, confirmLabel, action) => armTwice(btn, confirmLabel, action);

// ---------- 描き直し ----------

let holding = false;
const PARTS = '#start, #steps, #proposal, #panel, #summary-body, #fate-sec, #library';

/** 描き直しても、触っていた部品にフォーカスを戻し、見ていた所が動かないようにする。 */
export function hold(draw) {
  if (holding) { draw(); return; }
  holding = true;
  try {
    const at = document.activeElement;
    const part = at?.closest(PARTS);
    const mark = part && { id: at.id, name: at.getAttribute('aria-label') ?? at.textContent, tag: at.tagName, from: at.selectionStart, to: at.selectionEnd };
    // 位置の目印：触っている部品。なければ、読んでいるタブの中身
    const panel = $('#panel');
    const top = (el) => el.getBoundingClientRect().top;
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
    const anchor = at?.closest('#view-create') && shown(at) ? at : shown(panel) && top(panel) < 200 ? panel : null;
    const was = anchor && top(anchor);
    draw();
    let now = anchor;
    if (part && !at.isConnected) {
      now = findAgain(part, mark);
      now?.focus({ preventScroll: true });
      if (now && mark.from !== null && mark.from !== undefined) try { now.setSelectionRange(mark.from, mark.to); } catch { /* 選べない種類の欄 */ }
    }
    if (now?.isConnected && shown(now)) { const gap = top(now) - was; if (Math.abs(gap) > 1) scrollBy({ top: gap, behavior: 'instant' }); }
  } finally { holding = false; }
}

/** 描き直す前に触っていた部品を探す。idがなければ、同じ名前の部品。押せなくなっていたら、そのすぐ隣。 */
function findAgain(part, { id, name, tag }) {
  const el = (id && document.getElementById(id)) || [...part.querySelectorAll(tag)].find((x) => (x.getAttribute('aria-label') ?? x.textContent) === name);
  return el?.disabled ? [...el.parentElement.children].find((x) => x.matches('button, input, select') && !x.disabled) ?? null : el ?? null;
}

export const fmtSigned = (v) => (v > 0 ? `+${v}` : String(v));

function renderBadges() {
  const ch = state.ch;
  const n = Object.values(ch.skills).filter((p) => p > 0).length;
  $('#badge-skills').textContent = n ? n : '';
  $('#badge-traits').textContent = ch.traits.length ? ch.traits.length : '';
  $('#tab-reinc-name').textContent = specialWord();
  $('#badge-reinc').textContent = ch.reincarnation.length ? ch.reincarnation.length : '';
  $('#badge-records').textContent = ch.chronicle?.length || '';
  $('#tab-records').hidden = !ch.chronicle?.length;
}

// ---------- タブ ----------

/** いまのタブの中身を描き直す。 */
export function renderPanel() {
  if (state.tab === 'records' && !state.ch.chronicle?.length) state.tab = 'origin';
  for (const t of tabs()) {
    t.setAttribute('aria-selected', String(t.dataset.tab === state.tab));
    t.tabIndex = t.dataset.tab === state.tab ? 0 : -1;
  }
  $('#panel').setAttribute('aria-labelledby', `tab-${state.tab}`);
  const fn = { origin: panelOrigin, attrs: panelAttrs, skills: panelSkills, traits: panelTraits, reinc: panelReinc, gear: panelGear, records: panelRecords }[state.tab];
  hold(() => $('#panel').replaceChildren(...[panelNote(), ...fn()].filter((n) => n !== null && n !== undefined && n !== false)));
}

const tabs = () => [...document.querySelectorAll('#tabs .tab')];

/** タブを選ぶ。下へ送って読んでいたら、選んだ中身の頭を見せる。 */
function pickTab(tab) {
  if ($('#panel').getBoundingClientRect().top < $('#tabs').getBoundingClientRect().bottom - 1) { goPanel({ tab }); return; }
  state.tab = tab;
  renderPanel();
}

/** 左右の矢印でタブを移る。 */
function moveTab(ev) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[ev.key];
  if (!step) return;
  const list = tabs().filter((t) => !t.hidden);
  const next = list[(list.indexOf(ev.target) + step + list.length) % list.length];
  ev.preventDefault();
  pickTab(next.dataset.tab);
  next.focus({ preventScroll: true });
}

/** 開いた人に、はじめに見せる欄。使えるポイントがあれば使う所、冒険から帰った人なら冒険の記録。 */
export const nextTab = () => (pointBreakdown(state.rules, state.ch).unspent > 0 ? 'skills' : state.ch.chronicle?.length ? 'records' : 'origin');

/** 欄の頭の知らせ。ポイントを使いに来た直後は何に使えるかを、冒険の途中の人には直した分がいつから効くかを書く。 */
function panelNote() {
  const left = pointBreakdown(state.rules, state.ch).unspent;
  const trip = !['origin', 'records'].includes(state.tab) && tripOf(state.ch);
  const points = state.points && left > 0;
  if (!points && !trip) return null;
  return h('p', { class: 'panel-note' },
    points ? [`${isPlayed() ? '成長ポイント' : 'ポイント'}が${left}あります。能力値・技能・特徴に使えます。`] : null,
    trip ? `いまは『${trip.title}』の途中なので、ここで直した分は次の冒険から効きます。` : null);
}

/** 貼りついた見出しの帯の高さを控える（中身の頭が、帯の下に隠れないように）。 */
const fitTabs = () => document.documentElement.style.setProperty('--tabs-h', `${$('#tabs').offsetHeight}px`);

/** ほかのタブの中身へ移る。移った先の先頭が見える位置まで動かす。 */
export function goPanel(change) {
  Object.assign(state, change);
  renderPanel();
  fitTabs(); // 隠れていた画面を開いた直後は、まだ測り直していない
  $('#panel').scrollIntoView({ block: 'start' });
}

export function stepper(id, value, min, max, onChange, label) {
  return h('span', { class: 'stepper' },
    h('button', { type: 'button', 'aria-label': `${label}を1下げる`, disabled: value <= min, onclick: () => onChange(value - 1) }, '−'),
    h('output', { id }, value),
    h('button', { type: 'button', 'aria-label': `${label}を1上げる`, disabled: value >= max, onclick: () => onChange(value + 1) }, '+'),
  );
}

function panelOrigin() {
  const ch = state.ch;
  const og = ch.origin;
  const od = state.data.origins;
  const def = originDefOf(state.data, og);
  const pastLife = hasPastLife(def);
  const awakened = !pastLife && canTakeSpecial(def);
  const modern = looksModern(state.world);
  const likely = sceneWorld().reincarnation?.likelyOrigins ?? [];
  const types = allowedOrigins(state.data, state.world).map((o) => {
    const radio = h('input', { type: 'radio', name: 'origin-type', id: `ot-${o.id}`, value: o.id, checked: og.type === o.id });
    radio.addEventListener('change', () => { og.type = o.id; commit(); });
    return h('label', { class: `origin-card${og.type === o.id ? ' selected' : ''}`, for: `ot-${o.id}` },
      thumbImg(originArt(o.id, modern)),
      h('span', { class: 'origin-name' }, radio, o.name, likely.includes(o.id) ? h('span', { class: 'pill good' }, 'この異変でよくある') : null),
      h('span', { class: 'origin-desc' }, o.description),
      h('span', { class: 'origin-ex' }, (modern && o.modernExamples) || o.examples));
  });

  const chosen = od.origins.find((o) => o.id === og.type);
  let suggestion = null;
  const fate = og.fate;
  const wanted = [...new Set([...(fate?.traits ?? []), ...(chosen?.suggestedTraits ?? [])])]
    .filter((id) => state.rules.traits.has(id) || (canTakeSpecial(chosen) && state.rules.reincarnation.has(id)));
  if (wanted.length) {
    const chips = wanted.map((id) => {
      const def = state.rules.traits.get(id) ?? state.rules.reincarnation.get(id);
      const owned = hasTrait(id);
      const tab = state.rules.reincarnation.has(id) ? 'reinc' : 'traits';
      return h('button', { type: 'button', class: `filter${owned ? ' owned-chip' : ''}`, title: owned ? '取得済み' : `${tab === 'reinc' ? specialWord() : '特徴・欠点'}のタブで取れます`,
        onclick: () => goPanel(tab === 'traits' ? { tab, traitKind: def.kind, traitGroup: 'all', traitQuery: def.name } : { tab, reincGroup: 'all', reincQuery: def.name }) }, `${owned ? '✓ ' : ''}${def?.name ?? id}`);
    });
    const skillChips = (fate?.skills ?? []).map((id) => state.rules.skills.get(id)).filter(Boolean).map((s) => h('button', { type: 'button', class: `filter${ch.skills[s.id] ? ' owned-chip' : ''}`, title: '技能のタブで取れます',
      onclick: () => goPanel({ tab: 'skills', skillTag: 'all', ownedOnly: false, skillQuery: s.name }) }, `${ch.skills[s.id] ? '✓ ' : ''}${s.name}`));
    suggestion = [
      h('div', { class: 'filters' }, h('span', { class: 'hint' }, `${fate ? 'この運命' : `「${chosen.name}」の人`}によくある特徴（取るかは自由）：`), chips),
      skillChips.length ? h('div', { class: 'filters' }, h('span', { class: 'hint' }, `「${fate.job.name}」らしい技能：`), skillChips) : null,
    ];
  }

  const who = h('select', { id: 'f-origin-who' });
  who.append(h('option', { value: '' }, '選ぶ'));
  for (const e of od.encounters) who.append(h('option', { value: e.id, selected: og.encounter?.who === e.id }, e.label));
  who.addEventListener('change', () => { setField(og, ['encounter', 'who'], who.value); commit({ panel: false }); });

  const field = (f) => {
    const id = `f-origin-${f.path.join('-')}`;
    const attrs = { id, maxlength: f.max, placeholder: f.placeholder, value: getField(og, f.path) };
    const el = f.multiline ? h('textarea', { ...attrs, rows: 2 }) : h('input', { ...attrs, autocomplete: 'off' });
    if (f.multiline) el.value = getField(og, f.path);
    el.addEventListener('input', () => { setField(og, f.path, el.value); commit({ panel: false }); });
    return h('div', { class: 'field' }, h('label', { for: id }, fieldLabel(f, def)), el);
  };
  const group = (title, paths, extra = []) => h('div', { class: 'origin-group' }, h('h3', {}, title), ...extra,
    ...ORIGIN_FIELDS.filter((f) => paths.includes(f.path.join('.'))).map(field));

  const ai = state.ai.origin;
  const here = ai.from === 'panel';
  const cheats = (fate?.cheats ?? []).map((id) => state.rules.reincarnation.get(id)?.name).filter(Boolean);
  const line = (label, name, note) => h('li', {}, `${label}：${name}${note ? `（${note}）` : ''}`);

  return [
    fate ? h('div', { class: 'fate-note' },
      h('div', {}, h('b', {}, fateTitle(fate.seed)), h('ul', { class: 'plain' },
        line('経緯', fate.method.name, fate.method.note), line('種族', fate.race.name, fate.race.note), line('境遇', fate.job.name, fate.job.note),
        cheats.length ? line(specialWord(), cheats.join('、')) : null)),
      h('div', { class: 'row-actions' },
        isPlayed() ? null : h('button', { type: 'button', class: 'btn small', id: 'btn-fate-re', onclick: () => toggleFate(true) }, '引き直す'),
        h('button', { type: 'button', class: 'btn small', id: 'btn-fate-off', onclick: clearFate }, '運命を外す'))) : null,
    h('p', { class: 'hint' }, 'あなたがどうやってこの世界に来たのか。ポイントには影響しませんが、GMはこの経緯を物語のきっかけに使います。'),
    h('h3', {}, '転生のしかた'),
    h('div', { class: 'origin-types', role: 'radiogroup', 'aria-label': '転生のしかた' }, types),
    ...(suggestion ?? []),
    !canTakeSpecial(def) ? h('p', { class: 'reinc-banner' }, '現地人はこの世界の生まれなので、前世や転生の場面の欄はありません。転生技能は取れず、代わりに特徴「土地の者」（この世界の地理・法と慣習・礼儀作法・情報収集+2、住人への反応+1）が自動で付きます。') : null,
    awakened ? h('p', { class: 'reinc-banner' }, '覚醒者はこの世界の生まれで、前世はありません。代わりに、転生技能を「覚醒スキル」として取れます（「前世の知識」だけは取れません）。') : null,
    h('div', { class: 'origin-grid' },
      !pastLife ? null : group('前世', ['past.world', 'past.name', 'past.age', 'past.occupation', 'past.trigger']),
      !pastLife ? null : group('転生の場面', ['encounter.words'], [h('div', { class: 'field' }, h('label', { for: 'f-origin-who' }, '会った相手'), who)]),
      awakened ? group('力に目覚めた日', ['awakening']) : null,
      group('今の自分', ['present.race', 'present.appearance', 'present.age', 'present.standing']),
      group('この人を動かすもの', ['rival', 'dear', 'regret', 'goal']),
    ),
    here && ai.busy ? waiting('btn-stop-panel') : h('div', { class: 'origin-ai' },
      h('button', { type: 'button', class: 'btn', id: 'btn-origin-ai', disabled: aiBusy() || state.gm?.available === false, onclick: () => fillOrigin('panel') }, '空欄を考えてもらう'),
      h('p', { id: 'origin-note', class: here && ai.isError ? 'status error' : 'hint' }, (here && ai.message) || (state.gm?.available === false ? state.gm.reason
        : '書いてある欄はそのままで、空いている欄だけをAIが人物像と経緯に合わせて考えます。名前と人物像も、空いていれば考えます。'))),
  ];
}

/** 冒険に出たあとのキャラクターか。作成時の上限が外れ、作成時だけの項目は動かせなくなる。 */
export const isPlayed = () => checkAs(state.ch).phase === 'play';

/** 持ち物と記録の欄に渡す、登録票の側の値と操作。 */
const panelCtx = () => ({
  rules: state.rules, data: state.data, ch: state.ch, world: state.world, ui: state, jobKit: jobKit(),
  commit, renderPanel, twoStep, stepper, goPanel, note: setStatus,
});
const panelGear = () => gearPanel(panelCtx());
const panelRecords = () => recordsPanel(panelCtx());

/** 転生技能の呼び名。転生していない覚醒者では「覚醒スキル」。 */
export function specialWord() {
  const def = originDefOf(state.data, state.ch.origin);
  return def && canTakeSpecial(def) && !hasPastLife(def) ? '覚醒スキル' : '転生技能';
}

/** 引いた境遇に決めてある初期セット。 */
export const jobKit = () => state.ch.origin?.fate?.kit ?? null;

// ---------- 保存していないもの ----------

export const nameOf = (ch) => ch.name?.trim() || '名前なし';
/** 離れる前の窓に書く、これからすること（「ミレイを開く」）。 */
export const nextTo = (ch, verb) => (ch.name?.trim() ? `${ch.name.trim()}を${verb}` : verb);

/** 比べるための文。空の欄はないのと同じにし、計算で決まる所持金と保存した時刻は数えない。 */
const plain = (x) => (Array.isArray(x) ? x.map(plain) : x && typeof x === 'object'
  ? Object.fromEntries(Object.keys(x).filter((k) => x[k] !== undefined && x[k] !== '' && !(Array.isArray(x[k]) && !x[k].length) && k !== 'updatedAt' && k !== 'money').sort().map((k) => [k, plain(x[k])])) : x);
const textOf = (ch) => JSON.stringify(plain({ worldId: DEFAULT_WORLD, ...normalize(structuredClone(ch)) }));

/** まだ何も書いていない、新しい登録票か（世界と異変を選んだだけなら、書いたうちに入れない）。 */
export function isBlank(ch = state.ch) {
  if (ch.id) return false;
  const bare = (x) => textOf({ ...x, name: x.name?.trim(), concept: x.concept?.trim(), worldId: '', incident: '', rulesVersion: '' });
  return bare(ch) === bare(blankCharacter());
}

const savedOne = () => (state.ch.id ? state.library.find((c) => c.id === state.ch.id) : null);
/** 自分で直した分を数えるもと。 */
const baseOf = (saved) => state.base ?? saved;

/** 開いている登録票に、保存していないものがあるか。'new'：まだ一度も保存していない人　'edit'：保存した人の手直し　''：ない。 */
export function dirty() {
  const { ch } = state;
  if (!ch || state.isSample) return '';
  const saved = savedOne();
  if (saved) return isEdited(baseOf(saved)) || isRehomed(baseOf(saved)) ? 'edit' : '';
  return isBlank(ch) || (ch.id && !state.libraryReady) ? '' : 'new';
}

/** 使っていた世界がなくなって、自動で置き換えた人か。保存するまで冒険には出られないので、保存してもらう。 */
const isRehomed = (saved) => !!state.lostWorld && (saved.worldId ?? DEFAULT_WORLD) === state.lostWorld;
/** 離れると、書いたものが消えるか。自動で置き換えた世界だけなら、開き直せば同じになるので数えない。 */
const wouldLose = () => { const kind = dirty(); return kind === 'edit' ? isEdited(baseOf(savedOne())) : !!kind; };

/** 開いている登録票に、まだ保存していない手直しがあるか。saved は、開いたときに保存してあったもの（冒険から戻った分は、手直しに数えない）。 */
function isEdited(saved) {
  if (isRewritten(state.ch, state.recordEdit)) return true; // 冒険の記録を書き直している途中
  // なくなった世界や異変を、アプリが自動で置き換えた分も、手直しに数えない
  const same = isRehomed(saved) ? { worldId: state.ch.worldId, incident: state.ch.incident } : state.ch.incident || incidentsOf(state.world).some((x) => x.id === saved.incident) ? {} : { incident: state.ch.incident };
  return textOf(takeNews(state.ch, saved)) !== textOf(takeNews({ ...saved, ...same }, saved));
}

/** 保存せずに離れると消えるもの。新しい人は書いたもの全部、保存した人は手直しした分。 */
function lostOf() {
  const list = changesOf(state.ch, baseOf(savedOne()));
  return state.ch.id && list.length ? [`${list.join('、')}の手直し`.replace('の手直しの手直し', 'の手直し')] : list;
}

/** saved から ch までに変わった所を、短い文の列にする。saved がなければ、書いたもの全部。 */
function changesOf(ch, saved) {
  const old = normalize(structuredClone(saved ?? blankCharacter()));
  const differ = (a, b) => JSON.stringify(plain({ x: a })) !== JSON.stringify(plain({ x: b }));
  const count = (now, was) => now.filter((x) => !was.some((y) => !differ(x, y))).length + (saved ? was.filter((x) => !now.some((y) => y.id === x.id)).length : 0);
  const skills = (c) => Object.entries(c.skills).filter(([, p]) => p > 0).map(([id, p]) => ({ id, p }));
  const kind = (c, k) => c.traits.filter((e) => state.rules.traits.get(e.id)?.kind === k);
  const fields = ORIGIN_FIELDS.filter((f) => differ(getField(ch.origin, f.path), getField(old.origin, f.path))).length;
  const numbers = [['技能', count(skills(ch), skills(old)), '個'], ['特徴', count(kind(ch, 'advantage'), kind(old, 'advantage')), 'つ'], ['欠点', count(kind(ch, 'disadvantage'), kind(old, 'disadvantage')), 'つ'],
    [specialWord(), count(ch.reincarnation, old.reincarnation), 'つ']].filter(([, n]) => n).map(([label, n, unit]) => `${label}${n}${unit}`);
  const attrs = state.data.core.attributes.filter((a) => ch.attributes[a.id] !== old.attributes[a.id]).map((a) => `${a.name}${saved ? `${old.attributes[a.id]}→` : ''}${ch.attributes[a.id]}`);
  const list = [
    [differ(ch.name.trim(), old.name.trim()) && '名前', differ(ch.concept.trim(), old.concept.trim()) && '人物像'].filter(Boolean).join('と'),
    saved && ch.worldId !== old.worldId ? `世界（「${state.worldList.find((w) => w.id === ch.worldId)?.title ?? state.world.title}」に変えた）` : '',
    fields || differ(ch.origin.type, old.origin.type) || differ(ch.origin.fate, old.origin.fate) ? `経緯${fields ? `の${fields}つの欄` : ''}` : '',
    attrs.length ? `能力値（${attrs.join('、')}）` : '',
    numbers.join('、'),
    differ(ch.equipment, old.equipment) ? '持ち物' : '',
    (ch === state.ch && isRewritten(ch, state.recordEdit)) || differ(ch.chronicle, old.chronicle) ? '冒険の記録の手直し' : '',
  ].filter(Boolean);
  return list;
}

/** いまの登録票を離れてよいか。保存していないものがあれば、消えるものを見せて選んでもらう。next はこれからすること。 */
export async function leaveSheet(next) {
  if (!wouldLose()) return true;
  return askLeave({ name: state.ch.name.trim() ? `「${nameOf(state.ch)}」` : '名前のない登録票', lost: lostOf(), next, save: async () => (await save()) === 'saved' });
}

// ---------- 開く・保存する ----------

let loads = 0;
/**
 * 登録票に人を開く。
 *   chosen：その人を自分で選んで開いた（世界の選択もその人に合わせる）　chose：世界を先に決めてある　byHand：白紙から自分で書く
 *   base：手直しを数えるもと（省くと、いま保存してあるもの）　keep：同じ人の中身だけを入れ替える（見ている欄はそのまま）
 */
export async function loadCharacter(ch, { sample = false, start = null, chosen = false, chose = false, byHand = false, base = null, keep = false } = {}) {
  const mine = ++loads;
  stopAi(); // 前のキャラクターについてAIに頼んだものは、ここで止める
  const worldId = ch.worldId ?? DEFAULT_WORLD;
  if (state.world?.id !== worldId || state.lostWorld) await useWorld(worldId);
  if (mine !== loads) return; // 世界を読んでいる間に、別の人を開いた
  state.ch = normalize(structuredClone(ch));
  state.ch.worldId = state.world.id;
  keepIncident();
  const from = state.ch.id ? base ?? savedOne() : null;
  Object.assign(state, { isSample: sample, sampleText: sample ? textOf(state.ch) : '', start, step: null, savedAt: '', recordEdit: null, chose, byHand, base: from ? structuredClone(from) : null, ai: blankAi() });
  if (!keep) {
    Object.assign(state, { points: false, tab: 'origin', gearGroup: '', gearQuery: '', allKits: false });
    lists.resetFilters?.(); // 前の人を探していた言葉や分類を残さない
  }
  state.fate = blankFate();
  $('#f-name').value = state.ch.name;
  $('#f-concept').value = state.ch.concept;
  foldBasics();
  renderWorldField();
  renderFate();
  renderProposal();
  commit();
  renderGuide(true);
  if (chosen) chooseWorld(state.world.id);
  if (state.ch.id) markOpened(state.ch.id);
  sayLostWorld();
}

/** 冒険に出た人は、世界・名前・人物像を1行に畳んで、伸ばす欄を近くに置く。 */
function foldBasics() {
  $('#basics-line').hidden = !isPlayed();
  $('#basics').open = !isPlayed();
}

/** 白紙の登録票を開く。世界は、選んでいる世界（なければ、はじめの世界）。 */
export async function openBlank({ worldId = null, incident = '', start = null, chose = false, byHand = false } = {}) {
  await useWorld(worldId ?? chosenWorld() ?? DEFAULT_WORLD);
  state.lostWorld = null; // 選んでいた世界がなくなっていても、白紙なら知らせるほどのことはない
  await loadCharacter({ ...blankCharacter(), incident }, { start, chose, byHand });
}

/** いまの世界の、見本のキャラクターを開く。 */
export async function openSample() {
  const sample = await readSample(state.world?.id);
  if (!sample) { setStatus('見本を読み込めませんでした。少し待ってから、もう一度押してください。', true); return; }
  await loadCharacter(sample, { sample: true });
  showTop();
}
async function readSample(worldId) {
  const all = await listHeroes().catch(() => []);
  const { _sample, tale: _t, bond: _b, ...hero } = all.find((c) => c.worldId === worldId) ?? all[0] ?? {};
  return hero.worldId ? hero : null;
}

/** 保存した中でいちばん新しい人を開く。だれもいなければ「はじめ方」を出す。 */
export async function openFirst() {
  if (state.library.length) await loadCharacter(state.library[0]); else await openBlank({ start: {} });
}

/** 開いている登録票を保存する。'saved'：保存した　'failed'：できなかった　'opened'：やめて、別の端末で保存されているほうを開いた　''：やめた。 */
export async function save() {
  if (state.saving) return '';
  state.saving = true;
  renderSave();
  try {
    const was = state.ch.id ? (await state.store.characters.list()).find((c) => c.id === state.ch.id) : null;
    if (was) {
      await catchUp([was]);
      const pick = isMoved(was) ? await askOverwrite(was) : 'mine';
      if (pick !== 'mine') return pick === 'open' ? 'opened' : '';
    }
    finishEdit(state.ch, state);
    const { ch } = state;
    const saved = await state.store.characters.save(structuredClone(ch));
    ch.id = saved.id;
    if (was) replaced.add(`${was.id} ${was.updatedAt}`);
    // 一覧が届くのを待たずに、保存したことを画面に出す
    state.base = { ...structuredClone(ch), updatedAt: saved.updatedAt ?? new Date().toISOString() };
    state.library = [structuredClone(state.base), ...state.library.filter((c) => c.id !== saved.id)];
    state.isSample = false;
    state.start = null;
    state.lostWorld = null;
    state.points = false;
    state.savedAt = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    state.step = { now: 3, saved: true, open: 3 }; // 保存した人の紹介と「冒険に出る」を、そのまま見せておく
    markOpened(saved.id);
    commit();
    renderGuide(true);
    renderLibrary();
    const { errors } = evaluate();
    const where = state.store.kind === 'account' ? 'あなたのアカウントに' : 'この端末に';
    setStatus(errors.length ? `${where}保存しました。直す所が${errors.length}件あるので、まだ冒険には出られません：${errors.join('。')}` : `${where}保存しました。`, !!errors.length);
    return 'saved';
  } catch (e) {
    setStatus(`保存できませんでした：${e.message ?? e.code ?? e}`, true);
    return 'failed';
  } finally {
    state.saving = false;
    renderGuide(true);
  }
}

const replaced = new Set(); // この端末で上書きした、前の版（「id 時刻」）。保存のあとに遅れて届いても、新しいものと取り違えない

/** 保存先が、開いたときから変わっているか。冒険の結果が入っただけなら、数えない。 */
const isMoved = (saved) => !!state.base && textOf(takeNews(state.base, saved)) !== textOf(takeNews(saved, saved));

/**
 * 保存先が新しくなっていたら、画面に入れる。入れたものを返す（'other'：別の端末で直した分　'news'：冒険の結果　''：なし）。
 * 自分で直していなければ丸ごと入れ替える。直していれば、冒険から帰った分（持ち物・お金・成長ポイント・記録）だけを取り込み、書きかけは残す。
 */
async function catchUp(list) {
  const saved = state.ch?.id && list.find((c) => c.id === state.ch.id);
  if (!saved || replaced.has(`${saved.id} ${saved.updatedAt}`)) return '';
  state.base ??= structuredClone(saved);
  if (isMoved(saved) && !isEdited(state.base)) {
    await loadCharacter(saved, { base: saved, keep: true });
    return 'other';
  }
  if (!hasNews(state.ch, saved)) return '';
  const first = !isPlayed();
  state.base = takeNews(state.base, saved);
  state.ch = normalize(takeNews(state.ch, saved));
  if (first) foldBasics();
  // 冒険の前に考えてもらった配分は、もう当てはまらない
  stopAi();
  state.ai = blankAi();
  renderFate();
  renderProposal();
  commit();
  return 'news';
}

/** 自分でも別の端末でも直していたとき、どちらを残すかを選んでもらう。'mine'：こちらを保存してよい　'open'：保存されているほうを開いた　null：やめた。 */
async function askOverwrite(saved) {
  const pick = await askChoice({
    title: `「${nameOf(saved)}」は、別の端末で変更されています`,
    body: [`別の端末で変わった所：${changesOf(normalize(structuredClone(saved)), state.base).join('、')}`, `こちらで直した所：${changesOf(state.ch, state.base).join('、')}`, '選ばなかったほうの直しは、残りません。'],
    options: [{ id: 'mine', label: 'こちらで上書きする' }, { id: 'open', label: '保存されているほうを開く' }],
  });
  if (pick === 'open') { await loadCharacter(saved, { base: saved, keep: true }); setStatus(`保存されている「${nameOf(saved)}」を開きました。`); }
  return pick;
}

function syncJson() {
  const ta = $('#f-json');
  if (document.activeElement !== ta) ta.value = JSON.stringify(state.ch, null, 2);
}

// ---------- 起動 ----------

function readDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null'); } catch { return null; }
}

/** 準備ができるまでは押しても動かないので、薄くして、読み込み中だと分かるようにする。 */
function setLoading(on) {
  for (const el of [$('#view-create'), $('.toolbar.create-only'), $('.dock')]) { el.inert = on; el.classList.toggle('loading', on); }
  setStatus(on ? '登録票を読み込んでいます…' : '');
}

async function boot() {
  setLoading(true);
  try { await prepare(); } catch (e) {
    setLoading(false);
    setStatus(`登録票を読み込めませんでした。ページを読み込み直してください。（${e.message ?? e}）`, true);
    return;
  }
  setLoading(false);
  sayLostWorld();
  watchLibrary();
  // AIの準備は待たない。押されたときに readyGm が待つ
  createGm().then((gm) => { state.gm = gm; renderGuide(true); if (state.tab === 'origin') renderPanel(); });
}

/** ルールと世界と保存先を読み、書きかけか、保存した人か、「はじめ方」を開く。 */
async function prepare() {
  const { data, rules } = await loadRules();
  state.data = data;
  state.rules = rules;
  $('#rules-version').textContent = state.data.core.rulesVersion;
  state.store = await createStore();
  const [worlds, library] = await Promise.all([listWorlds({ shared: true }).catch(() => []), state.store.characters.list().catch(() => null)]);
  state.worldList = worlds;
  state.library = library ?? [];
  state.libraryReady = !!library;
  wire();
  const draft = readDraft();
  if (!draft?.ch) { await openFirst(); return; }
  const { chose = false, byHand = false } = draft;
  await loadCharacter(draft.ch, { base: draft.base, chose, byHand });
  if (state.ch.id && library && !wouldLose()) { await loadCharacter(savedOne()); return; }
  if (isBlank()) { if (library?.length) await openFirst(); else await openBlank({ worldId: chose ? state.ch.worldId : null, start: {}, chose }); return; }
  // 見本を開いたままにしていた人は、見本ではなく自分の人か「はじめ方」から始める
  if (draft.isSample && textOf(state.ch) === await readSample(state.ch.worldId).then(textOf, () => '')) await openFirst();
}

/** 欄とボタンに処理を付ける。 */
function wire() {
  $('#f-world').addEventListener('change', (e) => pickWorld(e.target.value));
  $('#f-incident').addEventListener('change', (e) => pickIncident(e.target.value));
  $('#f-name').addEventListener('input', (e) => { state.ch.name = e.target.value; commit({ panel: false }); });
  $('#f-concept').addEventListener('input', (e) => {
    state.ch.concept = e.target.value;
    if (state.ai.plan.error?.code === 'empty') { state.ai.plan.error = null; renderProposal(); }
    commit({ panel: false });
  });
  for (const t of tabs()) t.addEventListener('click', () => pickTab(t.dataset.tab));
  $('#tabs').addEventListener('keydown', moveTab);
  // 貼り付いたタブの高さ。中身の頭や、欄の絞り込みを、その下にそろえるのに使う
  new ResizeObserver(fitTabs).observe($('#tabs'));
  $('#btn-save').addEventListener('click', save);
  $('#btn-new').addEventListener('click', askNew);
  $('#btn-library').addEventListener('click', () => toggleLibrary());
  $('#btn-library-close').addEventListener('click', () => toggleLibrary(false));
  $('#btn-remove').addEventListener('click', () => askRemove(savedOne(), $('#btn-remove')));
  wireSave();
  wireGuide();
  $('#btn-copy').addEventListener('click', async () => {
    const ta = $('#f-json');
    ta.value = JSON.stringify(state.ch, null, 2);
    try { await navigator.clipboard.writeText(ta.value); setStatus('コピーしました。'); } catch { ta.select(); setStatus('選択した状態にしました。コピーしてください。'); }
  });
  $('#btn-import').addEventListener('click', readIn);
}

/** 書き出した文から、キャラクターを読み込む。 */
async function readIn() {
  let ch;
  try {
    ch = JSON.parse($('#f-json').value);
    if (!ch?.attributes) throw new Error('キャラクターの内容ではありません');
  } catch (e) {
    setStatus(`読み込めませんでした：${e instanceof SyntaxError ? '書き出した文を、欠けなく貼り付けてください。' : e.message}`, true);
    return;
  }
  if (!(await leaveSheet(nextTo(ch, '読み込む')))) return;
  await loadCharacter(ch);
  showTop(`「${nameOf(state.ch)}」を読み込みました。`);
}

/** 新しく作る。作り方を選んでから、書きかけがあれば確かめる。 */
async function askNew() {
  const how = await askChoice({
    title: '新しいキャラクターを作る',
    body: 'ガチャなら、生まれと力を引いてから作れます。白紙なら、すべて自分で決められます。',
    options: [{ id: 'gacha', label: '転生ガチャで作る', primary: true }, { id: 'blank', label: '白紙から作る' }],
  });
  if (how) await startCreate(how);
}

/** 保存先の一覧を見張る。保存や、冒険から戻った分が届いたら、画面に入れる。 */
function watchLibrary() {
  const { store } = state;
  $('#storage-note').textContent = store.kind === 'account'
    ? 'あなたのアカウントに保存しています。ほかの参加者からは見えません。'
    : 'この端末のブラウザにだけ保存しています。別の端末からは開けません。';
  store.characters.watch(
    async (list) => {
      state.library = list;
      state.libraryReady = true;
      const got = state.saving ? '' : await catchUp(list); // 保存の途中なら、保存のほうで確かめている
      if (got) setStatus(got === 'news' ? `「${nameOf(state.ch)}」の冒険の結果を取り込みました。` : `「${nameOf(state.ch)}」は別の端末で直してあったので、新しいほうに入れ替えました。`);
      renderSave();
      renderLibrary();
    },
    (st) => {
      if (st.error) setStatus('保存したキャラクターの一覧を読み込めませんでした。', true);
      else if (st.stale && !state.library.length) $('#library').replaceChildren(h('p', { class: 'empty' }, '保存先にまだつながりません。しばらくすると表示されます。'));
    },
  );
}

/** 世界の一覧を読み直す。選んでいる世界が手直しされていたら中身も入れ替え、消されていたら知らせる。 */
async function refreshWorlds() {
  let list;
  try { list = await listWorlds({ shared: true, strict: true }); } catch {
    setStatus('自作の世界の一覧を読み込めませんでした。少し待ってから、この画面を開き直してください。', true);
    return;
  }
  // 卓の世界は、一覧を読めなかっただけかもしれないので、選んでいるものは残す
  const old = state.world?.source === 'shared' && !list.some((w) => w.id === state.world.id) ? state.worldList.find((w) => w.id === state.world.id) : null;
  state.worldList = old ? [...list, old] : list;
  const now = state.worldList.find((w) => w.id === state.ch.worldId);
  if (now?.id === state.world?.id && (now?.updatedAt ?? '') === (state.world?.updatedAt ?? '')) renderWorldField();
  else await applyWorld(state.ch.worldId);
}

// ---------- ほかの画面との受け渡し ----------

/** 登録票の画面を開いたとき。ほかの画面で保存した世界が、ページを読み直さなくても選べるようにする。 */
export async function showCreate() {
  await booted;
  if (!state.ch) return;
  if (state.table && !state.table.open()) leaveTable();
  await refreshWorlds();
  countScenarios();
  refreshTrips();
  renderLibrary();
  // まだ世界を決めておらず、何も書いていなければ、ほかの画面で選んだ世界に合わせる。引いた運命や、AIの仕事は残す
  const want = chosenWorld();
  if (!state.chose && isBlank() && !aiBusy() && !state.fate.draw && want && want !== state.ch.worldId && state.worldList.some((w) => w.id === want)) await applyWorld(want);
}

/** 卓に加わる人を作るのをやめる（戻った、卓を離れた、ほかの世界の人を作り始めた）。 */
function leaveTable() {
  state.table = null;
  $('#back-table')?.remove();
  renderSummary();
  renderGuide(true);
}
/** いま開いている人が、来たときの卓の世界の人か。 */
export const joining = () => (state.table && state.ch.worldId === state.table.worldId ? state.table : null);
/** 卓に戻り、いま保存した人を選んだ状態にする。 */
export function joinTable() {
  const { back } = state.table;
  leaveTable();
  back(state.ch.id);
}

/** この世界で遊ぶ人を、新しく作り始める。table は、卓から来たとき { title, open(), back(id) }。 */
export async function createFor(world, table = null) {
  await booted;
  await refreshWorlds();
  if (table) { state.table = { ...table, worldId: world.id }; renderSummary(); }
  if (!(await leaveSheet('新しく作る'))) return;
  if (state.table && state.table.worldId !== world.id) leaveTable();
  // 卓の世界なら、そこで起きている異変に関わる人として作り始める
  await openBlank({ worldId: world.id, incident: world.activeIncidents?.[0]?.id ?? '', start: { world: world.title }, chose: true });
  chooseWorld(world.id);
  showTop();
}

/** 新しい人を作り始める。how は 'gacha'（転生ガチャ）か 'blank'（白紙）。 */
export async function startCreate(how) {
  await booted;
  if (!(await leaveSheet('新しく作る'))) return;
  toggleLibrary(false);
  await openBlank({ byHand: how === 'blank' });
  if (how === 'gacha') await toggleFate(true); else showNameFields();
}

/** 開いている登録票に、離れると消える変更があれば { id, name }。なければ null。id が null なら、まだ一度も保存していない人。 */
export function unsavedSheet() {
  const kind = wouldLose() && dirty();
  return kind ? { id: kind === 'edit' ? state.ch.id : null, name: nameOf(state.ch) } : null;
}

/** ほかの画面から、開いている登録票を保存する。{ id, end } を返す（end は save と同じ）。 */
export async function saveSheet() {
  await booted;
  const end = await save();
  return { id: state.ch.id, end };
}

/** そのキャラクターの登録票を開く。tab は見せたい欄（省くと、nextTab で決める）。開けたら true。 */
export async function openCharacter(id, { tab = null } = {}) {
  await booted;
  const list = await state.store.characters.list().catch(() => state.library);
  const ch = list.find((c) => c.id === id);
  if (!ch) { setStatus('そのキャラクターは見つかりません。削除したのかもしれません。', true); return false; }
  state.library = list;
  if (state.ch.id === id) { await catchUp(list); lists.resetFilters?.(); } else {
    if (!(await leaveSheet(nextTo(ch, '開く')))) return false;
    await loadCharacter(ch, { chosen: true });
  }
  if (state.fate.open) await toggleFate(false);
  toggleLibrary(false);
  const left = pointBreakdown(state.rules, state.ch).unspent;
  state.points = left > 0;
  const to = tab ?? nextTab();
  goPanel({ tab: to });
  if (to === 'origin') showTop();
  if (state.lostWorld) sayLostWorld(); else setStatus(`「${nameOf(state.ch)}」を開きました。`);
  return true;
}

export const booted = boot();
