// 登録票の「おすすめ」と、技能の値の内訳。計算だけで、画面は持たない（lists.mjs が使う）。
import { derivedValues, skillValue, skillDef, skillOffset, taught, effectiveDifficulty, grantedTraits, canTakeSpecial, hasPastLife, targetsOf } from '../../engine/points.mjs';
import { gearBonus, outfit } from '../../engine/gear.mjs';
import { readText } from './words.mjs';

const level = (def, entry) => entry.level ?? (def.costPerLevel ? def.minLevel ?? 1 : 0);
const amount = (e, def, entry) => (e.valueByOption ? e.valueByOption[entry.option] ?? 0 : (e.value ?? 0) * (e.perLevel ? level(def, entry) : 1));

/** 付いている特徴・転生技能 [{ def, entry }]。転生のしかたで自動で付くものも入る。 */
const owned = (rules, ch) => [
  ...grantedTraits(rules, ch).map((def) => ({ def, entry: { id: def.id } })),
  ...ch.traits.map((entry) => ({ def: rules.traits.get(entry.id), entry })),
  ...ch.reincarnation.map((entry) => ({ def: rules.reincarnation.get(entry.id), entry })),
].filter((x) => x.def);

/** 特徴の効果 e が、その技能の値を変えるか。 */
const raises = (e, entry, skill) => (e.type === 'skill' && e.target === skill.id) || (e.type === 'tag' && (skill.tags ?? []).includes(e.target)) || (e.type === 'chosenSkill' && entry.detail === skill.id);

/**
 * 技能の値が、何でできているか。{ total, parts: [{ name, value }], gear: [{ name, value }], using }
 * total は登録票に出している値（engine/points.mjs の skillValue と同じ）。using は、いまの道具で使うときの値。使えない技能なら null。
 */
export function valueParts(rules, ch, id, derived = derivedValues(rules, ch)) {
  const def = skillDef(rules, ch, id);
  const total = skillValue(rules, ch, id, derived);
  if (total === null) return null;
  const attr = [...rules.core.attributes, ...rules.core.derived].find((a) => a.id === def.attr)?.name ?? '';
  const points = ch.skills[id] ?? 0;
  const base = derived[def.attr];
  const parts = [{ name: attr, value: base }];
  if (points) parts.push({ name: `使った${points}pt`, value: skillOffset(points, effectiveDifficulty(rules, ch, def), rules.core) });
  else if (def.default) parts.push({ name: '習っていない分', value: rules.core.skillCost.untrainedPenalty });
  const { value: got, reach } = taught(points, effectiveDifficulty(rules, ch, def), base, rules.core);
  const short = points || def.default ? got - parts.reduce((n, p) => n + p.value, 0) : 0;
  if (short) parts.push({ name: `${points ? `${points}pt` : '習わず'}で届くのは${reach}まで`, value: short });
  const mine = owned(rules, ch);
  for (const { def: t, entry } of mine) {
    const v = (t.effects ?? []).filter((e) => raises(e, entry, def)).reduce((n, e) => n + amount(e, t, entry), 0);
    if (v) parts.push({ name: t.name, value: v });
  }
  // 残りは、習っていなくても一定の腕前になる特徴（武器マスター）の分
  const rest = total - parts.reduce((n, p) => n + p.value, 0);
  if (rest) parts.push({ name: mine.find(({ def: t }) => (t.effects ?? []).some((e) => e.type === 'skillFloor' && e.tags.some((x) => (def.tags ?? []).includes(x))))?.def.name ?? 'そのほか', value: rest });
  const gear = gearBonus(rules, ch, id);
  return { total, parts, gear: gear.parts, using: total + gear.value };
}

/** 作成時の上限を超えた技能 [{ id, name, value }]。 */
export function overCap(rules, ch, cap) {
  const d = derivedValues(rules, ch);
  return Object.keys(ch.skills).filter((id) => ch.skills[id] > 0).map((id) => ({ id, name: skillDef(rules, ch, id)?.name, value: skillValue(rules, ch, id, d) })).filter((x) => x.name && x.value > cap);
}

// ---------- おすすめ ----------

/** 決め手がまだ何もない人に出す、どんな冒険でも出番のあるもの。 */
const FIRST = {
  skills: ['observation', 'persuasion', 'stealth', 'first_aid', 'climbing', 'streetwise', 'insight', 'survival', 'brawling', 'negotiation'],
  traits: ['luck', 'combat_reflexes', 'acute_vision', 'charisma', 'eidetic_memory', 'curious', 'hero_complex', 'gluttony', 'stubborn'],
  reincarnation: ['appraisal_eye', 'omni_lingual', 'pocket_dimension', 'past_knowledge', 'regeneration', 'gifted', 'hero_aptitude', 'spirit_contract'],
};

/** 点を足していく入れ物。ok(def) に合わない物は数えない。why は、いちばん点の高い決め手を残す。 */
function scorer(map, ok) {
  const score = new Map();
  const add = (id, points, why = null) => {
    const def = map.get(id);
    if (!def || !ok(def)) return;
    const x = score.get(id) ?? { def, points: 0, top: 0, why: null };
    score.set(id, { def, points: x.points + points, ...(points > x.top ? { top: points, why } : { top: x.top, why: x.why }) });
  };
  return { score, add };
}

/** 点の高い順に選んで { list: [定義], why: Map(id → おすすめする訳の短い文) } にする。 */
function ranked(score, pick) {
  const list = pick([...score.values()].sort((a, b) => b.points - a.points));
  return { list: list.map((x) => x.def), why: new Map(list.filter((x) => x.why).map((x) => [x.def.id, x.why])) };
}

/** おすすめの手がかりになる文：人物像、前世の職業、いまの身分。引いた境遇の名前は、別に数えるので入れない。 */
export const adviceText = (ch) => [ch.concept, ch.origin?.past?.occupation, ch.origin?.present?.standing === ch.origin?.fate?.job?.name ? '' : ch.origin?.present?.standing].filter(Boolean).join('。');

/** 文に書いてある言葉に合う物と、合わない物。性格の欠点（人見知りなど）を取っていれば、それも書いてあるものとして読む。 */
function fromText(ch, mine, defs) {
  const names = defs.map((d) => d.name);
  const { hits, off } = readText(adviceText(ch), names);
  const nature = readText(mine.filter((d) => d.kind === 'disadvantage').map((d) => d.name).join('。'), names);
  return { hits, off: new Set([...off, ...[...nature.off].filter((n) => !hits.has(n))]) };
}

/** 書いてある言葉に、いちばん近い物（main）は先頭に、そのほかは控えめに出す。先に書いてあるものほど上へ。 */
const addWords = (add, hits, defs) => { for (const d of defs) { const x = hits.get(d.name); if (x) add(d.id, (x.main ? 12 : 6) - Math.min(x.at, 500) / 1000, `「${x.word}」とあるので`); } };

const fateWhy = (ch) => (ch.origin?.fate?.job?.name ? `境遇「${ch.origin.fate.job.name}」に合う` : '引いた運命に合う');

/** 技能のおすすめ。まだ取っていないものを10個まで。 */
export function adviseSkills(rules, ch, jobKit = null) {
  const kit = rules.kits.find((k) => k.id === (ch.kit ?? jobKit));
  const mine = owned(rules, ch);
  const has = new Set(mine.map((x) => x.def.id));
  const all = [...rules.skills.values()];
  const { hits, off } = fromText(ch, mine.map((x) => x.def), all);
  const { score, add } = scorer(rules.skills, (s) => !ch.skills[s.id] && !off.has(s.name) && (!s.requires || has.has(s.requires)));
  for (const id of ch.origin?.fate?.skills ?? []) add(id, 10, fateWhy(ch));
  for (const id of kit?.skills ?? []) add(id, 8, `「${kit.name}」のセットで使う`);
  for (const e of outfit(rules, ch)) if (e.equipped) add(rules.equipment.get(e.id).skill, 8, `「${rules.equipment.get(e.id).name}」で使う`);
  addWords(add, hits, all);
  for (const s of all) {
    const helps = mine.find(({ def, entry }) => (def.effects ?? []).some((e) => ['skill', 'chosenSkill'].includes(e.type) && raises(e, entry, s) && amount(e, def, entry) > 0));
    if (helps) add(s.id, 5, `「${helps.def.name}」が効く`);
  }
  if (score.size < 4) for (const id of FIRST.skills) add(id, 1);
  return ranked(score, (list) => list.slice(0, 10));
}

/** 特徴と欠点（key が 'traits'）、転生技能（'reincarnation'）のおすすめ。まだ取っていないものを10個まで。free(def) は、いま取れるか。 */
export function adviseTraits(rules, ch, key, free = () => true) {
  const origin = rules.origins.get(ch.origin?.type);
  const mine = owned(rules, ch).map((x) => x.def);
  const has = new Set(mine.map((d) => d.id));
  const all = [...rules[key].values()];
  const { hits, off } = fromText(ch, mine, all);
  const { score, add } = scorer(rules[key], (t) => !has.has(t.id) && !t.grantedBy && !off.has(t.name) && free(t)
    && (!t.requiresTrait || has.has(t.requiresTrait)) && (!t.requiresPastLife || hasPastLife(origin)) && (key === 'traits' || canTakeSpecial(origin))
    && !mine.some((m) => m.excludes?.includes(t.id) || t.excludes?.includes(m.id)));
  for (const id of ch.origin?.fate?.traits ?? []) add(id, 10, fateWhy(ch));
  for (const id of origin?.suggestedTraits ?? []) add(id, 6, `「${origin.name}」の人に多い`);
  addWords(add, hits, all);
  for (const t of all) {
    if (t.kind === 'disadvantage') continue;
    const targets = (t.effects ?? []).flatMap((e) => (e.type === 'skill' && e.value > 0 ? [e.target] : e.type === 'chosenSkill' ? targetsOf(rules, t).map((x) => x.id) : []));
    const helped = targets.filter((id) => ch.skills[id] > 0).sort((a, b) => ch.skills[b] - ch.skills[a])[0];
    if (helped) add(t.id, 4, `「${skillDef(rules, ch, helped)?.name}」に効く`);
  }
  if (score.size < 4) for (const id of FIRST[key]) add(id, 1);
  // 有利な特徴と欠点は、片方に寄らないようにする
  const side = (list, bad, n) => list.filter((x) => (x.def.kind === 'disadvantage') === bad).slice(0, n);
  return ranked(score, (list) => (key === 'traits' ? [...side(list, false, 6), ...side(list, true, 4)] : list.slice(0, 8)));
}
