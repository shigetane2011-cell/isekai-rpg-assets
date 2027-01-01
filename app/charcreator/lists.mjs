// 登録票の、選ぶ欄：能力値・技能・特徴と欠点・転生技能。
// 並べ方と探し方は3つとも同じ：取っているもの、おすすめ、畳んだ分類の順。探すと、分類に関係なく全体から出る。
import { skillValue, derivedValues, skillDef, traitCost, pointBreakdown, hasPastLife, canTakeSpecial, effectiveDifficulty, targetsOf, taught, stepCost } from '../../engine/points.mjs';
import { gearFacts, silverNote, isGoods } from '../../engine/gear.mjs';
import { makePastKnowledgeSkill, PAST_KNOWLEDGE_SKILL_ID, originDefOf, capSkills } from './suggest.mjs';
import { getWorld } from '../catalog.mjs';
import { h, askChoice } from '../dom.mjs';
import { POINT_STEPS, ATTR_NAME, DIFF_NAME, state, commit, hold, goPanel, renderPanel, specialWord, stepper, isPlayed } from './main.mjs';
import { goIssue, renderSummary } from './summary.mjs';
import { renderGuide } from './guide.mjs';
import { renderProposal } from './propose.mjs';
import { adviceText, adviseSkills, adviseTraits, overCap, valueParts } from './advice.mjs';
import { search, leadsTo } from './words.mjs';
import { keep, counter, picker, results, block, fold, itemRow, leftBlock, foldAll, signed } from './picks.mjs';

const TIER_NAME = { easy: '易しい', average: 'ふつう', hard: '難しい' };
const points = (n) => `${n < 0 ? `−${-n}` : n}pt`;

let wish = ''; // 「前世の知識」を取ったら、専門の欄に入れる言葉

export function hasTrait(id) {
  return state.ch.traits.some((t) => t.id === id) || state.ch.reincarnation.some((t) => t.id === id);
}

const traitDef = (id) => state.rules.traits.get(id) ?? state.rules.reincarnation.get(id);

// ---------- 絞り込み ----------

/** 絞り込みと検索の、開いた直後の形。 */
const PLAIN = {
  skills: { skillTag: 'all', ownedOnly: false, skillQuery: '' },
  traits: { traitGroup: 'all', traitKind: 'advantage', traitQuery: '' },
  reinc: { reincGroup: 'all', reincQuery: '' },
  gear: { gearGroup: '', gearQuery: '', allKits: false },
};

/** 選ぶ欄の検索・分類・開いた見出しを、開いた直後の形に戻す。別の人を開いたときや、ポイントを使いに来たときに呼ぶ。描き直しは呼ぶ側で行う。 */
export function resetFilters() {
  Object.assign(state, ...Object.values(PLAIN));
  foldAll();
  advised = { key: '', ch: null };
  told = null;
  wish = '';
}

/** ポイントが足りないときに減らす所：いちばん多く使っている欄の、いちばん高いもの。 */
export function placeToCut() {
  const { ch, rules } = state;
  const b = pointBreakdown(rules, ch);
  const top = (list) => list.sort((x, y) => y[1] - x[1]).map(([id]) => id);
  const cost = (map, list) => top(list.filter((e) => map.has(e.id)).map((e) => [`tr-${e.id}`, traitCost(map.get(e.id), e)]));
  const [tab] = top([['attrs', b.attrs + b.derived], ['skills', b.skills], ['traits', b.advantages], ['reinc', b.reincarnation]]);
  const focus = {
    attrs: () => top([...rules.core.attributes.map((a) => [`v-${a.id}-down`, stepCost(a, ch.attributes[a.id] - a.base)]), ...rules.core.derived.map((x) => [`v-d-${x.id}-down`, stepCost(x, ch.derivedBought[x.id] ?? 0)])]),
    skills: () => top(Object.entries(ch.skills).map(([id, p]) => [`sk-${id}`, p])),
    traits: () => cost(rules.traits, ch.traits),
    reinc: () => cost(rules.reincarnation, ch.reincarnation),
  }[tab]();
  return { tab, ...PLAIN[tab], focus };
}

// ---------- 直前の操作の結果と、上限を超えた技能 ----------

let told = null; // 押した所に出す、直前の操作の結果 { place, text }。取ったときは { took: 押した部品の名前 }

/** 値を変えて描き直す。押した部品は同じ高さに残す。 */
function change(el, act, tell = null) {
  keep(el, () => { told = tell; act(); commit(); });
}

/** 値を上げたせいで作成時の上限を超えた技能があれば、その場で下げられるようにする。 */
function capNote(place, list) {
  const cap = state.rules.core.creation.skillValueCap;
  if (told?.place === place) return h('p', { class: 'cap-note done', role: 'status' }, told.text);
  if (!list.length) return null;
  const btn = h('button', { type: 'button', class: 'btn small', id: `cap-${place}` }, `${cap}に下げる`);
  btn.addEventListener('click', () => change(btn, () => {
    const names = capSkills(state.rules, state.ch, cap).map((a) => `${skillDef(state.rules, state.ch, a.id)?.name}（${a.from - a.to}pt戻る）`);
    told = { place, text: names.length ? `上限に合わせました：${names.join('、')}` : 'ポイントを減らしても、上限より下がりません。能力値か特徴のほうを下げてください。' };
  }));
  return h('div', { class: 'cap-note' }, h('span', {}, `${list.map((x) => `${x.name}が${x.value}`).join('、')}になり、作成時の上限の${cap}を超えています。`), btn);
}

/** いま上限を超えている技能。冒険に出たあとは上限がない。 */
const over = () => (isPlayed() ? [] : overCap(state.rules, state.ch, state.rules.core.creation.skillValueCap));

// ---------- 能力値 ----------

let touched = null; // 最後に動かした能力値

/** 何に効くか。 */
const ATTR_USE = {
  st: '力仕事、殴る強さ、HP。重い武器や鎧にも要る',
  dx: '武器を当てる、よける、忍び足、軽業、手先の仕事',
  iq: '知識、魔法、人づきあい。MP・意志・知覚のもとにもなる',
  ht: 'HP、走る・泳ぐ、疲れや毒や大けがに耐える',
  hp: '傷に耐える量。0になると倒れる',
  mp: '魔法や転生技能を使うと減る力',
  will: '恐怖、脅し、心を操る魔法に負けない強さ',
  per: '物音や隠れた物に気づく鋭さ',
};

export function panelAttrs() {
  enter('attrs');
  const core = state.rules.core;
  const c = core.creation;
  const ch = state.ch;
  const d = derivedValues(state.rules, ch);
  const high = over();
  const card = (a, title, step, sub) => h('div', { class: 'stat' }, h('span', { class: 'name' }, title), step, h('span', { class: 'use' }, ATTR_USE[a]), h('span', { class: 'sub' }, sub),
    capNote(a, high.filter((x) => place(x) === a)));
  // 知覚や意志をもとにする技能は、知力を上げたときには知力の所で知らせる
  const place = (x) => { const { attr } = skillDef(state.rules, ch, x.id); return touched === 'iq' && ['will', 'per'].includes(attr) ? 'iq' : attr; };
  const set = (id, act) => (nv) => { told = null; touched = id; act(nv); commit(); };
  const attrs = core.attributes.map((a) => {
    const v = ch.attributes[a.id];
    return card(a.id, a.name,
      counter(stepper, `v-${a.id}`, v, Math.min(v, c.attributeMin), isPlayed() ? 20 : c.attributeMax, set(a.id, (nv) => { ch.attributes[a.id] = nv; }), a.name),
      [`1上げるごとに${a.costPerLevel}pt　いま `, h('span', { class: 'num' }, points(stepCost(a, v - a.base)))]);
  });
  const buyable = core.derived.filter((x) => x.costPerLevel > 0).map((x) => {
    const v = ch.derivedBought[x.id] ?? 0;
    return card(x.id, [`${x.name} `, h('span', { class: 'num' }, d[x.id])],
      counter(stepper, `v-d-${x.id}`, v, x.minBought, x.maxBought, set(x.id, (nv) => { ch.derivedBought[x.id] = nv; }), `${x.name}に足す数`),
      `1足すごとに${x.costPerLevel}pt（${x.minBought < 0 ? `下げると${x.refundPerLevel}pt戻る。${signed(x.minBought)}から` : ''}${signed(x.maxBought)}まで）`);
  });
  return [
    h('p', { class: 'hint' }, isPlayed() ? 'ふつうの人が10です。成長ポイントで伸ばせます。' : `ふつうの人が10です。作るときは${c.attributeMin}〜${c.attributeMax}の間で決められ、10より下げるとポイントが少し戻ります（欠点と合わせて${-c.disadvantageLimit}ptまで）。知力と敏捷は、たくさんの技能に効くので高めです。`),
    h('div', { class: 'stat-grid' }, attrs),
    h('h3', {}, 'HP・MP・意志・知覚に足す'),
    h('p', { class: 'hint' }, '能力値から決まる値に、ポイントで足せます。意志と知覚は、下げてポイントを戻すこともできます。'),
    h('div', { class: 'stat-grid' }, buyable),
  ];
}

// ---------- 探す言葉のもと ----------

const optionNames = (def) => (def.options ?? []).map((o) => o.label).join(' ');
/** その世界の技能すべて（前世の知識で作った独自の技能も入る）。 */
const allSkills = () => [...state.ch.customSkills, ...state.rules.skills.values()];
const tagName = (t) => state.data.skills.tags[t];
/** 特徴の分類の名前。呪われた品も、データの上では「ゆかりの品」の分類にある。 */
const groupName = (t) => (t.group === 'relic' && t.kind === 'disadvantage' ? '呪われた品' : state.data.traits.groups?.[t.group] ?? 'この世界の特徴');
const reincGroupName = (t) => state.data.reincarnation.groups[t.group] ?? 'この世界の技能';
const special = () => originDefOf(state.data, state.ch.origin);
const allTraits = () => [...state.rules.traits.values()].filter((t) => !t.grantedBy);
const allReinc = () => (canTakeSpecial(special()) ? [...state.rules.reincarnation.values()].filter((t) => hasPastLife(special()) || !t.requiresPastLife || hasTrait(t.id)) : []);

const INDEX = {
  skills: () => allSkills().map((s) => ({ item: s, name: s.name, text: `${s.description ?? ''} ${(s.tags ?? []).map(tagName).join(' ')}` })),
  traits: () => allTraits().map((t) => ({ item: t, name: t.name, text: `${t.description} ${groupName(t)} ${optionNames(t)} ${effectNotes(t).join(' ')}` })),
  reinc: () => allReinc().map((t) => ({ item: t, name: t.name, text: `${t.description} ${t.cheat?.name ?? ''} ${reincGroupName(t)} ${effectNotes(t).join(' ')}` })),
  gear: () => [...state.rules.equipment.values()].filter(isGoods).map((e) => ({ item: e, name: e.name, text: gearFacts(state.rules, e).join(' ') })),
};
/** 探す言葉に合う物が、ほかの欄にいくつあるか。押すと、同じ言葉で探した所へ移る。 */
export function elsewhere(here, query) {
  const go = {
    skills: ['技能', { ...PLAIN.skills, skillQuery: query }],
    traits: ['特徴・欠点', { ...PLAIN.traits, traitQuery: query }],
    reinc: [specialWord(), { ...PLAIN.reinc, reincQuery: query }],
    gear: ['店の品', { ...PLAIN.gear, gearQuery: query }],
  };
  return Object.entries(go).filter(([tab]) => tab !== here).map(([tab, [name, to]]) => ({ name, count: search(INDEX[tab](), query).length, go: () => goPanel({ tab, ...to }) }));
}

/** おすすめは、その欄を開いている間は選び直さない（取るたびに顔ぶれが入れ替わると、見比べられないため）。 */
let advised = { key: '', ch: null };
let lastTab = null;
/** 別の欄から移ってきたら、おすすめを選び直し、前の操作の結果を片づける。 */
function enter(tab) {
  if (lastTab === tab) return;
  advised[tab] = null;
  told = null;
  if (tab !== 'reinc') wish = '';
  lastTab = tab;
}
function advice(tab, make) {
  const { ch } = state;
  const key = JSON.stringify([ch.id, ch.worldId, ch.origin?.type, ch.origin?.fate?.seed, adviceText(ch), ch.kit]);
  if (advised.key !== key || advised.ch !== ch) advised = { key, ch };
  return advised[tab] ??= make();
}
/**
 * おすすめの欄。取ったものは外し、いま取った所にだけ、どこへ入ったかを1行で残す。
 *   best: { list, why }　plainText: 決め手がないときに、見出しに添える文　has(x): 取っているか　row(x, 訳): 1行
 *   own(x): 取っているほうの行で、触りたい順に並べた部品の名前（最後は行そのものの名前）　todo(x): まだ決めていないこと
 */
function bestBlock(id, best, plainText, { has, row, own, todo = () => null }) {
  const rows = best.list.map((x) => {
    if (!has(x)) return row(x, best.why.get(x.id) ?? null);
    const pressed = `r-${own(x).at(-1)}`;
    if (told?.took !== pressed) return null;
    const open = todo(x);
    return h('div', { class: 'took' }, h('p', { role: 'status' }, `「${x.name}」を取りました。${open ? `${open}。` : ''}`),
      h('button', { type: 'button', class: 'text-link', id: `done-${pressed}`, onclick: () => show(own(x)) }, open ? '決める' : '取ったものを見る'));
  }).filter(Boolean);
  return rows.length ? block(`best-${id}`, 'おすすめ', best.why.size ? null : plainText, h('div', { class: 'list' }, rows)) : null;
}
/** 同じ欄の中の行へ移る。ids は、触りたい順に並べた部品の名前。 */
function show(ids) {
  const el = ids.map((x) => document.getElementById(x)).find(Boolean);
  el?.scrollIntoView({ block: 'center' });
  el?.focus({ preventScroll: true });
}
/** 「取っているもの」だけを見ていて、1つもないとき。 */
const nothing = (tab, label) => [h('p', { class: 'empty' }, 'まだ何も取っていません。'), h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', id: 'btn-show-all', onclick: () => goPanel({ tab, ...PLAIN[tab] }) }, label))];
const tagPill = (name) => h('span', { class: 'pill' }, name);
const eg = (list) => list.slice(0, 6).map((x) => x.name).join('、');

// ---------- この世界では使えないもの ----------

const foreign = new Map(); // ほかの世界だけにある技能や品の名前（id → 名前）
const looked = new Set(); // 名前を探し終えたid

/** この世界のルールにない物の名前。元のデータにもなければ、ほかの世界の中を探し、見つかったら描き直す。それまでは（見つからなければ、ずっと）null。 */
export function foreignName(kind, id) {
  const name = state.rules[kind].get(id)?.name ?? state.data[kind][kind].find((x) => x.id === id)?.name ?? foreign.get(id) ?? null;
  if (!name && !looked.has(id)) {
    looked.add(id);
    Promise.all(state.worldList.map((w) => getWorld(w.id).catch(() => null))).then((list) => {
      for (const w of list) for (const x of Object.values(w?.ruleExtensions ?? {}).flat()) if (x?.id && x.name) foreign.set(x.id, x.name);
      if (foreign.has(id)) hold(() => { renderSummary(); renderGuide(); renderProposal(); renderPanel(); });
    });
  }
  return name;
}

/** 登録票に残っているのに、いまの世界や転生のしかたでは使えないもの。kind はルールの中の名前、ids() はそのid。 */
const LEFT = {
  skills: { kind: 'skills', word: () => '技能', ids: () => Object.keys(state.ch.skills).filter((id) => state.ch.skills[id] > 0 && !allSkills().some((s) => s.id === id)) },
  traits: { kind: 'traits', word: () => '特徴', ids: () => state.ch.traits.map((e) => e.id).filter((id) => !allTraits().some((t) => t.id === id)) },
  reinc: { kind: 'reincarnation', word: specialWord, ids: () => state.ch.reincarnation.map((e) => e.id).filter((id) => !allReinc().some((t) => t.id === id)) },
};

function leftovers(tab) {
  const { kind, word, ids } = LEFT[tab];
  const barred = tab === 'reinc' && !canTakeSpecial(special()); // 世界ではなく、転生のしかたのせいで取れない
  return leftBlock(`left-${tab}`, barred ? 'いまの転生のしかたでは使えないもの' : 'この世界では使えないもの',
    `残したままでは冒険に出られません。${barred ? '転生のしかた' : '世界'}を元に戻せば、また使えます。`,
    ids().map((id) => ({
      id,
      name: foreignName(kind, id) ?? `名前の分からない${word()}`,
      value: kind === 'skills' ? points(state.ch.skills[id]) : null,
      drop: (btn) => change(btn, () => { if (kind === 'skills') delete state.ch.skills[id]; else removeTrait({ id }, kind); }),
    })));
}

/** 点検で見つかった、この世界のルールにないもの { kind, id } を、確認事項の行にする。 */
export function leftIssue({ kind, id }) {
  const [tab, { word }] = Object.entries(LEFT).find(([, x]) => x.kind === kind);
  const name = foreignName(kind, id);
  return { level: 'error', text: `この世界では使えない${word()}${name ? `「${name}」` : ''}が残っています`, go: { tab, ...PLAIN[tab], focus: [`drop-${id}`] } };
}

// ---------- 技能 ----------

export function panelSkills() {
  enter('skills');
  const { rules, ch } = state;
  const d = derivedValues(rules, ch);
  const high = new Set(over().map((x) => x.id));
  const all = allSkills();
  const has = (s) => ch.skills[s.id] > 0;
  const shut = (s) => !!s.requires && !hasTrait(s.requires);
  const inTag = (tag) => all.filter((s) => (tag === 'local' ? !(s.tags ?? []).some(tagName) : (s.tags ?? []).includes(tag)));
  const tags = [...Object.keys(state.data.skills.tags), 'local'].map((tag) => ({ tag, name: tagName(tag) ?? 'この世界の技能', list: inTag(tag) })).filter((x) => x.list.length);
  // 近接と射撃は、まるごと戦闘に入っているので、畳んだ見出しには出さない
  const main = tags.filter((x) => !tags.some((y) => y !== x && y.list.length > x.list.length && x.list.every((s) => y.list.includes(s))));
  const row = (s, place = '', o = {}) => skillRow(s, d, place, high, o);
  const rows = (list, place = '', o = {}) => h('div', { class: 'list' }, list.map((s) => row(s, place, o)));
  /** 前提の特徴がなくて取れないものを、その特徴ごとに分ける。 */
  const byNeed = (list) => [...new Set(list.filter(shut).map((s) => s.requires))].map((need) => ({ def: rules.traits.get(need), locked: list.filter((s) => shut(s) && s.requires === need) }));
  /** 分類の中身。前提の特徴がなくて取れないものは、1行にまとめる。 */
  const group = (tag, list, place = '') => [rows(list.filter((s) => !shut(s)), place), byNeed(list).map(({ def, locked }, i) => h('div', { class: 'locked-group' },
    fold({ key: `need-${tag}-${def.id}`, title: `「${def.name}」を取ると使えます`, count: locked.length, eg: eg(locked), body: () => rows(locked, place, { needTold: true }) }),
    addNeedButton(def, i ? `btn-unlock-${def.id}` : `btn-unlock${place ? `-${tag}` : ''}`, { then: `${place ? `${place}-` : ''}sk-${locked[0].id}` })))];
  /** 探した結果。同じ特徴が前提のものが並ぶときは、取るボタンを1つにまとめる。 */
  const found = (list) => {
    const needs = byNeed(list).filter((x) => x.locked.length > 1);
    return [rows(list.filter((s) => !needs.some((x) => x.locked.includes(s))), '', { grouped: true }), needs.map(({ def, locked }) => h('div', { class: 'locked-group' },
      h('p', {}, `「${def.name}」を取ると使えるもの　${locked.length}個`), addNeedButton(def, `btn-unlock-${def.id}`, { then: `sk-${locked[0].id}` }), rows(locked, '', { needTold: true })))];
  };
  const fill = () => {
    const q = state.skillQuery.trim();
    if (q) {
      const near = INDEX.skills();
      return results({ query: q, found: search(near, q), rows: found, near, elsewhere: elsewhere('skills', q), tip: (any) => (!any || leadsTo(q, '前世の知識') ? pastTip(q) : null) });
    }
    const mine = all.filter(has);
    if (state.ownedOnly) return [block('own-skills', `取っている技能 ${mine.length}`, null, mine.length ? rows(mine) : nothing('skills', 'すべての技能を見る')), leftovers('skills')];
    if (state.skillTag !== 'all') { const x = tags.find((t) => t.tag === state.skillTag); return x ? group(x.tag, x.list) : null; }
    const best = advice('skills', () => adviseSkills(rules, ch, ch.origin?.fate?.kit));
    return [
      mine.length ? block('own-skills', `取っている技能 ${mine.length}`, null, rows(mine)) : null,
      leftovers('skills'),
      bestBlock('skills', best, 'どんな冒険でも出番の多いもの', { has, row: (s, why) => row(s, 'r', { why }), own: (s) => [`sk-${s.id}`] }),
      block('all-skills', 'すべての技能', `${all.length}個。分類を押すと開きます`,
        h('div', { class: 'folds' }, main.map((x) => fold({ key: `skills-${x.tag}`, title: x.name, count: x.list.length, mine: x.list.filter(has).length, eg: eg(x.list), body: () => group(x.tag, x.list, x.tag) })))),
    ];
  };
  return [
    h('p', { class: 'hint' }, 'サイコロを3つ振って、合計が技能の数字以下なら成功します。', h('b', {}, '10で半々、12で得意、14でまず成功'), 'です。1ptと2ptは、かじった程度。得意にするなら4pt、本職にするなら8pt以上を使います。能力値が高くても、', [1, 2, 4, 8].map((p) => `${p}ptなら${taught(p, 'easy', 99, rules.core).reach}`).join('、'), 'までしか届きません。灰色は、習わずに試すときの数字。行を押すと内訳が出ます。「救助」「鍵」のような、ふだんの言葉でも探せます。'),
    picker({
      id: 'f-skill-q', label: '技能の分類', query: state.skillQuery, placeholder: '技能を探す',
      group: state.ownedOnly ? 'owned' : state.skillTag,
      groups: [['all', 'すべて'], ['owned', `取っているもの（${all.filter(has).length}）`], ...tags.map((x) => [x.tag, `${x.name}（${x.list.length}）`])],
      set: (x) => { if (x.query !== undefined) state.skillQuery = x.query; if (x.group) { state.ownedOnly = x.group === 'owned'; state.skillTag = state.ownedOnly ? 'all' : x.group; } },
      fill,
    }),
  ];
}

/** 前提になっている特徴 def を、その場で取るボタン。say(名前) はボタンの文、main は行の中心の操作の代わりに出すとき、then は取ったあとに選んでおく部品の名前。 */
function addNeedButton(def, id, { say = (name) => `${name}を取る`, main = false, then = null } = {}) {
  const cost = traitCost(def, { level: def.minLevel ?? 1, option: '' });
  const btn = h('button', { type: 'button', class: 'btn small', id, 'data-main': main ? '' : null, 'data-then': then, onclick: () => change(btn, () => addTrait(def, 'traits')) }, `${say(`「${def.name}」`)}（${points(cost)}）`);
  return btn;
}

/** 前世の仕事や学問の言葉で探したとき：それを自分だけの技能にする道。移った先で取ると、探した言葉が専門の欄に入る。 */
function pastTip(query) {
  if (isPlayed() || !canTakeSpecial(special()) || !hasPastLife(special()) || hasTrait('past_knowledge') || !state.rules.reincarnation.has('past_knowledge')) return null;
  const go = () => {
    goIssue({ go: { tab: 'reinc', ...PLAIN.reinc, reincQuery: state.rules.reincarnation.get('past_knowledge').name, focus: ['tr-past_knowledge'] } });
    wish = query.slice(0, 60);
  };
  return h('p', { class: 'hint' }, `「${query}」が前世の仕事や学問なら、`, h('button', { type: 'button', class: 'text-link', id: 'btn-past', onclick: go }, '転生技能の「前世の知識」'), 'を取ると、自分だけの技能にできます。');
}

/** 技能の1行。place は出す場所（同じ技能が2か所に出ても、部品の名前がぶつからないようにする）。needTold は前提の特徴を見出しに書いてあるとき、grouped は分類の名前を添えるとき、why はおすすめする訳。 */
function skillRow(s, d, place, high, { needTold = false, grouped = false, why = null }) {
  const { ch, rules } = state;
  const id = `${place ? `${place}-` : ''}sk-${s.id}`;
  const pts = ch.skills[s.id] ?? 0;
  const locked = s.requires && !hasTrait(s.requires);
  const sum = valueParts(rules, ch, s.id, d);
  const sel = h('select', { id, 'data-main': '', 'aria-label': `${s.name}に使うポイント` });
  const cap = isPlayed() ? Infinity : state.rules.core.creation.skillValueCap;
  const steps = isPlayed() || cap > 20 ? [...POINT_STEPS, 28, 32, 36, 40] : POINT_STEPS; // 技能の上限が高い世界では、作るときから大きく注げる
  for (const p of steps.includes(pts) ? steps : [...steps, pts].sort((a, b) => a - b)) {
    const v = p ? skillValue(rules, { ...ch, skills: { ...ch.skills, [s.id]: p } }, s.id, d) : null;
    const tooHigh = p > 0 && p !== pts && v !== null && v > cap;
    sel.append(h('option', { value: p, selected: p === pts, disabled: tooHigh }, p ? `${p}pt${v !== null ? `（${v}）` : ''}${tooHigh ? ' 上限超え' : ''}` : pts ? '習得をやめる' : '習得する'));
  }
  sel.addEventListener('change', () => {
    const v = Number(sel.value);
    change(sel, () => { if (v) ch.skills[s.id] = v; else delete ch.skills[s.id]; }, { took: id });
  });
  const tier = effectiveDifficulty(rules, ch, s);
  const tiers = `${DIFF_NAME[s.difficulty]}${tier !== s.difficulty ? `→${DIFF_NAME[tier]}（天賦の才）` : ''}`;
  const using = sum && sum.using !== sum.total ? sum.using : null;
  return itemRow({
    id,
    cls: pts ? 'owned' : locked && !needTold ? 'needs' : '',
    name: s.name,
    reason: why,
    meta: [h('span', { class: 'meta' }, `${ATTR_NAME[s.attr]}・${tiers}`), s.source === 'past_knowledge' ? h('span', { class: 'meta' }, '4ptまで無償') : null, grouped ? (s.tags ?? []).map(tagName).filter(Boolean).slice(0, 2).map(tagPill) : null],
    value: h('span', { class: `value${pts ? '' : ' untrained'}` }, sum ? sum.total : pts ? '—' : h('small', {}, '未習得'), using !== null && pts ? h('small', {}, `いまの道具で${using}`) : null),
    controls: locked && !needTold ? addNeedButton(rules.traits.get(s.requires), id, { say: (name) => `先に${name}を取る`, main: true }) : needTold ? null : sel,
    desc: s.description ?? '',
    why: [
      high.has(s.id) || told?.place === id ? capNote(id, high.has(s.id) ? over().filter((x) => x.id === s.id) : []) : null,
    ].filter(Boolean),
    detail: [
      sum ? h('p', {}, h('b', {}, '数字の内訳　'), sumText(sum.parts, sum.total)) : h('p', {}, '習わないと使えない技能です。'),
      sum?.gear.length ? h('p', {}, h('b', {}, '道具　'), `${sum.gear.map((g) => `${g.name}${signed(g.value)}`).join('、')}。いまの持ち物で使うと${sum.using}`) : null,
      h('p', {}, h('b', {}, 'もとになる能力　'), `${ATTR_NAME[s.attr]}。覚えやすさは「${TIER_NAME[tier]}」${(s.tags ?? []).length ? `。分類は${s.tags.map(tagName).filter(Boolean).join('・')}` : ''}`),
    ],
  });
}

/** 「敏捷12、使った4pt+1 で 13」のような文。 */
const sumText = ([first, ...rest], total) => `${first.name}${first.value}${rest.map((p) => `、${p.name}${signed(p.value)}`).join('')} で ${total}`;

// ---------- 特徴と転生技能 ----------

/** 説明文に書いていない効き目を、付ける前に読める文にする。もう選んであるときは（option）、選んだ物の分だけにする。 */
function effectNotes(def, option = null) {
  const notes = [];
  const silver = silverNote(state.world, def.description);
  if (silver) notes.push(silver.slice(1, -1));
  const hidden = (def.effects ?? []).filter((e) => e.type === 'skill').map((e) => [state.rules.skills.get(e.target)?.name, e]).filter(([n]) => n && !def.description.includes(n));
  if (hidden.length) notes.push(`技能：${hidden.map(([n, e]) => `${n}${signed(e.value)}${e.perLevel ? '×レベル' : ''}`).join('、')}`);
  const mine = (list) => (option ? list.filter(([o]) => o === option) : list);
  const label = (o) => def.options?.find((x) => x.id === o)?.label ?? o;
  const amount = (e) => {
    if (e.valueByOption) return mine(Object.entries(e.valueByOption)).map(([o, v]) => (option ? signed(v) : `${label(o)}は${signed(v)}`)).join('、');
    return e.value ? `${signed(e.value)}${e.perLevel ? '×レベル' : ''}` : '';
  };
  for (const e of def.effects ?? []) {
    if (e.type === 'situational') notes.push(`場面によって：${e.applies}${amount(e) ? ` ${amount(e)}` : ''}`);
    if (e.type === 'power') notes.push(`使いどころ：${e.note ?? e.when}`);
    if (e.type === 'gear') {
      const facts = (e.item ? [[null, e.item]] : mine(Object.entries(e.itemByOption))).map(([o, id]) => [o, state.rules.equipment.get(id)]).filter(([, item]) => item)
        .map(([o, item]) => `${o && label(o) !== item.name ? `${label(o)}：` : ''}${gearFacts(state.rules, { ...item, notes: null }).filter((x) => !o || !label(o).includes(x)).join('、')}`);
      notes.push(...facts.filter((x) => x && !def.description.includes(x)));
    }
    if (e.type === 'urge') {
      const mod = amount({ valueByOption: e.modifierByOption, value: e.modifier });
      notes.push(`誘惑に負けそうになる場面：${e.when}。${ATTR_NAME[e.check] ?? e.check}で判定し${mod ? `（${mod}）` : ''}、失敗すると${e.onFail ?? '、そのとおりにしてしまう'}`);
    }
  }
  return notes;
}

/** 決めごとの文（PC同士のときの扱い）を、画面の言葉にする。 */
const versusText = (t) => t.replaceAll('相手PC', '相手').replaceAll('PC同士', '参加者どうし').replaceAll('PC', '参加者');

/** 値段の短い書き方（「10pt」「5〜20pt」）。 */
function costRange(def) {
  const list = def.options ? def.options.map((o) => o.cost) : def.costPerLevel ? [def.minLevel ?? 1, def.maxLevel].map((level) => traitCost(def, { level })) : [def.cost ?? 0];
  const [a, b] = [list[0], list.at(-1)];
  return a === b ? points(a) : `${a < 0 ? `−${-a}` : a}〜${points(b)}`;
}
/** 選び方ごとの値段。 */
function costList(def) {
  if (def.options) return new Set(def.options.map((o) => o.cost)).size === 1 ? `${def.options.map((o) => o.label).join('、')}から1つ（どれも${points(def.options[0].cost)}）` : def.options.map((o) => `${o.label} ${points(o.cost)}`).join('、');
  if (def.costPerLevel) return `レベル${def.minLevel ?? 1}で${points(traitCost(def, { level: def.minLevel ?? 1 }))}、1上げるごとに${points(def.costPerLevel)}（${def.maxLevel}まで）`;
  return null;
}

/** 特徴・転生技能の1行。listKey は 'traits' か 'reincarnation'。 */
function traitRow(def, listKey, place, high, { grouped = false, why = null } = {}) {
  const pre = place ? `${place}-` : '';
  const id = `${pre}tr-${def.id}`;
  const entry = state.ch[listKey].find((e) => e.id === def.id);
  const owned = !!entry;
  const shut = whyShut(def, listKey, owned);
  const rival = [...state.ch.traits, ...state.ch.reincarnation].map((e) => traitDef(e.id)).find((x) => x && x.id !== def.id && (def.excludes?.includes(x.id) || x.excludes?.includes(def.id)));
  const need = def.requiresTrait && !hasTrait(def.requiresTrait) ? state.rules.traits.get(def.requiresTrait) : null;
  const box = h('input', { type: 'checkbox', id, 'data-main': '', checked: owned, disabled: !!shut, 'aria-label': `${def.name}を取る` });
  box.addEventListener('change', async () => {
    if (box.checked) { change(box, () => { addTrait(def, listKey, def.id === 'past_knowledge' ? wish : ''); wish = ''; }, { took: id }); return; }
    const lost = lostWith(def);
    if (lost.length && await askChoice({ title: `「${def.name}」を外すと、次のものも外れます`, body: [h('ul', { class: 'lost' }, lost.map((x) => h('li', {}, x)))], options: [{ id: 'yes', label: '外す', danger: true }] }) !== 'yes') { box.checked = true; return; }
    change(box, () => removeTrait(def, listKey));
  });
  const open = owned ? unsettled(def, entry) : null;
  const cost = owned ? traitCost(def, entry) : null;
  const asks = owned && (def.options || def.requiresDetail || targetsOf(state.rules, def));
  const pvp = def.pvp ? h('details', { class: 'versus' }, h('summary', {}, '参加者どうしで争うとき'), h('p', {}, versusText(def.pvp))) : null;
  const prices = costList(def);
  return itemRow({
    id,
    cls: `${owned ? 'owned' : ''}${listKey === 'reincarnation' ? ' reinc' : ''}${open ? ' todo' : ''}`,
    name: def.name,
    reason: why,
    meta: grouped ? tagPill(listKey === 'traits' ? groupName(def) : reincGroupName(def)) : null,
    value: h('span', { class: `value cost${(cost ?? def.cost ?? def.costPerLevel ?? def.options?.[0]?.cost ?? 0) < 0 ? ' neg' : ''}` }, owned && !(def.options && !entry.option) ? points(cost) : costRange(def)),
    controls: h('label', { class: 'take' }, box, owned ? '取った' : '取る'),
    sub: owned ? [asks ? h('span', { class: 'todo-mark', hidden: !open }, open) : null, ...choices(def, entry, pre), ...skillLinks(def, entry, pre)].filter(Boolean) : [],
    desc: def.description,
    why: [
      need ? h('div', { class: 'needs-too' }, h('span', {}, `「${need.name}」がないと使えません`), addNeedButton(need, `${pre}need-${def.id}`, { say: (name) => `${name}も取る` })) : null,
      rival ? h('span', {}, `「${rival.name}」とは一緒に取れません`) : null,
      shut ? h('span', {}, shut) : null,
      owned ? capNote(id, high.filter((x) => raises(def, listKey, x))) : null,
    ].filter(Boolean),
    detail: [effectNotes(def, entry?.option || null).map((n) => h('p', {}, n)), def.group === 'relic' && def.kind === 'advantage' ? h('p', {}, '物なので、冒険の中で盗まれたり失くしたりすることがあります。') : null, prices ? h('p', {}, h('b', {}, 'ポイント　'), prices) : null, pvp],
  });
}

/** 上限を超えた技能 x は、この特徴がなければ、いまより低いか。 */
const raises = (def, listKey, x) => {
  const without = { ...state.ch, [listKey]: state.ch[listKey].filter((e) => e.id !== def.id) };
  return (skillValue(state.rules, without, x.id) ?? 0) < x.value;
};

/** 付けたのに、まだ決めていないこと。なければ null。 */
function unsettled(def, entry) {
  if (def.options && !def.options.some((o) => o.id === entry.option)) return 'どれかを選んでください。選ぶまで0ptです';
  const targets = targetsOf(state.rules, def);
  if (targets) return targets.some((t) => t.id === entry.detail) ? null : '何に効かせるかを選んでください';
  return def.requiresDetail && !String(entry.detail ?? '').trim() ? '中身を書いてください' : null;
}

/** その特徴を外すと、いっしょに外れるもの。 */
function lostWith(def) {
  const { ch } = state;
  const spent = [...state.rules.skills.values()].filter((s) => s.requires === def.id && ch.skills[s.id] > 0).map((s) => `技能「${s.name}」（${ch.skills[s.id]}pt）`);
  const entry = ch.reincarnation.find((e) => e.id === def.id);
  const own = def.id === 'past_knowledge' && entry?.detail ? ch.customSkills.find((s) => s.id === entry.customSkillId) : null;
  return own ? [...spent, `技能「${own.name}」（${ch.skills[own.id] ?? 0}pt）`] : spent;
}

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

/**
 * 特徴が効く技能への案内。付けただけでは習得したことにならないので、どの技能に何が付くか、
 * いま使えるかを見せて、その技能を選ぶ場所へ移れるようにする。
 */
function skillLinks(def, entry, pre) {
  const level = entry.level ?? (def.costPerLevel ? def.minLevel ?? 1 : 0);
  const link = (key, text, to) => h('button', { type: 'button', class: 'filter', 'data-link': key, onclick: () => goPanel({ tab: 'skills', skillTag: 'all', skillQuery: '', ownedOnly: false, ...to }) }, text);
  const toTag = (tag, text) => link(tag, text, { skillTag: tag });
  const toSkill = (id, value) => {
    const sk = skillDef(state.rules, state.ch, id);
    if (!sk || !value) return null;
    const now = state.ch.skills[id] ? '' : skillValue(state.rules, state.ch, id) === null ? '：習得すると使える' : '：未習得でも使える';
    return link(id, `${sk.name} ${signed(value)}${now}`, { skillQuery: sk.name });
  };
  const tags = state.data.skills.tags;
  return (def.effects ?? []).map((e) => {
    const v = e.perLevel ? (e.value ?? 0) * level : e.value ?? 0;
    if (e.type === 'unlock' && !tags[e.target]) return link(e.target, `${skillDef(state.rules, state.ch, e.target)?.name}${state.ch.skills[e.target] ? '' : '：習得すると使える'}`, { skillQuery: skillDef(state.rules, state.ch, e.target)?.name ?? '' });
    if (e.type === 'unlock') return h('button', { type: 'button', class: 'btn small', id: `${pre}btn-to-${e.target}`, onclick: () => goPanel({ tab: 'skills', skillTag: e.target, skillQuery: '', ownedOnly: false }) }, `習得する${tags[e.target] ?? '技能'}を選ぶ`);
    if (e.type === 'skill') return toSkill(e.target, v);
    if (e.type === 'chosenSkill' && entry.detail) return toSkill(entry.detail, v);
    if (e.type === 'tag' && v) return toTag(e.target, `${tags[e.target]}の技能すべて ${signed(v)}`);
    if (e.type === 'skillCostTier' && tags[entry.detail]) return toTag(entry.detail, `${tags[entry.detail]}の技能が習得しやすくなる`);
    if (e.type === 'customSkill' && entry.customSkillId) return link(entry.customSkillId, `${skillDef(state.rules, state.ch, entry.customSkillId)?.name ?? '前世の専門'}にポイントを使う`, { skillQuery: skillDef(state.rules, state.ch, entry.customSkillId)?.name ?? '' });
    return null;
  }).filter(Boolean);
}

/** 付けた特徴の、選ぶ物・レベル・対象・中身。名前のすぐ下に並べる。 */
function choices(def, entry, pre) {
  const out = [];
  const pick = (id, label, options, value, set) => {
    const sel = h('select', { id: `${pre}${id}-${def.id}`, 'aria-label': `${def.name}の${label}` }, options.map((o) => h('option', { ...o, selected: o.value === value }, o.label)));
    sel.addEventListener('change', () => change(sel, () => set(sel.value)));
    out.push(sel);
    return sel;
  };
  if (def.options) {
    pick('opt', '選択', [
      ...(def.options.some((o) => o.id === entry.option) ? [] : [{ value: '', label: '選ぶ' }]),
      ...def.options.map((o) => ({ value: o.id, label: `${o.label}（${points(o.cost)}）`, disabled: heavier(def, { option: o.id }) })),
    ], entry.option, (v) => { entry.option = v; }).disabled = !!entry.lost || (isPlayed() && isWealth(def));
  }
  if (def.costPerLevel) {
    const from = def.minLevel ?? 1;
    pick('lv', 'レベル', Array.from({ length: def.maxLevel - from + 1 }, (_, i) => from + i).map((lv) => ({ value: String(lv), label: `レベル${lv}（${points(traitCost(def, { level: lv }))}）`, disabled: heavier(def, { level: lv }) })),
      String(entry.level ?? from), (v) => { entry.level = Number(v); });
  }
  const targets = targetsOf(state.rules, def);
  if (targets) pick('target', '対象', [{ value: '', label: '何に効かせるかを選ぶ' }, ...targets.map((t) => ({ value: t.id, label: t.name }))], entry.detail, (v) => { entry.detail = v; });
  else if (def.requiresDetail) out.push(detailInput(def, entry, pre));
  return out;
}

const DETAIL_EG = {
  past_knowledge: '前世の分野（例：薬学、機械工学）', contacts: 'どんな知人か（例：港の盗賊ギルド）', patron: '後ろ盾は誰か（例：辺境伯の家）', divine_favor: 'どの神か（例：旅の神）',
  animal_companion: 'どんな獣か（例：灰色の犬 ロウ）', retainer: 'どんな人か（例：口の悪い執事）', vow: 'どんな誓いか（例：肉を食べない）', enemy: '誰に狙われているか（例：元同僚の剣士）',
  fanaticism: '何を信じているか（例：太陽の教団）', bad_reputation: 'どんな噂か（例：仲間を見捨てた）', phobia: '何が怖いか（例：高い所）', addiction: '何をやめられないか（例：酒）',
  cursed: 'どんな呪いか（例：鏡に映らない）', secret: 'どんな秘密か（例：王家の血を引く）', duty: '誰への務めか（例：故郷の教会）', dependent: '誰を守るのか（例：病気の妹）', odd_habit: 'どんな癖か（例：数を数える）',
};

function detailInput(def, entry, pre) {
  const input = h('input', { class: 'inline-input', id: `${pre}detail-${def.id}`, 'data-detail': def.id, value: entry.detail ?? '', maxlength: 60, placeholder: DETAIL_EG[def.id] ?? '中身を書く', 'aria-label': `${def.name}の中身`, autocomplete: 'off' });
  input.addEventListener('input', () => {
    entry.detail = input.value;
    if (def.id === 'past_knowledge') {
      const cs = state.ch.customSkills.find((s) => s.id === entry.customSkillId);
      if (cs) cs.name = makePastKnowledgeSkill(input.value || '前世の専門').name;
    }
    commit({ panel: false });
    // 同じ特徴が2か所に出ているときは、もう片方もそろえる
    for (const x of document.querySelectorAll('[data-detail]')) {
      if (x.dataset.detail !== def.id) continue;
      if (x !== input) x.value = input.value;
      const row = x.closest('.item');
      const open = unsettled(def, entry);
      row.classList.toggle('todo', !!open);
      const mark = row.querySelector('.todo-mark');
      mark.hidden = !open;
      mark.textContent = open ?? '';
    }
  });
  return input;
}

/** 特徴・転生技能を付ける。選ぶ物があるときは、まだ選んでいない形で付ける（勝手に決めない）。detail は、中身の欄に入れておく言葉。 */
export function addTrait(def, listKey, detail = '') {
  const entry = { id: def.id };
  if (def.options) entry.option = '';
  if (def.costPerLevel) entry.level = def.minLevel ?? 1;
  if (def.requiresDetail) entry.detail = detail;
  if (def.id === 'past_knowledge') {
    entry.customSkillId = PAST_KNOWLEDGE_SKILL_ID;
    state.ch.customSkills = state.ch.customSkills.filter((s) => s.id !== PAST_KNOWLEDGE_SKILL_ID);
    state.ch.customSkills.push(makePastKnowledgeSkill(detail || '前世の専門'));
    state.ch.skills[PAST_KNOWLEDGE_SKILL_ID] = 4;
  }
  state.ch[listKey].push(entry);
}

export function removeTrait(def, listKey) {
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

const KINDS = [['advantage', '有利な特徴'], ['disadvantage', '欠点']];
const RELIC_HINT = {
  advantage: '店では買えない強い品を、ポイントで持って始めます。物なので、冒険の中で盗まれたり失くしたりすることがあります。失くすと効き目が止まり、取り返すと戻ります。売ったり人に渡したりはできません。',
  disadvantage: '呪われた品は、外せず、売れず、捨てても戻ってきます。冒険の中で呪いを解くと欠点が消え、もらっていたポイントは、あとの成長ポイントから少しずつ返します。',
};

export function panelTraits() {
  enter('traits');
  const { rules, ch } = state;
  const all = allTraits();
  const high = over();
  const { lowered } = pointBreakdown(rules, ch);
  const lim = rules.core.creation.disadvantageLimit - lowered;
  const back = ch.traits.reduce((n, e) => n + Math.min(0, rules.traits.has(e.id) ? traitCost(rules.traits.get(e.id), e) : 0), 0);
  const rows = (list, place = '', grouped = false) => h('div', { class: 'list' }, list.map((t) => traitRow(t, 'traits', place, high, { grouped })));
  const keys = [...Object.keys(state.data.traits.groups ?? {}), 'local'];
  const of = (kind, g) => all.filter((t) => t.kind === kind && (g === 'local' ? !keys.includes(t.group) : t.group === g));
  const groups = Object.fromEntries(KINDS.map(([kind]) => [kind, keys.map((g) => ({ g, list: of(kind, g) })).filter((x) => x.list.length).map((x) => ({ ...x, name: groupName(x.list[0]) }))]));
  const relicHint = (kind, g) => (g === 'relic' ? h('p', { class: 'hint' }, RELIC_HINT[kind]) : null);
  const note = { advantage: 'ポイントを使って買います', disadvantage: isPlayed() ? '冒険に出たあとは、新しく取れません' : `取るとポイントが戻ります（いま${points(back)}、${points(lim)}まで${lowered ? `。能力値を下げて戻した${-lowered}ptも、合わせて数えます` : ''}）` };
  const byKind = (list, grouped = false) => KINDS.map(([kind, name]) => [name, list.filter((t) => t.kind === kind)]).filter(([, x]) => x.length).map(([name, x]) => h('section', { class: 'pick-block' }, h('h4', {}, name), rows(x, '', grouped)));
  const mine = all.filter((t) => hasTrait(t.id));
  const own = () => block('own-traits', `取っている特徴・欠点 ${mine.length}`, null, mine.length ? byKind(mine) : nothing('traits', 'すべての特徴・欠点を見る'));
  const fill = () => {
    const q = state.traitQuery.trim();
    if (q) { const near = INDEX.traits(); return results({ query: q, found: search(near, q), rows: (list) => byKind(list, true), near, elsewhere: elsewhere('traits', q) }); }
    if (state.traitGroup === 'owned') return [own(), leftovers('traits')];
    if (state.traitGroup !== 'all') {
      const list = state.traitGroup === 'kind' ? all.filter((t) => t.kind === state.traitKind) : of(state.traitKind, state.traitGroup);
      return [relicHint(state.traitKind, state.traitGroup), rows(list)];
    }
    const best = advice('traits', () => adviseTraits(rules, ch, 'traits', (t) => !whyShut(t, 'traits', false)));
    return [
      mine.length ? own() : null,
      leftovers('traits'),
      bestBlock('traits', best, '初めてでも動かしやすいもの', bestRow('traits', high)),
      KINDS.map(([kind, name]) => block(`all-${kind}`, name, note[kind],
        h('div', { class: 'folds' }, groups[kind].map((x) => fold({ key: `${kind}-${x.g}`, title: x.name, count: x.list.length, mine: x.list.filter((t) => hasTrait(t.id)).length, eg: eg(x.list), body: () => [relicHint(kind, x.g), rows(x.list, x.g)] }))))),
    ];
  };
  return [
    h('p', { class: 'hint' }, '生まれつきの強みと弱みです。「場面によって」と書いてある効き目は、当てはまる判定のときに自動で足されます。誘惑に負けそうになる欠点は、決まった場面で判定を求められます。'),
    picker({
      id: 'f-trait-q', label: '特徴の分類', query: state.traitQuery, placeholder: '特徴・欠点を探す',
      group: ['all', 'owned'].includes(state.traitGroup) ? state.traitGroup : `${state.traitKind}:${state.traitGroup}`,
      groups: [['all', 'すべて'], ['owned', `取っているもの（${mine.length}）`], ...KINDS.map(([kind, name]) => [name, [[`${kind}:kind`, `${name}すべて（${all.filter((t) => t.kind === kind).length}）`], ...groups[kind].map((x) => [`${kind}:${x.g}`, `${x.name}（${x.list.length}）`])]])],
      set: (x) => {
        if (x.query !== undefined) state.traitQuery = x.query;
        if (!x.group) return;
        const [a, b] = x.group.split(':');
        state.traitGroup = b ?? a;
        if (b) state.traitKind = a;
      },
      fill,
    }),
  ];
}

/** おすすめの特徴・転生技能の行と、取ったあとに決める所。 */
const bestRow = (listKey, high) => ({
  has: (t) => hasTrait(t.id),
  row: (t, why) => traitRow(t, listKey, 'r', high, { why }),
  own: (t) => [`opt-${t.id}`, `target-${t.id}`, `detail-${t.id}`, `lv-${t.id}`, `tr-${t.id}`],
  todo: (t) => unsettled(t, state.ch[listKey].find((e) => e.id === t.id)),
});

export function panelReinc() {
  enter('reinc');
  const { rules, ch } = state;
  const used = ch.reincarnation.reduce((s, e) => s + (rules.reincarnation.has(e.id) ? traitCost(rules.reincarnation.get(e.id), e) : 0), 0);
  const lim = state.rules.core.creation.reincarnationLimit;
  const word = specialWord();
  if (!canTakeSpecial(special())) {
    return [h('div', { class: 'reinc-banner' }, h('b', {}, '現地人は転生技能を取れません。'), ' 取りたいときは、「経緯」の欄で転生のしかたを変えてください。'), leftovers('reinc')];
  }
  const all = allReinc();
  const high = over();
  const rows = (list, place = '', grouped = false) => h('div', { class: 'list' }, list.map((t) => traitRow(t, 'reincarnation', place, high, { grouped })));
  const groups = [...new Set([...Object.keys(state.data.reincarnation.groups), ...all.map((t) => t.group)])].map((g) => ({ g, list: all.filter((t) => t.group === g) })).filter((x) => x.list.length).map((x) => ({ ...x, name: reincGroupName(x.list[0]) }));
  const mine = all.filter((t) => hasTrait(t.id));
  const own = () => block('own-reinc', `取っている${word} ${mine.length}`, null, mine.length ? rows(mine) : nothing('reinc', `すべての${word}を見る`));
  const fill = () => {
    const q = state.reincQuery.trim();
    if (q) { const near = INDEX.reinc(); return results({ query: q, found: search(near, q), rows: (list) => rows(list, '', true), near, elsewhere: elsewhere('reinc', q) }); }
    if (state.reincGroup === 'owned') return [own(), leftovers('reinc')];
    if (state.reincGroup !== 'all') return rows(all.filter((t) => t.group === state.reincGroup));
    const best = isPlayed() ? { list: [], why: new Map() } : advice('reinc', () => adviseTraits(rules, ch, 'reincarnation'));
    return [
      mine.length ? own() : null,
      leftovers('reinc'),
      bestBlock('reinc', best, '初めてでも使いやすいもの', bestRow('reincarnation', high)),
      block('all-reinc', `すべての${word}`, `${all.length}個。分類を押すと開きます`,
        h('div', { class: 'folds' }, groups.map((x) => fold({ key: `reinc-${x.g}`, title: x.name, count: x.list.length, mine: x.list.filter((t) => hasTrait(t.id)).length, eg: eg(x.list), body: () => rows(x.list, x.g) })))),
    ];
  };
  return [
    h('div', { class: 'reinc-banner' },
      h('b', {}, `${word}はキャラクター作成時にしか取れません。`),
      ` 冒険の途中で新しく覚えることはできず、レベルのあるものだけ、あとから強くできます。合わせて${lim}ptまで（現在 `,
      h('span', { class: 'num' }, used), 'pt）。'),
    picker({
      id: 'f-reinc-q', label: `${word}の分類`, query: state.reincQuery, placeholder: `${word}を探す`,
      group: state.reincGroup,
      groups: [['all', 'すべて'], ['owned', `取っているもの（${mine.length}）`], ...groups.map((x) => [x.g, `${x.name}（${x.list.length}）`])],
      set: (x) => { if (x.query !== undefined) state.reincQuery = x.query; if (x.group) state.reincGroup = x.group; },
      fill,
    }),
  ];
}
