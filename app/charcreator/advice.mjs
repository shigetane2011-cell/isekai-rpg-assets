// 登録票の「おすすめ」と、技能の値の内訳。計算だけで、画面は持たない（lists.mjs が使う）。
import { derivedValues, skillValue, skillDef, skillOffset, effectiveDifficulty, grantedTraits, canTakeSpecial, hasPastLife, targetsOf } from '../../engine/points.mjs';
import { gearBonus, outfit } from '../../engine/gear.mjs';
import { namesIn } from './words.mjs';

const level = (def, entry) => entry.level ?? (def.costPerLevel ? def.minLevel ?? 1 : 0);
const amount = (e, def, entry) => (e.valueByOption ? e.valueByOption[entry.option] ?? 0 : (e.value ?? 0) * (e.perLevel ? level(def, entry) : 1));

/** 付いている特徴・転生技能 [{ def, entry }]。転生のしかたで自動で付くものも入る。 */
const owned = (rules, ch) => [
  ...grantedTraits(rules, ch).map((def) => ({ def, entry: { id: def.id } })),
  ...ch.traits.map((entry) => ({ def: rules.traits.get(entry.id), entry })),
  ...ch.reincarnation.map((entry) => ({ def: rules.reincarnation.get(entry.id), entry })),
].filter((x) => x.def);

/** 特徴の効果 e が、その技能の値を変えるか。 */
const hits = (e, entry, skill) => (e.type === 'skill' && e.target === skill.id) || (e.type === 'tag' && (skill.tags ?? []).includes(e.target)) || (e.type === 'chosenSkill' && entry.detail === skill.id);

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
  const mine = owned(rules, ch);
  for (const { def: t, entry } of mine) {
    const v = (t.effects ?? []).filter((e) => hits(e, entry, def)).reduce((n, e) => n + amount(e, t, entry), 0);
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

/** 点の高い順に並べ、選んだ物の決め手を、多い順に添える。 */
function ranked(score, pick) {
  const list = pick([...score.values()].sort((a, b) => b.points - a.points));
  const why = new Map();
  for (const x of list) for (const w of x.why) why.set(w, (why.get(w) ?? 0) + 1);
  return { list: list.map((x) => x.def), why: [...why].sort((a, b) => b[1] - a[1]).map(([w]) => w) };
}

/** 点を足していく入れ物。ok(def) に合わない物は数えない。 */
function scorer(map, ok) {
  const score = new Map();
  const add = (id, points, why) => {
    const def = map.get(id);
    if (!def || !ok(def)) return;
    const x = score.get(id) ?? { def, points: 0, why: [] };
    score.set(id, { def, points: x.points + points, why: why && !x.why.includes(why) ? [...x.why, why] : x.why });
  };
  return { score, add };
}

/** 決め手の言い方。 */
const reasons = (rules, ch, kitId) => ({
  fate: ch.origin?.fate?.job?.name ? `境遇「${ch.origin.fate.job.name}」` : '引いた運命',
  origin: `転生のしかた「${rules.origins.get(ch.origin?.type)?.name ?? ''}」`,
  kit: `初期セット「${rules.kits.find((k) => k.id === kitId)?.name ?? ''}」`,
  words: '人物像に書いた言葉',
  traits: '取っている特徴',
  skills: '取っている技能',
  weapon: '持っている武器',
});

/** 技能のおすすめ。まだ取っていないものを10個まで。 */
export function adviseSkills(rules, ch, jobKit = null) {
  const kitId = ch.kit ?? jobKit;
  const why = reasons(rules, ch, kitId);
  const has = new Set(owned(rules, ch).map((x) => x.def.id));
  const { score, add } = scorer(rules.skills, (s) => !ch.skills[s.id] && (!s.requires || has.has(s.requires)));
  for (const id of ch.origin?.fate?.skills ?? []) add(id, 10, why.fate);
  for (const id of rules.kits.find((k) => k.id === kitId)?.skills ?? []) add(id, 8, why.kit);
  for (const e of outfit(rules, ch)) if (e.equipped) add(rules.equipment.get(e.id).skill, 8, why.weapon);
  const named = new Set(namesIn(ch.concept, [...rules.skills.values()].map((s) => s.name)));
  for (const s of rules.skills.values()) {
    if (named.has(s.name)) add(s.id, 7, why.words);
    if (owned(rules, ch).some(({ def, entry }) => (def.effects ?? []).some((e) => ['skill', 'chosenSkill'].includes(e.type) && hits(e, entry, s) && amount(e, def, entry) > 0))) add(s.id, 5, why.traits);
  }
  if (score.size < 4) for (const id of FIRST.skills) add(id, 1);
  return ranked(score, (list) => list.slice(0, 10));
}

/** 特徴と欠点（key が 'traits'）、転生技能（'reincarnation'）のおすすめ。まだ取っていないものを10個まで。free(def) は、いま取れるか。 */
export function adviseTraits(rules, ch, key, free = () => true) {
  const why = reasons(rules, ch, null);
  const origin = rules.origins.get(ch.origin?.type);
  const mine = owned(rules, ch).map((x) => x.def);
  const has = new Set(mine.map((d) => d.id));
  const { score, add } = scorer(rules[key], (t) => !has.has(t.id) && !t.grantedBy && free(t)
    && (!t.requiresTrait || has.has(t.requiresTrait)) && (!t.requiresPastLife || hasPastLife(origin)) && (key === 'traits' || canTakeSpecial(origin))
    && !mine.some((m) => m.excludes?.includes(t.id) || t.excludes?.includes(m.id)));
  for (const id of ch.origin?.fate?.traits ?? []) add(id, 10, why.fate);
  for (const id of origin?.suggestedTraits ?? []) add(id, 6, why.origin);
  const named = new Set(namesIn(ch.concept, [...rules[key].values()].map((t) => t.name)));
  for (const t of rules[key].values()) {
    if (named.has(t.name)) add(t.id, 7, why.words);
    if (t.kind !== 'disadvantage' && (t.effects ?? []).some((e) => (e.type === 'skill' && e.value > 0 && ch.skills[e.target] > 0)
      || (e.type === 'chosenSkill' && targetsOf(rules, t).some((x) => ch.skills[x.id] > 0)))) add(t.id, 4, why.skills);
  }
  if (score.size < 4) for (const id of FIRST[key]) add(id, 1);
  // 有利な特徴と欠点は、片方に寄らないようにする
  const side = (list, bad, n) => list.filter((x) => (x.def.kind === 'disadvantage') === bad).slice(0, n);
  return ranked(score, (list) => (key === 'traits' ? [...side(list, false, 6), ...side(list, true, 4)] : list.slice(0, 8)));
}
