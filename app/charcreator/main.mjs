// 転生者登録票（キャラクター作成画面）。
// 数値はすべて engine/points.mjs で計算し、保存とAI呼び出しは app/adapters を通す。
import { validateCharacter, checkAs, skillValue, derivedValues, skillDef, traitCost, buildRules, hasPastLife, canTakeSpecial, effectiveDifficulty, targetsOf, detailText } from '../../engine/points.mjs';
import { ledger, coins, kitsFor, takeKit, isAutoGear, relicItem, gearFacts, silverNote } from '../../engine/gear.mjs';
import { hasNews, takeNews } from '../../engine/chronicle.mjs';
import { draftOf } from '../chronicle.mjs';
import { gearPanel, gearLine } from './gear.mjs';
import { recordsPanel } from './records.mjs';
import { worldExtension } from '../../engine/validate.mjs';
import { incidentsOf, withIncidents } from '../../engine/incident.mjs';
import { listWorlds, getWorld, characterGacha } from '../catalog.mjs';
import { blankFate, fatePanel, fateResult, refitFate } from './fate.mjs';
import { looksModern } from '../../engine/fate.mjs';
import { setBackdrop } from '../hero.mjs';
import { thumbImg, ORIGIN_ART, MODERN_ORIGIN_ART, PAGE_ART } from '../art.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore } from '../adapters/store.mjs';
import { createGm, readyGm } from '../adapters/gm.mjs';
import { ensureSeen, waitLine } from '../dom.mjs';
import { buildSuggestPrompt, sanitizeProposal, capSkills, makePastKnowledgeSkill, PAST_KNOWLEDGE_SKILL_ID,
  ORIGIN_FIELDS, blankOrigin, fateLines, getField, setField, buildOriginPrompt, mergeOrigin, allowedOrigins, originDefOf, fieldLabel } from './suggest.mjs';

const DEFAULT_WORLD = 'astra';

const DRAFT_KEY = 'isekai-trpg.draft';
const SAMPLE_URL = new URL('../../docs/examples/character-sample.json', import.meta.url);
const POINT_STEPS = [0, 1, 2, 4, 8, 12, 16, 20, 24];
const ATTR_NAME = { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' };
const DIFF_NAME = { easy: '易', average: '普', hard: '難' };

const $ = (sel) => document.querySelector(sel);

/** 安全にDOMを組み立てる小さな関数。文字列の子は textContent になる。 */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const state = {
  data: null,
  rules: null,
  store: null,
  gm: null,
  ch: null,
  isSample: false,
  tab: 'origin',
  world: null,
  worldList: [],
  originAi: { busy: false, ctl: null, message: '', isError: false },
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
  ai: { busy: false, ctl: null, result: null, error: null },
  armed: null, // 二段階確認中のボタン
};

// ---------- キャラクターの雛形と補助 ----------

function blankCharacter() {
  const core = state.data.core;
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
const sceneWorld = () => withIncidents(state.world, state.ch?.incident ? [state.ch.incident] : []);
/** その世界にない異変は、決めていないことにする。 */
function keepIncident() {
  if (!incidentsOf(state.world).some((x) => x.id === state.ch.incident)) state.ch.incident = '';
}

/** 世界を切り替え、その世界のルール（追加・制限）で作り直す。 */
async function applyWorld(id) {
  let world = await getWorld(id).catch(() => null);
  state.lostWorld = world ? null : id; // なくなっていて、自動で置き換えた世界
  if (!world) {
    world = await getWorld(DEFAULT_WORLD);
    if (id !== DEFAULT_WORLD) setStatus(`選んでいた世界が見つからないので、「${world.title}」に変えました。`, true);
  }
  state.world = world;
  state.rules = buildRules(state.data, worldExtension(world));
  state.ch.worldId = world.id;
  keepIncident();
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

const fateEnv = () => ({ template: state.fateTemplate, data: state.data, rules: state.rules, world: sceneWorld() });

function renderFate() {
  const sec = $('#fate-sec');
  const f = state.fate;
  sec.hidden = !f.open;
  paintBackdrop();
  $('#btn-fate').setAttribute('aria-expanded', String(f.open));
  if (!f.open || !state.fateTemplate) return;
  const focused = document.activeElement?.closest('#fate-sec') ? document.activeElement.id : '';
  // 書きかけの登録票を消すときだけ、もう一度確かめる
  const safe = state.isSample || isPristine(state.ch);
  const make = h('button', { type: 'button', class: 'btn primary', id: 'fate-new' }, 'この運命で新しく作る');
  make.addEventListener('click', () => { if (safe) applyFate(true); else twoStep('fate-new', make, 'この運命で新しく作る', '今の登録票を消して作る', () => applyFate(true)); });
  const actions = h('div', { class: 'row-actions fate-go' }, make,
    safe || isPlayed() ? null : h('button', { type: 'button', class: 'btn', id: 'fate-merge', onclick: () => applyFate(false) }, '今の登録票に写す'),
    h('span', { class: 'hint' }, safe ? '白紙の登録票に、引いた運命と選んだチートを写します。' : isPlayed() ? 'いま開いているキャラクターはもう冒険に出ているので、運命は写せません。新しい人として作ります。' : '「写す」は、書いてある欄をそのまま残します。保存していない登録票は、新しく作ると消えます。'));
  sec.replaceChildren(...fatePanel(f, fateEnv(), { render: renderFate, actions }).filter(Boolean));
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

async function toggleFate(open = !state.fate.open) {
  state.fate.open = open;
  try { state.fateTemplate ??= await characterGacha(); } catch { state.fate.open = false; setStatus('転生ガチャの抽選表を読み込めませんでした。', true); }
  renderFate();
  if (state.fate.open) { $('#fate-sec').scrollIntoView({ block: 'start' }); $('#fate-seed')?.focus({ preventScroll: true }); }
}

/** まだ何も書かれていない登録票か。 */
const isPristine = (ch) => !ch.name.trim() && !ch.concept.trim() && !ch.traits.length && !ch.reincarnation.length && !Object.keys(ch.skills).length && !ch.origin?.type;

/** 引いた運命を登録票に写す。書いてある欄は変えず、前に写した運命の分だけを入れ替える。 */
function applyFate(fresh) {
  if (!fresh && isPlayed()) return;
  const r = fateResult(state.fate, fateEnv());
  if (fresh) loadCharacter(blankCharacter());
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
  renderFate();
  commit();
  setStatus(`「${r.method.name}／${r.race.name}／${r.job.name}」の運命を登録票に写しました。${added.length ? `必要な「${added.join('、')}」も加えました。` : ''}${state.gm?.available ? '次は「名前と経緯をAIに考えてもらう」、その次は「配分案を作る」。' : ''}`);
  $('#status').scrollIntoView({ block: 'start' });
}

function clearFate() {
  delete state.ch.origin.fate;
  commit();
}

function renderWorldField() {
  paintBackdrop();
  const sel = $('#f-world');
  if (!sel) return;
  sel.replaceChildren(...state.worldList.map((w) => h('option', { value: w.id, selected: w.id === state.ch.worldId }, `${w.title}${{ mine: '（自作）', shared: '（卓の世界）' }[w.source] ?? ''}`)));
  const w = state.world;
  const re = w?.reincarnation ?? {};
  const types = allowedOrigins(state.data, w).map((o) => o.name).join('・');
  $('#world-hint').textContent = w ? `${w.genre}。${re.arrivals === false ? '転生者の来ない世界。' : re.fromWorlds ? `${String(re.fromWorlds).startsWith('転生者') ? '' : '転生者は'}${re.fromWorlds}` : ''} 選べる型：${types}` : '';
  const list = incidentsOf(w);
  $('#incident-field').hidden = !list.length;
  $('#f-incident').replaceChildren(h('option', { value: '' }, '決めない（どの異変のシナリオでも）'), ...list.map((x) => h('option', { value: x.id, selected: x.id === state.ch.incident }, x.name)));
  $('#incident-hint').textContent = list.find((x) => x.id === state.ch.incident)?.summary ?? 'この世界で起こる出来事です。選ぶと、転生ガチャとAIの案がそれに合わせた内容になります。別の異変のシナリオでも使えます。';
}

function evaluate() {
  const ch = state.ch;
  ch.money = ledger(state.rules, ch).money;
  const result = validateCharacter(state.rules, ch, checkAs(ch));
  if (ch.money < 0) result.errors.push(`持ち物の代金が、所持金より${coins(state.world, -ch.money)}多くなっています`);
  for (const e of ch.equipment) {
    const def = state.rules.equipment.get(e.id);
    if (def?.minSt && e.equipped && ch.attributes.st < def.minSt) {
      result.warnings.push(def.kind === 'armor' ? `${def.name}は筋力${def.minSt}以上が必要です（現在${ch.attributes.st}）` : `${def.name}を扱うには筋力が${def.minSt - ch.attributes.st}足りないので、命中が下がります`);
    }
    if (def?.skill && e.equipped && skillValue(state.rules, ch, def.skill) === null) {
      result.warnings.push(`${def.name}は、技能「${skillDef(state.rules, ch, def.skill)?.name}」を習得しないと扱えません`);
    }
  }
  if (ch.pointsDebt) result.warnings.push(`呪いが解けて消えた欠点の分のポイントを、あと${ch.pointsDebt}返します。次にもらう成長ポイントが、先にそこへ回ります`);
  if (!ch.name.trim()) result.warnings.push('名前が未記入です');
  if (!ch.origin?.type) result.warnings.push('転生の経緯（転生の型）が未選択です');
  result.ok = result.errors.length === 0;
  return result;
}

let draftTimer = null;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ch: state.ch, isSample: state.isSample })); } catch { /* 下書きは任意 */ }
  }, 400);
}

/** 状態を変えたら必ずこれを呼ぶ。集計と現在のタブを描き直す。 */
function commit({ panel = true } = {}) {
  saveDraft();
  renderSummary();
  if (panel) renderPanel();
  renderBadges();
  syncJson();
}

function setStatus(text, isError = false) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('error', isError);
  // 画面を下へ送っていると上の欄は見えないので、そのときは画面の下にも出す
  if (!$('#view-create').hidden) ensureSeen(el, isError);
}

/** 押すと「本当に〜」に変わり、4秒以内にもう一度押すと実行するボタン。 */
function twoStep(key, btn, label, confirmLabel, action) {
  if (state.armed?.key === key) {
    clearTimeout(state.armed.timer);
    state.armed = null;
    action();
    return;
  }
  if (state.armed) { clearTimeout(state.armed.timer); state.armed.reset(); }
  btn.textContent = confirmLabel;
  btn.classList.add('danger');
  const reset = () => { btn.textContent = label; btn.classList.remove('danger'); };
  state.armed = { key, reset, timer: setTimeout(() => { reset(); state.armed = null; }, 4000) };
}

// ---------- 集計欄 ----------

function renderSummary() {
  const r = evaluate();
  const b = r.breakdown;
  const d = r.derived;
  const c = state.data.core.creation;
  const pct = Math.min(100, Math.round((b.spent / Math.max(1, b.total)) * 100));
  const over = b.unspent < 0;

  const top = Object.entries(r.skillValues)
    .filter(([, v]) => v !== null)
    .sort((a, b2) => b2[1] - a[1])
    .slice(0, 6)
    .map(([id, v]) => h('li', {}, h('span', {}, skillDef(state.rules, state.ch, id)?.name ?? id), h('span', { class: 'num' }, v)));

  const issues = [
    ...r.errors.map((e) => h('li', { class: 'error' }, e)),
    ...r.warnings.map((w) => h('li', { class: 'warn' }, w)),
  ];
  if (!issues.length) issues.push(h('li', { class: 'ok' }, '作成ルール上の問題はありません'));

  const overCap = isPlayed() ? [] : Object.entries(r.skillValues).filter(([, v]) => v !== null && v > c.skillValueCap);
  const row = (label, n, note) => h('tr', {}, h('td', {}, label, note ? h('span', { class: 'meta' }, ` ${note}`) : null), h('td', { class: 'n' }, n));
  const aside = $('#summary');
  const at = state.ch.attributes;
  const type = originDefOf(state.data, state.ch.origin);
  const played = isPlayed();
  aside.replaceChildren(
    h('div', { class: 'sec' },
      h('h2', {}, state.ch.name || '名前なし'),
      h('p', { class: 'who-line' }, [type?.name, state.world?.title].filter(Boolean).join(' ／ ')),
      h('div', { class: 'meter' },
        h('div', { class: 'big' }, h('span', {}, '残りポイント'), h('strong', { class: over ? 'over num' : 'num' }, b.unspent)),
        h('div', { class: 'bar' }, h('span', { class: over ? 'over' : '', style: `width:${pct}%` })),
        h('div', { class: 'points-total' },
          h('label', { for: 'f-total' }, played ? '成長を含むポイント' : '初期ポイント'),
          h('input', { id: 'f-total', type: 'number', min: 50, max: 500, step: 5, value: state.ch.pointsTotal, class: 'num' }),
        ),
      ),
      h('ul', { class: 'issues', 'aria-label': '確認事項' }, issues),
      overCap.length ? h('button', { class: 'btn small', type: 'button', id: 'btn-cap', onclick: fixOverCap }, `上限を超えた技能を${c.skillValueCap}以内に下げる`) : null,
    ),
    h('div', { class: 'sec' },
      h('dl', { class: 'stats main-stats' }, [['筋力', at.st], ['敏捷', at.dx], ['知力', at.iq], ['体力', at.ht]].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', { class: 'num' }, v)))),
      h('dl', { class: 'stats' }, [['HP', d.hp], ['MP', d.mp], ['意志', d.will], ['知覚', d.per], ['速度', d.speed], ['回避', d.dodge], ['ダメージ', fmtSigned(d.str_bonus), '近くの武器で与えるダメージに足す数'], ['印象', fmtSigned(d.reaction), '人づきあいの判定（説得・交渉・威圧など）に足す数']]
        .map(([k, v, title]) => h('div', title ? { title } : {}, h('dt', {}, k), h('dd', { class: 'num' }, v)))),
    ),
    h('div', { class: 'sec' },
      h('h3', {}, '得意な技能'),
      top.length ? h('ul', { class: 'top-skills' }, top) : h('p', { class: 'hint' }, 'まだ技能を取っていません'),
    ),
    h('div', { class: 'sec' },
      h('h3', {}, 'ポイントの内訳'),
      h('table', { class: 'bd' },
        h('tbody', {},
          row('能力値', b.attrs),
          row('派生値', b.derived),
          row('技能', b.skills),
          row('有利な特徴', b.advantages),
          row('欠点', b.disadvantages, `（上限 ${c.disadvantageLimit}）`),
          row('転生技能', b.reincarnation, `（上限 ${c.reincarnationLimit}）`),
          h('tr', { class: 'total' }, h('td', {}, '使用 ／ 合計'), h('td', { class: 'n' }, `${b.spent} / ${b.total}`)),
        ),
      ),
    ),
  );
  $('#f-total').addEventListener('change', (e) => {
    const v = Math.max(50, Math.min(500, Math.round(Number(e.target.value) || c.startingPoints)));
    state.ch.pointsTotal = v;
    commit({ panel: false });
  });

  $('#dock-points').textContent = b.unspent;
  $('#dock-points').style.color = over ? 'var(--bad)' : '';
  $('#dock-issues').textContent = r.errors.length ? `問題 ${r.errors.length}件` : '問題なし';
}

const fmtSigned = (v) => (v > 0 ? `+${v}` : String(v));

function fixOverCap() {
  const adjusted = capSkills(state.rules, state.ch, state.data.core.creation.skillValueCap);
  commit();
  if (adjusted.length) {
    setStatus(`下げた技能：${adjusted.map((a) => `${skillDef(state.rules, state.ch, a.id)?.name ?? a.id} ${a.from}→${a.to}pt`).join('、')}。浮いたポイントは他に使えます。`);
  }
}

function renderBadges() {
  const ch = state.ch;
  const n = Object.values(ch.skills).filter((p) => p > 0).length;
  $('#badge-skills').textContent = n ? n : '';
  $('#badge-traits').textContent = ch.traits.length ? ch.traits.length : '';
  $('#badge-reinc').textContent = ch.reincarnation.length ? ch.reincarnation.length : '';
  $('#badge-records').textContent = ch.chronicle?.length || '';
  $('#tab-records').hidden = !ch.chronicle?.length;
}

// ---------- タブ ----------

function renderPanel() {
  if (state.tab === 'records' && !state.ch.chronicle?.length) state.tab = 'origin';
  for (const t of document.querySelectorAll('.tab')) t.setAttribute('aria-selected', String(t.dataset.tab === state.tab));
  $('#panel').setAttribute('aria-labelledby', `tab-${state.tab}`);
  const fn = { origin: panelOrigin, attrs: panelAttrs, skills: panelSkills, traits: panelTraits, reinc: panelReinc, gear: panelGear, records: panelRecords }[state.tab];
  $('#panel').replaceChildren(...fn().filter((n) => n !== null && n !== undefined && n !== false));
}

/** ほかのタブの中身へ移る。移った先の先頭が見える位置まで動かす。 */
function goPanel(change) {
  Object.assign(state, change);
  renderPanel();
  $('#panel').scrollIntoView({ block: 'start' });
}

function stepper(id, value, min, max, onChange, label) {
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
      thumbImg((modern && MODERN_ORIGIN_ART[o.id]) || ORIGIN_ART[o.id]),
      h('span', { class: 'origin-name' }, radio, o.name, likely.includes(o.id) ? h('span', { class: 'pill good' }, 'この異変でよくある型') : null),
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
      return h('button', { type: 'button', class: `filter${owned ? ' owned-chip' : ''}`, title: owned ? '取得済み' : `${tab === 'reinc' ? '転生技能' : '特徴・欠点'}のタブで取れます`,
        onclick: () => goPanel(tab === 'traits' ? { tab, traitKind: def.kind, traitGroup: 'all', traitQuery: def.name } : { tab, reincGroup: 'all', reincQuery: def.name }) }, `${owned ? '✓ ' : ''}${def?.name ?? id}`);
    });
    const skillChips = (fate?.skills ?? []).map((id) => state.rules.skills.get(id)).filter(Boolean).map((s) => h('button', { type: 'button', class: `filter${ch.skills[s.id] ? ' owned-chip' : ''}`, title: '技能のタブで取れます',
      onclick: () => goPanel({ tab: 'skills', skillTag: 'all', ownedOnly: false, skillQuery: s.name }) }, `${ch.skills[s.id] ? '✓ ' : ''}${s.name}`));
    suggestion = [
      h('div', { class: 'filters' }, h('span', { class: 'hint' }, `${fate ? 'この運命' : 'この型'}によくある特徴（取るかは自由）：`), chips),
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

  const ai = state.originAi;
  const aiBtn = h('button', { type: 'button', class: 'btn', id: 'btn-origin-ai', disabled: ai.busy, onclick: fillOrigin },
    ai.busy ? '考えています…' : '空欄をAIに考えてもらう');
  const aiStop = ai.busy ? h('button', { type: 'button', class: 'btn', onclick: () => ai.ctl?.abort() }, '中止') : null;

  return [
    fate ? h('div', { class: 'fate-note' },
      h('div', {}, h('b', {}, `引いた運命「${fate.seed}」`), h('ul', { class: 'plain' }, fateLines(fate).map((l) => h('li', {}, l)))),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn small primary', id: 'btn-fate-ai', disabled: state.originAi.busy, onclick: fillOrigin }, state.originAi.busy ? '考えています…' : '名前と経緯をAIに考えてもらう'),
        h('button', { type: 'button', class: 'btn small', onclick: clearFate }, '運命を外す'))) : null,
    h('p', { class: 'hint' }, 'あなたがどうやってこの世界に来たのか。ポイントには影響しませんが、GMはこの経緯を物語のきっかけに使います。'),
    h('h3', {}, '転生の型'),
    h('div', { class: 'origin-types', role: 'radiogroup', 'aria-label': '転生の型' }, types),
    ...(suggestion ?? []),
    !canTakeSpecial(def) ? h('p', { class: 'reinc-banner' }, '現地人はこの世界の生まれなので、前世や転生の場面の欄はありません。転生技能は取れず、代わりに特徴「土地の者」（この世界の地理・法と慣習・礼儀作法・情報収集+2、住人への反応+1）が自動で付きます。') : null,
    awakened ? h('p', { class: 'reinc-banner' }, '覚醒者はこの世界の生まれで、前世はありません。代わりに、転生技能を「覚醒スキル」として取れます（「前世の知識」だけは取れません）。') : null,
    h('div', { class: 'origin-grid' },
      !pastLife ? null : group('前世', ['past.world', 'past.name', 'past.age', 'past.occupation', 'past.trigger']),
      !pastLife ? null : group('転生の場面', ['encounter.words'], [h('div', { class: 'field' }, h('label', { for: 'f-origin-who' }, '会った相手'), who)]),
      awakened ? group('力に目覚めた日', ['awakening']) : null,
      group('今の自分', ['present.race', 'present.appearance', 'present.age', 'present.standing']),
      group(pastLife ? '心残りと目的' : '心残りと目的（これまでの人生で）', ['regret', 'goal']),
    ),
    h('div', { class: 'row-actions' }, aiBtn, aiStop),
    ai.busy ? waitLine(ai.since) : h('p', { id: 'origin-note', class: `hint${ai.isError ? ' status error' : ''}` }, ai.message || (state.gm && !state.gm.available ? state.gm.reason
      : '書いた欄はそのまま残し、空いている欄だけを人物像と経緯に合わせて埋めます。名前と人物像も、空いていれば考えます。')),
  ];
}

async function fillOrigin() {
  if (state.originAi.busy) return;
  const ctl = new AbortController();
  const ch = state.ch;
  state.originAi = { busy: true, since: Date.now(), ctl, message: '', isError: false };
  renderPanel();
  let done;
  try {
    const gm = state.gm = await readyGm(ctl.signal);
    const prompt = buildOriginPrompt(state.data, sceneWorld(), { name: ch.name, concept: $('#f-concept').value.trim(), origin: ch.origin });
    const raw = await gm.json(prompt, { tier: 'default', signal: ctl.signal });
    if (state.ch !== ch) return; // 待っている間に、別のキャラクターを開いた
    const filled = mergeOrigin(state.data, state.world, ch.origin, raw);
    for (const [key, id, label, max] of [['concept', '#f-concept', '人物像', 300], ['name', '#f-name', '名前', 40]]) {
      if (ch[key].trim() || typeof raw?.[key] !== 'string' || !raw[key].trim()) continue;
      ch[key] = $(id).value = raw[key].trim().slice(0, max);
      filled.unshift(label);
    }
    done = { isError: false, message: filled.length ? `埋めた欄：${filled.join('、')}。自由に書き換えてください。` : '埋める欄がありませんでした。書き直したい欄は、空にしてから押してください。' };
  } catch (e) {
    if (state.ch !== ch) return;
    done = { isError: !ctl.signal.aborted, message: aiErrorText(e) };
  }
  state.originAi = { busy: false, ctl: null, ...done };
  commit();
  ensureSeen($('#origin-note'), done.isError, done.message);
}

/** AIに頼んで失敗したときの文。code があるのは app/adapters/gm.mjs からのもので、そのまま出せる。 */
const aiErrorText = (e) => (typeof e?.code === 'string' && e.message ? e.message : '返ってきた内容を読み取れませんでした。もう一度押してください。');

function panelAttrs() {
  const core = state.data.core;
  const c = core.creation;
  const ch = state.ch;
  const d = derivedValues(state.rules, ch);
  const attrs = core.attributes.map((a) => {
    const v = ch.attributes[a.id];
    const cost = (v - a.base) * a.costPerLevel;
    return h('div', { class: 'stat' },
      h('span', { class: 'name' }, a.name),
      stepper(`v-${a.id}`, v, Math.min(v, c.attributeMin), isPlayed() ? 20 : c.attributeMax, (nv) => { ch.attributes[a.id] = nv; commit(); }, a.name),
      h('span', { class: 'sub' }, `1点 ${a.costPerLevel}pt ／ 現在 `, h('span', { class: 'num' }, fmtSigned(cost)), 'pt'),
    );
  });
  const buyable = core.derived.filter((x) => x.costPerLevel > 0).map((x) => {
    const v = ch.derivedBought[x.id] ?? 0;
    return h('div', { class: 'stat' },
      h('span', { class: 'name' }, `${x.name} `, h('span', { class: 'meta num' }, `= ${d[x.id]}`)),
      stepper(`v-d-${x.id}`, v, x.minBought, x.maxBought, (nv) => { ch.derivedBought[x.id] = nv; commit(); }, `${x.name}の購入数`),
      h('span', { class: 'sub' }, `1点 ${x.costPerLevel}pt（${fmtSigned(x.minBought)}〜${fmtSigned(x.maxBought)}）`),
    );
  });
  return [
    h('p', { class: 'hint' }, isPlayed() ? '基準は10。成長ポイントで伸ばせます。' : `基準は10。作成時は${c.attributeMin}〜${c.attributeMax}の範囲で、10より下げるとポイントが戻ります。`),
    h('div', { class: 'stat-grid' }, attrs),
    h('h3', {}, '派生値の追加購入'),
    h('p', { class: 'hint' }, 'HP・MPは能力値から決まる値に上乗せします。意志・知覚は知力が基準で、下げることもできます。'),
    h('div', { class: 'stat-grid' }, buyable),
  ];
}

function hasTrait(id) {
  return state.ch.traits.some((t) => t.id === id) || state.ch.reincarnation.some((t) => t.id === id);
}

function panelSkills() {
  const tags = state.data.skills.tags;
  const ch = state.ch;
  const d = derivedValues(state.rules, ch);
  const q = state.skillQuery.trim();
  const all = [...ch.customSkills, ...state.rules.skills.values()];
  const shown = all.filter((s) => {
    if (state.skillTag !== 'all' && !(s.tags ?? []).includes(state.skillTag)) return false;
    if (state.ownedOnly && !(ch.skills[s.id] > 0)) return false;
    if (q && !(s.name.includes(q) || s.description?.includes(q) || s.id.includes(q))) return false;
    return true;
  });

  const filterBtns = [['all', 'すべて'], ...Object.entries(tags)].map(([id, name]) =>
    h('button', { type: 'button', class: 'filter', 'aria-pressed': String(state.skillTag === id), onclick: () => { state.skillTag = id; renderPanel(); } }, name));

  const search = h('input', { class: 'inline-input', id: 'f-skill-q', type: 'search', placeholder: '技能を探す', value: state.skillQuery });
  search.addEventListener('input', () => { state.skillQuery = search.value; renderSkillList(); });
  const owned = h('input', { type: 'checkbox', id: 'f-owned', checked: state.ownedOnly });
  owned.addEventListener('change', () => { state.ownedOnly = owned.checked; renderSkillList(); });

  const listEl = h('div', { class: 'list', id: 'skill-list' });
  const renderSkillList = () => {
    const qq = state.skillQuery.trim();
    const rows = all.filter((s) => {
      if (state.skillTag !== 'all' && !(s.tags ?? []).includes(state.skillTag)) return false;
      if (state.ownedOnly && !(ch.skills[s.id] > 0)) return false;
      if (qq && !(s.name.includes(qq) || s.description?.includes(qq) || s.id.includes(qq))) return false;
      return true;
    }).map((s) => skillRow(s, d));
    listEl.replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty' }, '条件に合う技能はありません')]));
  };
  listEl.replaceChildren(...(shown.length ? shown.map((s) => skillRow(s, d)) : [h('p', { class: 'empty' }, '条件に合う技能はありません')]));
  return [
    h('p', { class: 'hint' }, `技能の右の欄で使うポイントを選ぶと、習得できます。1・2・4pt、以降4ptごとに技能値が上がります。${isPlayed() ? '' : `作成時の技能値は${state.data.core.creation.skillValueCap}までです。`}灰色の数字は、習得しないまま使ったときの値です。「未習得」の技能は、習得するまで使えません。`),
    unlockBanner(),
    h('div', { class: 'filters' }, filterBtns),
    h('div', { class: 'filters' }, search, h('label', { class: 'toggle', for: 'f-owned' }, owned, '習得済みのみ')),
    listEl,
  ];
}

/** 見ている分類に、前提の特徴がなくて習得できない技能があるとき。その場で特徴を付けられるようにする。 */
function unlockBanner() {
  if (state.skillTag === 'all') return null;
  const need = [...state.rules.skills.values()].find((s) => s.requires && (s.tags ?? []).includes(state.skillTag) && !hasTrait(s.requires))?.requires;
  const def = need ? state.rules.traits.get(need) : null;
  if (!def) return null;
  return h('div', { class: 'reinc-banner unlock' }, h('span', {}, `ここには、特徴「${def.name}」を付けると習得できる技能があります。`), addNeedButton(def, 'btn-unlock'));
}

/** 前提になっている特徴を、その場で付けるボタン。 */
function addNeedButton(def, id) {
  const cost = traitCost(def, { level: def.minLevel ?? 1, option: def.options?.[0]?.id });
  return h('button', { type: 'button', class: 'btn small primary', id, onclick: () => { addTrait(def, 'traits'); commit(); } }, `「${def.name}」を付ける（${cost}pt）`);
}

/** その技能に p ポイント使ったときの技能値（試算）。 */
function valueWithPoints(id, p) {
  const trial = { ...state.ch, skills: { ...state.ch.skills, [id]: p } };
  return skillValue(state.rules, trial, id);
}

function skillRow(s, d) {
  const ch = state.ch;
  const pts = ch.skills[s.id] ?? 0;
  const locked = s.requires && !hasTrait(s.requires);
  const value = skillValue(state.rules, ch, s.id, d);
  const sel = h('select', { id: `sk-${s.id}`, 'aria-label': `${s.name}に使うポイント`, disabled: locked });
  const cap = isPlayed() ? Infinity : state.data.core.creation.skillValueCap;
  const steps = isPlayed() ? [...POINT_STEPS, 28, 32, 36, 40] : POINT_STEPS;
  for (const p of steps.includes(pts) ? steps : [...steps, pts].sort((a, b) => a - b)) {
    const v = p ? valueWithPoints(s.id, p) : null;
    const over = p > 0 && p !== pts && v !== null && v > cap;
    sel.append(h('option', { value: p, selected: p === pts, disabled: over }, p ? `${p}pt${v !== null ? `（${v}）` : ''}${over ? ' 上限超え' : ''}` : pts ? '習得をやめる' : '習得する'));
  }
  sel.addEventListener('change', () => {
    const v = Number(sel.value);
    if (v) ch.skills[s.id] = v; else delete ch.skills[s.id];
    commit();
  });
  const reqName = s.requires ? state.rules.traits.get(s.requires)?.name : null;
  const tier = effectiveDifficulty(state.rules, ch, s);
  const eased = tier !== s.difficulty;
  return h('div', { class: `item${pts ? ' owned' : ''}${locked ? ' locked' : ''}` },
    h('div', { class: 'title' }, s.name,
      h('span', { class: 'meta' }, `${ATTR_NAME[s.attr]}・${DIFF_NAME[s.difficulty]}${eased ? `→${DIFF_NAME[tier]}（天賦の才）` : ''}`),
      s.source === 'past_knowledge' ? h('span', { class: 'meta' }, '前世の知識（4ptまで無償）') : null,
      locked ? h('span', { class: 'meta' }, `先に特徴「${reqName}」が必要`) : null),
    h('div', { class: 'controls' },
      h('span', { class: `value${pts ? '' : ' untrained'}` }, value === null ? (pts ? '—' : '未習得') : value),
      sel),
    h('p', { class: 'desc' }, s.description ?? ''),
  );
}

function effectNotes(def) {
  const notes = [];
  const silver = silverNote(state.world, def.description);
  if (silver) notes.push(silver.slice(1, -1));
  // 説明文に書いていない技能への修正も、付ける前に分かるようにする
  const hidden = (def.effects ?? []).filter((e) => e.type === 'skill').map((e) => [state.rules.skills.get(e.target)?.name, e]).filter(([n]) => n && !def.description.includes(n));
  if (hidden.length) notes.push(`技能：${hidden.map(([n, e]) => `${n}${e.value > 0 ? '+' : '−'}${Math.abs(e.value)}${e.perLevel ? '×レベル' : ''}`).join('、')}`);
  const sign = (n) => (n < 0 ? `−${-n}` : `+${n}`);
  const label = (o) => def.options?.find((x) => x.id === o)?.label ?? o;
  const amount = (e) => {
    if (e.valueByOption) return Object.entries(e.valueByOption).map(([o, v]) => `${label(o)} ${sign(v)}`).join('、');
    return e.value ? `${sign(e.value)}${e.perLevel ? '×レベル' : ''}` : '';
  };
  for (const e of def.effects ?? []) {
    if (e.type === 'situational') notes.push(`条件付き：${e.applies}${amount(e) ? `（${amount(e)}）` : ''}`);
    if (e.type === 'power') notes.push(`使いどころ：${e.when}`);
    if (e.type === 'gear') {
      const facts = (e.item ? [[null, e.item]] : Object.entries(e.itemByOption)).map(([o, id]) => [o, state.rules.equipment.get(id)]).filter(([, item]) => item)
        .map(([o, item]) => `${o && label(o) !== item.name ? `${label(o)}：` : ''}${gearFacts(state.rules, { ...item, notes: null }).join('、')}`);
      notes.push(...facts.filter((x) => x && !def.description.includes(x)));
    }
    if (e.type === 'urge') notes.push(`衝動：${e.when}（${ATTR_NAME[e.check] ?? e.check}判定${amount({ valueByOption: e.modifierByOption, value: e.modifier }) ? `。${amount({ valueByOption: e.modifierByOption, value: e.modifier })}` : ''}）${e.onFail ? `。負けると、${e.onFail}` : ''}`);
  }
  return notes;
}

function costText(def) {
  if (def.options) return new Set(def.options.map((o) => o.cost)).size === 1 ? `${def.options.map((o) => o.label).join(' ／ ')}　どれも${def.options[0].cost}pt` : def.options.map((o) => `${o.label} ${o.cost}`).join(' ／ ') + 'pt';
  if (def.costPerLevel) {
    const base = def.cost ? `${def.cost}pt＋` : '';
    return `${base}Lv×${def.costPerLevel}pt（Lv${def.minLevel ?? 1}〜${def.maxLevel}）`;
  }
  return `${def.cost}pt`;
}

/** 特徴・転生技能の1行。listKey は 'traits' か 'reincarnation'。 */
function traitRow(def, listKey) {
  const list = state.ch[listKey];
  const entry = list.find((e) => e.id === def.id);
  const owned = !!entry;
  const shut = whyShut(def, listKey, owned);
  const checkbox = h('input', { type: 'checkbox', id: `tr-${def.id}`, checked: owned, disabled: !!shut });
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) addTrait(def, listKey); else removeTrait(def, listKey);
    commit();
  });
  const cost = owned ? traitCost(def, entry) : null;
  const sub = [];
  if (owned) {
    if (def.options) {
      const sel = h('select', { 'aria-label': `${def.name}の段階`, disabled: !!entry.lost || (isPlayed() && isWealth(def)) });
      for (const o of def.options) sel.append(h('option', { value: o.id, selected: o.id === entry.option, disabled: heavier(def, { option: o.id }) }, `${o.label}（${o.cost}pt）`));
      sel.addEventListener('change', () => { entry.option = sel.value; commit(); });
      sub.push(sel);
    }
    if (def.costPerLevel) {
      const sel = h('select', { 'aria-label': `${def.name}のレベル` });
      for (let lv = def.minLevel ?? 1; lv <= def.maxLevel; lv++) {
        sel.append(h('option', { value: lv, selected: lv === (entry.level ?? def.minLevel ?? 1), disabled: heavier(def, { level: lv }) }, `Lv${lv}（${traitCost(def, { level: lv })}pt）`));
      }
      sel.addEventListener('change', () => { entry.level = Number(sel.value); commit(); });
      sub.push(sel);
    }
    if (def.requiresDetail) sub.push(detailControl(def, entry));
    const need = def.requiresTrait && !hasTrait(def.requiresTrait) ? state.rules.traits.get(def.requiresTrait) : null;
    if (need) sub.push(addNeedButton(need, `need-${def.id}`));
    sub.push(...skillLinks(def, entry));
  }
  const notes = effectNotes(def);
  const rival = [...state.ch.traits, ...state.ch.reincarnation].map((e) => traitDef(e.id)).find((x) => x && x.id !== def.id && (def.excludes?.includes(x.id) || x.excludes?.includes(def.id)));
  return h('div', { class: `item${owned ? ' owned' : ''}${listKey === 'reincarnation' ? ' reinc' : ''}` },
    h('div', { class: 'title' },
      h('label', { class: 'check', for: `tr-${def.id}` }, checkbox, def.name),
      def.cheat && def.cheat.name !== def.name ? h('span', { class: 'meta' }, `記事の「${def.cheat.name}」`) : null,
      h('span', { class: `cost${(cost ?? def.cost ?? def.costPerLevel ?? def.options?.[0]?.cost ?? 0) < 0 ? ' neg' : ''}` }, owned ? `${cost}pt` : costText(def)),
      def.requiresTrait && !hasTrait(def.requiresTrait) ? h('span', { class: 'meta' }, `特徴「${state.rules.traits.get(def.requiresTrait)?.name}」も必要`) : null,
      rival ? h('span', { class: 'meta' }, `「${rival.name}」とは一緒に取れません`) : null,
      shut ? h('span', { class: 'meta' }, shut) : null,
      def.group === 'relic' ? h('span', { class: 'pill' }, def.kind === 'disadvantage' ? '呪われた品' : '失くすことがある') : null),
    h('div', { class: 'controls' }),
    h('p', { class: 'desc' }, def.description, ...notes.map((n) => [h('br'), n]), def.pvp ? [h('br'), `PVP：${def.pvp}`] : null),
    sub.length ? h('div', { class: 'sub-controls' }, sub) : null,
  );
}

/** 冒険に出たあとのキャラクターか。作成時の上限が外れ、作成時だけの項目は動かせなくなる。 */
const isPlayed = () => checkAs(state.ch).phase === 'play';

/** 取る・外すができない訳。できるなら null。 */
function whyShut(def, listKey, owned) {
  if (!owned && state.ch.gaveUp?.includes(def.id)) return '失くしてあきらめた品なので、もう一度は取れません';
  if (owned && state.ch.traits.find((t) => t.id === def.id)?.lost) return '失くしている品です。あきらめて手放すときは、「持ち物」の欄から選んでください';
  if (!isPlayed()) return null;
  if (listKey === 'reincarnation') {
    if (!owned) return '作成時にしか取れません';
    return !state.ch.before || state.ch.before.reincarnation?.some((e) => e.id === def.id) ? '冒険に出たあとは外せません' : null; // あとから紛れ込んだものは外せる
  }
  // 浪費家のように、冒険のあとも効き続ける特徴は、買い戻せる
  if (isWealth(def) && !(owned && def.effects.some((e) => e.type !== 'resource'))) return owned ? '最初の所持金を決める特徴なので、冒険に出たあとは外せません' : '最初の所持金を決める特徴なので、冒険に出たあとは取れません';
  return !owned && def.kind === 'disadvantage' ? '冒険に出たあとは取れません' : null;
}

/** 最初の所持金を変える特徴（裕福・貧乏・浪費家）か。冒険に出たあとは、手持ちのお金に効かない。 */
const isWealth = (def) => (def.effects ?? []).some((e) => e.type === 'resource' && e.target === 'money');
/** 冒険に出たあとで、欠点をいまより重くする選び方か（重くすると、使えるポイントが増えてしまうため）。 */
function heavier(def, choice) {
  const was = isPlayed() && def.kind === 'disadvantage' ? state.ch.before?.traits?.find((t) => t.id === def.id) : null;
  return !!was && traitCost(def, choice) < traitCost(def, was);
}

const traitDef = (id) => state.rules.traits.get(id) ?? state.rules.reincarnation.get(id);

/**
 * 特徴が効く技能への案内。付けただけでは習得したことにならないので、どの技能に何が付くか、
 * いま使えるかを見せて、その技能を選ぶ場所へ移れるようにする。
 */
function skillLinks(def, entry) {
  const level = entry.level ?? (def.costPerLevel ? def.minLevel ?? 1 : 0);
  const sign = (n) => (n > 0 ? `+${n}` : `−${-n}`);
  const link = (key, text, change) => h('button', { type: 'button', class: 'filter', 'data-link': key, onclick: () => goPanel({ tab: 'skills', skillTag: 'all', skillQuery: '', ownedOnly: false, ...change }) }, text);
  const toTag = (tag, text) => link(tag, text, { skillTag: tag });
  const toSkill = (id, value) => {
    const sk = skillDef(state.rules, state.ch, id);
    if (!sk || !value) return null;
    const now = state.ch.skills[id] ? '' : skillValue(state.rules, state.ch, id) === null ? '：習得すると使える' : '：未習得でも使える';
    return link(id, `${sk.name} ${sign(value)}${now}`, { skillQuery: sk.name });
  };
  const tags = state.data.skills.tags;
  const out = (def.effects ?? []).map((e) => {
    const v = e.perLevel ? (e.value ?? 0) * level : e.value ?? 0;
    if (e.type === 'unlock' && !tags[e.target]) return link(e.target, `${skillDef(state.rules, state.ch, e.target)?.name}${state.ch.skills[e.target] ? '' : '：習得すると使える'}`, { skillQuery: skillDef(state.rules, state.ch, e.target)?.name ?? '' });
    if (e.type === 'unlock') return h('button', { type: 'button', class: 'btn small', id: `btn-to-${e.target}`, onclick: () => goPanel({ tab: 'skills', skillTag: e.target, skillQuery: '', ownedOnly: false }) }, `習得する${tags[e.target] ?? '技能'}を選ぶ`);
    if (e.type === 'skill') return toSkill(e.target, v);
    if (e.type === 'chosenSkill' && entry.detail) return toSkill(entry.detail, v);
    if (e.type === 'tag' && v) return toTag(e.target, `${tags[e.target]}の技能すべて ${sign(v)}`);
    if (e.type === 'skillCostTier' && tags[entry.detail]) return toTag(entry.detail, `${tags[entry.detail]}の技能が習得しやすくなる`);
    if (e.type === 'customSkill' && entry.customSkillId) return link(entry.customSkillId, `${skillDef(state.rules, state.ch, entry.customSkillId)?.name ?? '前世の専門'}にポイントを使う`, { skillQuery: skillDef(state.rules, state.ch, entry.customSkillId)?.name ?? '' });
    return null;
  }).filter(Boolean);
  return out;
}

function detailControl(def, entry) {
  const targets = targetsOf(state.rules, def);
  if (targets) {
    const sel = h('select', { id: `target-${def.id}`, 'aria-label': `${def.name}の対象` });
    sel.append(h('option', { value: '' }, '対象を選ぶ（選ぶまで効きません）'));
    for (const t of targets) sel.append(h('option', { value: t.id, selected: entry.detail === t.id }, t.name));
    sel.addEventListener('change', () => { entry.detail = sel.value; commit(); });
    return sel;
  }
  const placeholder = def.id === 'past_knowledge' ? '前世の分野（例：薬学、機械工学）' : '内容を書く（例：相手の名前、誓いの中身）';
  const input = h('input', { class: 'inline-input', id: `detail-${def.id}`, value: entry.detail ?? '', maxlength: 60, placeholder, 'aria-label': `${def.name}の内容` });
  input.addEventListener('input', () => {
    entry.detail = input.value;
    if (def.id === 'past_knowledge') {
      const cs = state.ch.customSkills.find((s) => s.id === entry.customSkillId);
      if (cs) cs.name = makePastKnowledgeSkill(input.value || '前世の専門').name;
    }
    commit({ panel: false });
  });
  return input;
}

function addTrait(def, listKey) {
  const entry = { id: def.id };
  if (def.options) entry.option = def.options[0].id;
  if (def.costPerLevel) entry.level = def.minLevel ?? 1;
  if (def.requiresDetail) entry.detail = '';
  if (def.id === 'past_knowledge') {
    entry.customSkillId = PAST_KNOWLEDGE_SKILL_ID;
    state.ch.customSkills = state.ch.customSkills.filter((s) => s.id !== PAST_KNOWLEDGE_SKILL_ID);
    state.ch.customSkills.push(makePastKnowledgeSkill('前世の専門'));
    state.ch.skills[PAST_KNOWLEDGE_SKILL_ID] = 4;
  }
  state.ch[listKey].push(entry);
}

function removeTrait(def, listKey) {
  const old = state.ch[listKey].find((e) => e.id === def.id);
  state.ch[listKey] = state.ch[listKey].filter((e) => e.id !== def.id);
  if (def.id === 'past_knowledge') {
    const sid = old?.customSkillId ?? PAST_KNOWLEDGE_SKILL_ID;
    state.ch.customSkills = state.ch.customSkills.filter((s) => s.id !== sid);
    delete state.ch.skills[sid];
  }
  // この特徴が前提だった技能は、もう使えないので外す
  for (const s of state.rules.skills.values()) if (s.requires === def.id) delete state.ch.skills[s.id];
}

function panelTraits() {
  const kinds = [['advantage', '有利な特徴'], ['disadvantage', '欠点']];
  const btns = kinds.map(([k, name]) => h('button', { type: 'button', class: 'filter', 'aria-pressed': String(state.traitKind === k), onclick: () => { state.traitKind = k; state.traitGroup = 'all'; renderPanel(); } },
    name, h('span', { class: 'meta' }, ` ${state.ch.traits.filter((t) => state.rules.traits.get(t.id)?.kind === k).length}`)));
  const count = (g) => [...state.rules.traits.values()].filter((t) => !t.grantedBy && t.kind === state.traitKind && (g === 'all' || t.group === g)).length;
  const groups = [['all', `すべて ${count('all')}`], ['owned', '取得済み'], ...Object.entries(state.data.traits.groups ?? {}).filter(([g]) => count(g)).map(([g, name]) => [g, `${g === 'relic' && state.traitKind === 'disadvantage' ? '呪われた品' : name} ${count(g)}`])]
    .map(([id, name]) => h('button', { type: 'button', class: 'filter', 'data-group': id, 'aria-pressed': String(state.traitGroup === id), onclick: () => { state.traitGroup = id; renderPanel(); } }, name));
  const search = h('input', { class: 'inline-input', id: 'f-trait-q', type: 'search', placeholder: '特徴を探す', value: state.traitQuery });
  const listEl = h('div', { class: 'list' });
  const fill = () => {
    const q = state.traitQuery.trim();
    const rows = [...state.rules.traits.values()].filter((t) => !t.grantedBy)
      .filter((t) => t.kind === state.traitKind)
      .filter((t) => state.traitGroup === 'all' || (state.traitGroup === 'owned' ? hasTrait(t.id) : t.group === state.traitGroup))
      .filter((t) => !q || t.name.includes(q) || t.description.includes(q))
      .map((t) => traitRow(t, 'traits'));
    listEl.replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty' }, '条件に合う特徴はありません')]));
  };
  search.addEventListener('input', () => { state.traitQuery = search.value; fill(); });
  fill();
  const lim = state.data.core.creation.disadvantageLimit;
  return [
    h('p', { class: 'hint' }, state.traitKind === 'advantage'
      ? '有利な特徴はポイントで買います。「条件付き」の効果は、判定のたびにGMが当てはまるかを判断し、数値はシステムが足します。'
      : `欠点を取るとポイントが戻ります（合計 ${lim} まで）。「衝動」のある欠点は、決まった場面で意志判定を求められます。`),
    h('div', { class: 'filters' }, btns, search),
    h('div', { class: 'filters' }, groups),
    state.traitGroup !== 'relic' ? null : h('p', { class: 'hint' }, state.traitKind === 'advantage'
      ? '店では買えない強い品を、ポイントで持って始めます。物なので、冒険の中で盗まれたり失くしたりすることがあります。失くすと効き目が止まり、取り返すと戻ります。売ったり人に渡したりはできません。'
      : '呪われた品は、外せず、売れず、捨てても戻ってきます。冒険の中で呪いを解くと欠点が消え、もらっていたポイントは、あとの成長ポイントから少しずつ返します。'),
    listEl,
  ];
}

function panelReinc() {
  const used = state.ch.reincarnation.reduce((s, e) => s + traitCost(state.rules.reincarnation.get(e.id), e), 0);
  const lim = state.data.core.creation.reincarnationLimit;
  const def = originDefOf(state.data, state.ch.origin);
  const word = hasPastLife(def) ? '転生技能' : '覚醒スキル';
  if (!canTakeSpecial(def)) {
    return [h('div', { class: 'reinc-banner' }, h('b', {}, '現地人は転生技能を取れません。'), ' 転生の型を現地人以外にすると取れるようになります。')];
  }
  const all = [...state.rules.reincarnation.values()].filter((t) => hasPastLife(def) || !t.requiresPastLife || hasTrait(t.id));
  const listEl = h('div', { class: 'list' });
  const fill = () => {
    const q = state.reincQuery.trim();
    const rows = all.filter((t) => (state.reincGroup === 'all' || (state.reincGroup === 'owned' ? hasTrait(t.id) : t.group === state.reincGroup))
      && (!q || [t.name, t.description, t.cheat?.name].some((x) => x?.includes(q)))).map((t) => traitRow(t, 'reincarnation'));
    listEl.replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty' }, `条件に合う${word}はありません`)]));
  };
  const groups = [['all', `すべて ${all.length}`], ['owned', '取得済み'], ...Object.entries(state.data.reincarnation.groups)].map(([id, name]) =>
    h('button', { type: 'button', class: 'filter', 'aria-pressed': String(state.reincGroup === id), onclick: () => { state.reincGroup = id; renderPanel(); } }, name));
  const search = h('input', { class: 'inline-input', id: 'f-reinc-q', type: 'search', placeholder: `${word}を探す`, value: state.reincQuery });
  search.addEventListener('input', () => { state.reincQuery = search.value; fill(); });
  fill();
  return [
    h('div', { class: 'reinc-banner' },
      h('b', {}, `${word}はキャラクター作成時にしか取得できません。`),
      ` 冒険の途中で新しく得ることはできず、レベルのあるものだけ後から強化できます。合計 ${lim}pt まで（現在 `,
      h('span', { class: 'num' }, used), 'pt）。'),
    h('div', { class: 'filters' }, groups, search),
    listEl,
  ];
}

/** 持ち物と記録の欄に渡す、登録票の側の値と操作。 */
const panelCtx = () => ({
  rules: state.rules, data: state.data, ch: state.ch, world: state.world, ui: state, jobKit: jobKit(),
  commit, renderPanel, twoStep, stepper, goPanel, note: setStatus,
});
const panelGear = () => gearPanel(panelCtx());
const panelRecords = () => recordsPanel(panelCtx());

/** 引いた境遇に決めてある初期セット。 */
const jobKit = () => state.ch.origin?.fate?.kit ?? null;

// ---------- AIの配分案 ----------

/** ガチャで選んだ転生技能。AIの配分案でも外さない。 */
const keptCheats = () => state.ch.reincarnation.filter((e) => state.ch.origin?.fate?.cheats?.includes(e.id) && state.rules.reincarnation.has(e.id));

/** 配分案で入れ替わる項目。反映する前の値を取っておき、戻せるようにする。 */
const ALLOCATION = ['attributes', 'derivedBought', 'skills', 'traits', 'reincarnation', 'customSkills', 'equipment', 'autoGear', 'kit'];
const allocationOf = (ch) => structuredClone(Object.fromEntries(ALLOCATION.map((k) => [k, ch[k]])));

/** 配分案を頼み、できたらそのまま登録票に反映する。fixFrom は、ルールに合わなかった案を直してもらうとき。 */
async function suggest({ fixFrom = null } = {}) {
  if (state.ai.busy || isPlayed()) return;
  const concept = $('#f-concept').value.trim();
  if (!concept && !state.ch.origin?.type) {
    state.ai = { busy: false, ctl: null, result: null, error: { code: 'empty', message: '「人物像」が空です。どんな人かを一言書くか、「経緯」のタブで転生の型を選んでから、もう一度押してください。' } };
    renderProposal();
    $('#f-concept').focus();
    ensureSeen($('#proposal'), true);
    return;
  }
  const ctl = new AbortController();
  const ch = state.ch;
  // 同じ設定のまま押し直したら、前に見せた案を渡して違う案を頼む
  const about = JSON.stringify([ch.worldId, ch.incident, concept, ch.origin]);
  const { shown } = state.ai;
  const another = !fixFrom && shown?.about === about ? shown.raw : null;
  state.ai = { busy: true, since: Date.now(), ctl, result: null, error: null, shown };
  renderProposal();
  let next;
  try {
    const gm = state.gm = await readyGm(ctl.signal);
    const prompt = buildSuggestPrompt(state.data, state.rules, sceneWorld(), {
      name: ch.name,
      concept,
      origin: ch.origin,
      pointsTotal: ch.pointsTotal,
      keep: keptCheats(),
      kits: isAutoGear(ch),
      previous: fixFrom?.raw ?? null,
      errors: fixFrom?.errors ?? null,
      another,
    });
    const raw = await gm.json(prompt, { tier: 'default', signal: ctl.signal });
    if (state.ch !== ch) return; // 待っている間に、別のキャラクターを開いた
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('配分案の形になっていない');
    const s = sanitizeProposal(state.rules, state.data, raw, { ...ch }, keptCheats());
    // 持ち物を自分で選んでいなければ、案の人物に合う初期セットを持たせる
    if (isAutoGear(ch)) {
      const kit = state.rules.kits?.find((k) => k.id === s.kit) ?? kitsFor(state.rules, s.character, jobKit())[0]?.kit;
      if (kit) { takeKit(state.rules, s.character, kit); s.character.kit = kit.id; }
    }
    s.character.money = ledger(state.rules, s.character).money;
    const v = validateCharacter(state.rules, s.character, { phase: 'creation' });
    next = { result: { ...s, raw, validation: v, before: null, same: false }, error: null, shown: { about, raw } };
  } catch (e) {
    if (state.ch !== ch) return;
    next = { result: null, error: { code: e?.code, message: aiErrorText(e), soft: ctl.signal.aborted } };
  }
  state.ai = { busy: false, ctl: null, shown, ...next };
  // ルールに合う案は、そのまま登録票に入れる。合わない案は、直してもらうか選んでもらう
  if (next.result && !next.result.validation.errors.length) applyProposal(); else renderProposal();
  ensureSeen($('#proposal'), !!next.error || !next.result?.before, next.error?.message ?? (next.result.before ? '配分案を登録票に反映しました。' : '配分案に、作成ルールに合わないところがあります。まだ反映していません。'));
}

function renderProposal() {
  const box = $('#proposal');
  const ai = state.ai;
  $('#btn-stop').hidden = !ai.busy;
  $('#btn-suggest').disabled = ai.busy || isPlayed();
  $('#ai-hint').textContent = isPlayed() ? '冒険に出たキャラクターは、配分を作り直せません。もらった成長ポイントを、下の欄で技能や能力値に使ってください。' : state.gm && !state.gm.available ? `${state.gm.reason}手動での作成はそのままできます。`
    : 'AIが設定に合うポイント配分と持ち物を考えて、登録票に反映します。気に入らなければ、元に戻せます。';
  if (ai.busy) { box.replaceChildren(waitLine(ai.since, '配分を考えています…')); return; }
  if (ai.error) {
    box.replaceChildren(h('p', { class: ai.error.soft ? 'hint' : 'status error' }, ai.error.message));
    return;
  }
  const r = ai.result;
  if (!r) { box.replaceChildren(); return; }
  const v = r.validation;
  const b = v.breakdown;
  const skills = Object.entries(r.character.skills)
    .map(([id, p]) => `${skillDef(state.rules, r.character, id)?.name ?? id} ${skillValue(state.rules, r.character, id) ?? '—'}（${p}pt）`);
  const names = (list, map) => list.map((e) => {
    const def = map.get(e.id);
    const opt = def.options?.find((o) => o.id === e.option)?.label;
    return `${def.name}${e.level !== undefined && def.costPerLevel ? ` Lv${e.level}` : ''}${opt ? `（${opt}）` : ''}${e.detail ? `：${detailText(state.rules, def, e)}` : ''}`;
  });
  const a = r.character.attributes;
  // 反映する前の配分にあって、案にはないもの
  const was = r.before;
  const gone = !was ? [] : [
    ...Object.keys(was.skills).filter((id) => was.skills[id] > 0 && !r.character.skills[id]).map((id) => skillDef(state.rules, was, id)?.name),
    ...['traits', 'reincarnation'].flatMap((k) => was[k].filter((e) => !r.character[k].some((x) => x.id === e.id)).map((e) => state.rules[k].get(e.id)?.name)),
  ].filter(Boolean);
  box.replaceChildren(h('div', { class: 'proposal' },
    h('b', {}, `${r.before ? '配分案を登録票に反映しました' : '配分案（まだ反映していません）'}（使用 ${b.spent} / ${b.total}pt）`),
    r.same ? h('p', {}, 'いまの配分と同じ案になりました。「人物像」に得意なことや苦手なことを書き足すと、変わりやすくなります。') : null,
    r.rationale ? h('p', { class: 'rationale' }, r.rationale) : null,
    h('ul', {},
      h('li', {}, `能力値：${['st', 'dx', 'iq', 'ht'].map((k) => `${ATTR_NAME[k]}${was && was.attributes[k] !== a[k] ? `${was.attributes[k]}→` : ''}${a[k]}`).join(' ')}`),
      h('li', {}, `技能：${skills.join('、') || 'なし'}`),
      h('li', {}, `特徴・欠点：${names(r.character.traits, state.rules.traits).join('、') || 'なし'}`),
      h('li', {}, `転生技能：${names(r.character.reincarnation, state.rules.reincarnation).join('、') || 'なし'}`),
      h('li', {}, `持ち物：${gearLine(state.rules, r.character)}${isAutoGear(r.character) && r.character.kit ? `（初期セット「${state.rules.kits.find((k) => k.id === r.character.kit)?.name ?? ''}」、残り${coins(state.world, ledger(state.rules, r.character).money)}）` : ''}`),
      gone.length ? h('li', {}, `外したもの：${gone.join('、')}`) : null,
    ),
    v.errors.length ? h('ul', { class: 'issues' }, v.errors.map((e) => h('li', { class: 'error' }, e))) : h('p', { class: 'hint' }, '作成ルール上の問題はありません。'),
    r.dropped.length ? h('p', { class: 'hint' }, `案から除いたもの：${r.dropped.join('、')}`) : null,
    r.adjusted?.length ? h('p', { class: 'hint' }, `技能値の上限（${state.data.core.creation.skillValueCap}）を超えていたため下げたもの：${r.adjusted.map((a) => `${skillDef(state.rules, r.character, a.id)?.name ?? a.id} ${a.from}→${a.to}pt（技能値${a.value}）`).join('、')}`) : null,
    h('div', { class: 'row-actions' },
      v.errors.length ? h('button', { class: 'btn primary', type: 'button', onclick: () => suggest({ fixFrom: { raw: r.raw, errors: v.errors } }) }, '問題を直してもらう') : null,
      r.before ? (r.same ? null : h('button', { class: 'btn', type: 'button', id: 'btn-undo', onclick: undoProposal }, '反映する前に戻す'))
        : h('button', { class: `btn${v.errors.length ? '' : ' primary'}`, type: 'button', id: 'btn-apply', onclick: applyProposal }, v.errors.length ? 'このまま反映する' : 'この案を反映する'),
      h('button', { class: 'btn', type: 'button', onclick: () => suggest() }, '別の案'),
      h('button', { class: 'btn', type: 'button', onclick: () => { state.ai.result = null; renderProposal(); } }, '閉じる'),
    ),
  ));
}

function applyProposal() {
  if (isPlayed()) return;
  const r = state.ai.result;
  const before = allocationOf(state.ch);
  const after = allocationOf(r.character);
  Object.assign(state.ch, after);
  r.before = before;
  r.same = sameAllocation(before, after);
  renderProposal();
  commit();
}

function undoProposal() {
  if (isPlayed()) return;
  const r = state.ai.result;
  Object.assign(state.ch, structuredClone(r.before));
  r.before = null;
  renderProposal();
  commit();
}

/** 並び順の違いは気にせず、同じ配分か。 */
function sameAllocation(x, y) {
  const key = (o) => JSON.stringify([o.attributes, o.derivedBought, o.skills].map((m) => Object.entries(m).filter(([, v]) => v).sort(([p], [q]) => p.localeCompare(q)))
    .concat([o.traits, o.reincarnation].map((l) => l.map((e) => `${e.id}/${e.level ?? ''}/${e.option ?? ''}`).sort())));
  return key(x) === key(y);
}

// ---------- 保存・読み込み ----------

function renderLibrary() {
  const box = $('#library');
  if (!state.library.length) {
    box.replaceChildren(h('p', { class: 'empty' }, 'まだ保存したキャラクターはありません。「保存」を押すとここに並びます。'));
    return;
  }
  box.replaceChildren(...state.library.map((ch) => {
    const del = h('button', { class: 'btn small', type: 'button' }, '削除');
    del.addEventListener('click', () => twoStep(`del-${ch.id}`, del, '削除', '本当に削除', async () => {
      try {
        await state.store.characters.remove(ch.id);
        if (state.ch.id === ch.id) state.ch.id = null;
        setStatus(`「${ch.name || '名前なし'}」を削除しました。`);
      } catch (e) { setStatus(`削除できませんでした：${e.message ?? e.code}`, true); }
    }));
    const when = ch.updatedAt ? new Date(ch.updatedAt).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '';
    return h('div', { class: 'lib-item' },
      h('div', { class: 'who' }, h('b', {}, ch.name || '名前なし'), h('span', {}, `${(ch.concept || '').slice(0, 40)} ／ ${when}`)),
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn small', type: 'button', onclick: () => loadCharacter(ch) }, '開く'),
        del),
    );
  }));
}

function loadCharacter(ch, { sample = false } = {}) {
  // 前のキャラクターについてAIに頼んだものは、ここで止める
  for (const x of [state.ai, state.originAi]) x.ctl?.abort();
  state.originAi = { busy: false, ctl: null, message: '', isError: false };
  state.ch = normalize(structuredClone(ch));
  state.ch.worldId ??= DEFAULT_WORLD;
  if (state.world?.id !== state.ch.worldId) applyWorld(state.ch.worldId); else { keepIncident(); renderWorldField(); }
  state.isSample = sample;
  $('#f-name').value = state.ch.name;
  $('#f-concept').value = state.ch.concept;
  $('#sample-notice').hidden = !sample;
  Object.assign(state, { recordEdit: null, gearGroup: '', gearQuery: '', allKits: false });
  state.ai = { busy: false, ctl: null, result: null, error: null };
  renderProposal();
  commit();
  renderFate();
  if (!sample) setStatus(`「${state.ch.name || '名前なし'}」を開きました。`);
}

async function save() {
  const btn = $('#btn-save');
  btn.disabled = true;
  try {
    state.store ??= await createStore();
    const wasSample = state.isSample;
    if (wasSample) state.ch.id = null;
    else if (state.ch.id) catchUp(await state.store.characters.list());
    const toSave = structuredClone(state.ch);
    const saved = await state.store.characters.save(toSave);
    state.ch.id = saved.id;
    state.isSample = false;
    $('#sample-notice').hidden = true;
    saveDraft();
    const errs = evaluate().errors.length;
    const where = state.store.kind === 'account' ? 'あなたのアカウントに' : 'この端末に';
    setStatus(`${where}保存しました。${errs ? `作成ルール上の問題が ${errs}件 残っています。` : ''}`);
  } catch (e) {
    setStatus(`保存できませんでした：${e.message ?? e.code ?? e}`, true);
  } finally {
    btn.disabled = false;
  }
}

/** 開いているキャラクターが冒険から帰っていたら、持ち物・お金・成長ポイント・記録を取り込む。書きかけの欄は残す。 */
/** 開いている登録票に、まだ保存していない手直しがあるか。saved は保存先のもの（冒険から戻った分は、手直しに数えない）。 */
function isEdited(saved) {
  if (!saved) return false;
  const edit = state.recordEdit && state.ch.chronicle?.find((r) => r.sid === state.recordEdit.sid);
  if (edit && JSON.stringify(state.recordEdit.draft) !== JSON.stringify(draftOf(edit))) return true; // 冒険の記録を書き直している途中
  // 空の列は、ないのと同じ。なくなった世界や異変を、アプリが自動で置き換えた分も、手直しに数えない
  const plain = (x) => (Array.isArray(x) ? x.map(plain) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).filter((k) => x[k] !== undefined && !(Array.isArray(x[k]) && !x[k].length) && k !== 'updatedAt').sort().map((k) => [k, plain(x[k])])) : x);
  const text = (ch) => JSON.stringify(plain({ worldId: DEFAULT_WORLD, ...normalize(structuredClone(takeNews(ch, saved))) }));
  const moved = state.lostWorld && (saved.worldId ?? DEFAULT_WORLD) === state.lostWorld;
  const same = moved ? { worldId: state.ch.worldId, incident: state.ch.incident } : state.ch.incident || incidentsOf(state.world).some((x) => x.id === saved.incident) ? {} : { incident: state.ch.incident };
  return text(state.ch) !== text({ ...saved, ...same });
}

function catchUp(list) {
  const saved = state.ch?.id && list.find((c) => c.id === state.ch.id);
  if (!saved || !hasNews(state.ch, saved)) return false;
  state.ch = normalize(takeNews(state.ch, saved));
  // 冒険の前に作った配分案は、もう当てはまらない
  state.ai.ctl?.abort();
  state.ai = { busy: false, ctl: null, result: null, error: null };
  renderFate();
  renderProposal();
  commit();
  return true;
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
  for (const el of [$('#view-create'), $('.toolbar.create-only')]) { el.inert = on; el.classList.toggle('loading', on); }
  setStatus(on ? '登録票を読み込んでいます…' : '');
}

async function boot() {
  setLoading(true);
  let first;
  try { first = await prepare(); } catch (e) {
    setLoading(false);
    setStatus(`登録票を読み込めませんでした。ページを読み込み直してください。（${e.message ?? e}）`, true);
    return;
  }
  setLoading(false);
  wire();
  loadCharacter(first.ch, { sample: first.sample });
  // AIの準備は待たない。押されたときに readyGm が待つ
  createGm().then((gm) => { state.gm = gm; renderProposal(); });
  await connect();
}

/** ルールと世界を読み、はじめに開くキャラクターを返す。 */
async function prepare() {
  const { data, rules } = await loadRules();
  state.data = data;
  state.rules = rules;
  $('#rules-version').textContent = state.data.core.rulesVersion;
  state.worldList = await listWorlds({ shared: true }).catch(() => []);
  state.world = await getWorld(DEFAULT_WORLD);
  state.rules = buildRules(state.data, worldExtension(state.world));
  const draft = readDraft();
  if (draft?.ch) return { ch: draft.ch, sample: !!draft.isSample };
  try {
    const sample = await (await fetch(SAMPLE_URL)).json();
    return { ch: { ...sample, id: null }, sample: true };
  } catch {
    return { ch: blankCharacter(), sample: false };
  }
}

/** 欄とボタンに処理を付ける。 */
function wire() {
  $('#f-world').addEventListener('change', (e) => applyWorld(e.target.value));
  $('#f-incident').addEventListener('change', (e) => {
    state.ch.incident = e.target.value;
    renderWorldField();
    if (state.fateTemplate) { refitFate(state.fate, fateEnv()); renderFate(); }
    commit();
  });
  $('#f-name').addEventListener('input', (e) => { state.ch.name = e.target.value; commit({ panel: false }); });
  $('#f-concept').addEventListener('input', (e) => {
    state.ch.concept = e.target.value;
    if (state.ai.error?.code === 'empty') { state.ai.error = null; renderProposal(); }
    saveDraft();
    syncJson();
  });
  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => { state.tab = t.dataset.tab; renderPanel(); });
  $('#btn-suggest').addEventListener('click', () => suggest());
  $('#btn-stop').addEventListener('click', () => state.ai.ctl?.abort());
  $('#btn-save').addEventListener('click', save);
  $('#btn-dismiss-sample').addEventListener('click', () => { state.isSample = false; $('#sample-notice').hidden = true; saveDraft(); renderFate(); });
  $('#btn-fate').addEventListener('click', () => toggleFate());
  $('#btn-fate-2').addEventListener('click', () => toggleFate(true));
  const newBtn = $('#btn-new');
  newBtn.addEventListener('click', () => twoStep('new', newBtn, '新規作成', '白紙にする', () => {
    state.tab = 'origin';
    loadCharacter(blankCharacter());
    setStatus('白紙のキャラクターを作りました。');
  }));
  const libBtn = $('#btn-library');
  libBtn.addEventListener('click', () => {
    const sec = $('#library-sec');
    sec.hidden = !sec.hidden;
    libBtn.setAttribute('aria-expanded', String(!sec.hidden));
  });
  $('#btn-copy').addEventListener('click', async () => {
    const ta = $('#f-json');
    ta.value = JSON.stringify(state.ch, null, 2);
    try { await navigator.clipboard.writeText(ta.value); setStatus('JSONをコピーしました。'); } catch { ta.select(); setStatus('選択した状態にしました。コピーしてください。'); }
  });
  $('#btn-import').addEventListener('click', () => {
    try {
      const obj = JSON.parse($('#f-json').value);
      if (!obj?.attributes) throw new Error('キャラクターのJSONではありません');
      loadCharacter(obj);
    } catch (e) { setStatus(`読み込めませんでした：${e instanceof SyntaxError ? 'JSONの形になっていません。書き出した文を、欠けなく貼り付けてください。' : e.message}`, true); }
  });
}

/** 保存先につなぐ（なくても画面は使える）。 */
async function connect() {
  const store = await createStore();
  state.store = store;
  const chip = $('#storage-chip');
  chip.className = `chip ${store.kind}`;
  chip.textContent = store.kind === 'account' ? '保存先：あなたのアカウント' : '保存先：この端末のみ';
  chip.title = store.kind === 'account'
    ? 'claude.ai のあなた専用の領域に保存します。他の参加者からは見えません。'
    : 'このブラウザにだけ保存します。別の端末からは開けません。';
  store.characters.watch(
    (list) => { state.library = list; if (catchUp(list)) setStatus(`「${state.ch.name || '名前なし'}」の冒険の結果を取り込みました。`); renderLibrary(); $('#btn-library').textContent = `保存済み（${list.length}）`; },
    (st) => {
      if (st.error) setStatus('保存済みの一覧を読み込めませんでした。', true);
      else if (st.stale && !state.library.length) $('#library').replaceChildren(h('p', { class: 'empty' }, '保存先にまだつながりません。しばらくすると表示されます。'));
    },
  );
}

/** 世界の一覧を読み直す。選んでいる世界が工房で手直しされていたら中身も入れ替え、消されていたら知らせる。 */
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

/** 登録票の画面を開いたとき。工房で保存した世界が、ページを読み直さなくても選べるようにする。 */
export async function showCreate() {
  await booted;
  if (state.ch) await refreshWorlds();
}

/** 冒険の画面から「この世界のキャラクターを作る」で来たとき。書きかけがあれば、世界は切り替えずに案内だけする。 */
export async function createFor(world) {
  await booted;
  await refreshWorlds();
  if (state.isSample || isPristine(state.ch)) {
    // 卓の世界なら、そこで起きている異変に関わる人として作り始める
    loadCharacter({ ...blankCharacter(), worldId: world.id, incident: world.activeIncidents?.[0]?.id ?? '' });
    setStatus(`「${world.title}」のキャラクターを白紙から作ります。`);
  } else {
    renderWorldField();
    setStatus(`「${world.title}」で遊ぶには、「世界」の欄でこの世界を選んで保存してください。`);
  }
}

/** 冒険の画面から、そのキャラクターの登録票を開く。 */
export async function openCharacter(id) {
  await booted;
  const list = (await state.store?.characters.list().catch(() => [])) ?? [];
  const ch = list.find((c) => c.id === id);
  if (!ch) { setStatus('キャラクターが見つかりません。「保存済み」の一覧から開いてください。', true); return; }
  const same = state.ch?.id === ch.id;
  // 保存していない新しいキャラクターや、保存していない手直しを、断りなく消さない
  if (!same && (state.ch?.id ? isEdited(list.find((c) => c.id === state.ch.id)) : !state.isSample && !isPristine(state.ch))) {
    setStatus(`${state.ch.id ? `「${state.ch.name || '名前なし'}」に、保存していない手直しがあります` : '書きかけのキャラクターがあります'}。先に「保存」してから、「保存済み」の一覧で「${ch.name || '名前なし'}」を開いてください。`, true);
    return;
  }
  if (same) catchUp([ch]); else loadCharacter(ch);
  const left = evaluate().breakdown.unspent;
  if (left > 0 || ch.chronicle?.length) goPanel({ tab: left > 0 ? 'skills' : 'records' });
  setStatus(left > 0 ? `「${ch.name || '名前なし'}」を開きました。使えるポイントが${left}あります。技能や能力値に使って、保存してください。` : `「${ch.name || '名前なし'}」を開きました。`);
}

const booted = boot();
