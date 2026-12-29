// 登録票の、選ぶ欄：能力値・技能・特徴と欠点・転生技能。
import { skillValue, derivedValues, skillDef, traitCost, hasPastLife, canTakeSpecial, effectiveDifficulty, targetsOf } from '../../engine/points.mjs';
import { gearFacts, silverNote } from '../../engine/gear.mjs';
import { makePastKnowledgeSkill, PAST_KNOWLEDGE_SKILL_ID, originDefOf } from './suggest.mjs';
import { h } from '../dom.mjs';
import { POINT_STEPS, ATTR_NAME, DIFF_NAME, state, commit, fmtSigned, renderPanel, goPanel, stepper, isPlayed } from './main.mjs';

export function panelAttrs() {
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

export function hasTrait(id) {
  return state.ch.traits.some((t) => t.id === id) || state.ch.reincarnation.some((t) => t.id === id);
}

export function panelSkills() {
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

export function addTrait(def, listKey) {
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

export function panelTraits() {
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

export function panelReinc() {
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
