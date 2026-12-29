// ルールデータ・ワールド・シナリオの整合性の点検。ブラウザ（ワールド工房・シナリオ工房）と Node（tools/validate.mjs）の両方で使う。
import { MAX_INCIDENTS, incidentsOf, checkIncidents } from './incident.mjs';
import { parseDice } from './dice.mjs';
import { looksModern } from './fate.mjs';
import { buildRules, validateCharacter } from './points.mjs';
import { GEAR_MODS, BUFF_MODS, isExpendable, kitCost } from './gear.mjs';

export const ATTRS = ['st', 'dx', 'iq', 'ht', 'will', 'per'];
const TIERS = ['easy', 'average', 'hard'];
const DERIVED = ['hp', 'mp', 'will', 'per', 'speed', 'dodge', 'str_bonus', 'parry', 'block', 'reaction', 'dr'];
const CHECKS = ['stun', 'pain', 'awake', 'survive', 'hazard', 'urge'];
/** 耐える判定の相手（場所の危険の kind と、特徴の against に書ける言葉）。 */
export const PERILS = ['poison', 'disease', 'mind', 'fear', 'food', 'weather', 'cold', 'magic', 'dark', 'footing', 'fall', 'numb'];
const EFFECTS = ['narrative', 'situational', 'unlock', 'tag', 'skill', 'derived', 'derivedMultiplier',
  'reroll', 'resource', 'chosenSkill', 'urge', 'customSkill', 'growthBonus', 'skillCostTier', 'companion',
  'power', 'rewind', 'evade', 'regen', 'income', 'skillFloor', 'appraise', 'check', 'restless', 'gear', 'twin', 'gmUse', 'craving', 'soften', 'sense'];
/** 転生技能（type: power）が成功したときに起こせること。 */
const POWER_RESULTS = ['narrate', 'slay', 'cow', 'damage', 'stun', 'create', 'mark', 'tame', 'secret', 'pact', 'scout', 'borrow', 'money', 'gacha', 'give', 'heal'];
/** 相手がPCのときだけ起こせること（pc.onSuccess）。行動を失わせる・即死させるものは入れない。 */
const PC_RESULTS = ['narrate', 'damage', 'hinder', 'confess', 'mark', 'borrow'];
const EQUIP_KINDS = ['weapon', 'armor', 'shield', 'gear', 'consumable'];
const ATTITUDES = ['hostile', 'unfriendly', 'neutral', 'favorable', 'friendly'];
const EXT_KINDS = ['skills', 'traits', 'reincarnation', 'equipment'];
export const MIN_SKILLS = 50;
export const MIN_TRAITS = 50;

function diceOk(expr, where, errors) {
  try { parseDice(expr); } catch { errors.push(`${where}: ダイス式 "${expr}" が不正`); }
}

function checkSkills(list, tagSet, traitIds, errors) {
  const ids = new Set();
  for (const s of list) {
    const w = `技能 ${s.id}`;
    if (ids.has(s.id)) errors.push(`${w}: id 重複`);
    ids.add(s.id);
    if (!s.name) errors.push(`${w}: name がない`);
    if (!ATTRS.includes(s.attr)) errors.push(`${w}: attr "${s.attr}" が不正`);
    if (!TIERS.includes(s.difficulty)) errors.push(`${w}: difficulty "${s.difficulty}" が不正`);
    if (typeof s.default !== 'boolean') errors.push(`${w}: default は true/false`);
    if (s.difficulty === 'hard' && s.default) errors.push(`${w}: 難技能は未修得で使えない（default:false にする）`);
    for (const t of s.tags ?? []) if (!tagSet.has(t)) errors.push(`${w}: 未定義のタグ "${t}"`);
    if (s.charm !== undefined && s.charm !== true) errors.push(`${w}: charm（反応の修正が付く人づきあいの技能）は true だけ`);
    if (s.requires && !traitIds.has(s.requires)) errors.push(`${w}: requires "${s.requires}" が未定義`);
  }
  return ids;
}

function checkTraitList(list, kinds, ctx, errors) {
  for (const t of list) {
    const w = `${t.kind === 'reincarnation' ? '転生技能' : '特徴'} ${t.id}`;
    if (ctx.traitIds.has(t.id)) errors.push(`${w}: id 重複`);
    ctx.traitIds.add(t.id);
    if (!kinds.includes(t.kind)) errors.push(`${w}: kind "${t.kind}" が不正`);
    if (!t.name || !t.description) errors.push(`${w}: name / description がない`);
    const hasOpt = Array.isArray(t.options);
    const hasCost = t.cost !== undefined || t.costPerLevel !== undefined;
    if (hasOpt === hasCost) errors.push(`${w}: options か cost/costPerLevel のどちらか一方だけを持つこと`);
    const sign = t.kind === 'disadvantage' ? -1 : 1;
    const costs = hasOpt ? t.options.map((o) => o.cost) : [t.cost ?? 0, t.costPerLevel ?? 0];
    if (costs.some((c) => c * sign < 0)) errors.push(`${w}: コストの符号が kind と合わない`);
    if (t.costPerLevel !== undefined && !(Number.isInteger(t.maxLevel) && (t.minLevel ?? 1) <= t.maxLevel)) {
      errors.push(`${w}: minLevel/maxLevel が不正`);
    }
    for (const e of t.effects ?? []) {
      if (!EFFECTS.includes(e.type)) { errors.push(`${w}: 効果種別 "${e.type}" が未定義`); continue; }
      if (e.type === 'skill' && !ctx.skillIds.has(e.target)) errors.push(`${w}: 効果の対象技能 "${e.target}" が未定義`);
      if (e.type === 'tag' && !ctx.tagSet.has(e.target)) errors.push(`${w}: 効果の対象タグ "${e.target}" が未定義`);
      if ((e.type === 'derived' || e.type === 'derivedMultiplier') && !DERIVED.includes(e.target)) errors.push(`${w}: 派生値 "${e.target}" が未定義`);
      if (e.type === 'chosenSkill' && !ctx.tagSet.has(e.tag)) errors.push(`${w}: タグ "${e.tag}" が未定義`);
      if (e.type === 'urge' && !ATTRS.includes(e.check)) errors.push(`${w}: urge の判定 "${e.check}" が不正`);
      if (e.type === 'unlock' && !ctx.tagSet.has(e.target) && !ctx.skillIds.has(e.target)) errors.push(`${w}: unlock の対象 "${e.target}" が未定義`);
      if (e.type === 'check' && !(CHECKS.includes(e.target) && Number.isInteger(e.value))) errors.push(`${w}: check には target（${CHECKS.join(' / ')}）と value が必要`);
      if (e.type === 'restless' && !(ATTRS.includes(e.check) && ['hp', 'mp'].includes(e.lose))) errors.push(`${w}: restless には check（能力値）と lose（hp / mp）が必要`);
      if (e.type === 'urge' && !e.when) errors.push(`${w}: urge には when（どんなときに出るか）が必要`);
      if (e.type === 'gmUse' && !(Number.isInteger(e.uses) && e.uses > 0 && ['scene', 'day', 'session'].includes(e.per) && e.what)) errors.push(`${w}: gmUse には uses（回数）・per（scene / day / session）・what（GMがすること）が必要`);
      if (e.type === 'craving' && !(Number.isInteger(e.value) && e.value < 0 && Number.isInteger(e.max) && e.max > 0)) errors.push(`${w}: craving には value（負の数）と max（何段階まで悪くなるか）が必要`);
      if (e.type === 'soften' && !e.against?.length) errors.push(`${w}: soften には against（どんな危険を軽くするか）が必要`);
      if (e.type === 'situational' && !e.applies) errors.push(`${w}: situational には applies（適用条件）が必要`);
      for (const k of e.against ?? []) if (!PERILS.includes(k)) errors.push(`${w}: against "${k}" が不正（${PERILS.join(' / ')}）`);
      if (e.type === 'twin' && !Number.isInteger(e.parry)) errors.push(`${w}: twin には parry（受けの修正）が必要`);
      if (e.type === 'gear') checkRelic(t, e, w, ctx, errors);
      if (e.type === 'skillFloor') for (const x of e.tags ?? []) if (!ctx.tagSet.has(x)) errors.push(`${w}: タグ "${x}" が未定義`);
      if (e.type === 'power') checkPower(e, w, ctx, errors);
      if (e.pc) checkVersusPc(e.pc, w, ctx, errors);
      if (e.type === 'reroll' && !Number.isInteger(e.uses)) errors.push(`${w}: reroll には uses（回数）が必要`);
      if (e.valueByOption && hasOpt) {
        for (const o of t.options) if (!(o.id in e.valueByOption)) errors.push(`${w}: valueByOption に "${o.id}" がない`);
      }
    }
  }
}

/** 品を持つ特徴（ゆかりの品・呪われた品）の点検。有利な特徴なら売り買いできない品、欠点なら呪われた品を指す。 */
function checkRelic(t, e, w, ctx, errors) {
  const items = t.options ? t.options.map((o) => e.itemByOption?.[o.id]) : [e.item];
  for (const id of items) {
    const item = ctx.items?.get(id);
    if (!item) { if (ctx.items) errors.push(`${w}: 持つ品 "${id}" が未定義`); continue; }
    if (!item.signature) errors.push(`${w}: 持つ品 "${id}" には signature: true（店で売り買いできない）が必要`);
    if (!!item.cursed !== (t.kind === 'disadvantage')) errors.push(`${w}: 呪われた品（cursed）は欠点、そうでない品は有利な特徴にする`);
  }
}

/** 自分の意思で使う転生技能の点検。強すぎるものが、回数・代償・PVPの決まりなしで混ざらないようにする。 */
function checkPower(e, w, ctx, errors) {
  if (!['boost', 'act'].includes(e.mode)) errors.push(`${w}: power の mode は boost（行動を有利にする）か act（それ自体が行動）`);
  if (!e.when) errors.push(`${w}: power には when（どんなときに使うか）が必要`);
  if (!e.uses && !e.mp && !e.hp && !e.money) errors.push(`${w}: power には回数か代償（uses / mp / hp / money）が必要`);
  if (e.skill && !ctx.skillIds.has(e.skill) && !ATTRS.includes(e.skill)) errors.push(`${w}: power の判定 "${e.skill}" が未定義`);
  if (e.target && !['any', 'monster', 'defeated'].includes(e.target)) errors.push(`${w}: power の target "${e.target}" が不正`);
  if (e.mode === 'boost') return;
  for (const v of [e, e.versus].filter(Boolean)) {
    if (v.resist && !['dodge', 'will', 'ht', 'none'].includes(v.resist)) errors.push(`${w}: resist "${v.resist}" が不正`);
    if (!v.onSuccess?.length) errors.push(`${w}: onSuccess（成功したときに起こること）がない`);
    for (const x of v.onSuccess ?? []) {
      if (!POWER_RESULTS.includes(x.kind)) errors.push(`${w}: onSuccess の "${x.kind}" が不正`);
      if (x.dice) diceOk(x.dice, w, errors);
      for (const id of x.items ?? []) if (ctx.allEquip && !ctx.allEquip.has(id)) errors.push(`${w}: 出てくる品 "${id}" が未定義`);
    }
  }
}

/** 相手がPCのときの値（effects の pc）の点検。 */
function checkVersusPc(pc, w, ctx, errors) {
  const usable = (id) => ATTRS.includes(id) || ctx.skillIds.has(id);
  const KEYS = ['uses', 'defense', 'endure', 'see', 'escape', 'force', 'shownOnly', 'value', 'resist', 'onSuccess'];
  for (const k of Object.keys(pc)) if (!KEYS.includes(k)) errors.push(`${w}: pc の "${k}" が不正`);
  for (const r of [pc.resist ?? []].flat()) if (r !== 'dodge' && !usable(r)) errors.push(`${w}: pc.resist "${r}" が不正`);
  for (const id of [pc.see?.skill, pc.see?.against].filter(Boolean)) if (!usable(id)) errors.push(`${w}: pc.see の "${id}" が未定義`);
  for (const x of pc.onSuccess ?? []) {
    if (!PC_RESULTS.includes(x.kind)) errors.push(`${w}: pc.onSuccess の "${x.kind}" は使えない（PCの行動を失わせたり、即死させたりはしない）`);
    if (x.dice) diceOk(x.dice, w, errors);
    if (x.kind === 'hinder' && !(Number.isInteger(x.value) && x.value < 0 && x.name)) errors.push(`${w}: hinder には name と、負の value が必要`);
  }
}

/** 転生技能だけの点検：分類、コストの上限、PVPでの扱い。 */
function checkReincarnationList(data, errors) {
  const groups = data.reincarnation.groups ?? {};
  const limit = data.core.creation.reincarnationLimit;
  const cheats = new Set();
  for (const t of data.reincarnation.reincarnation) {
    const w = `転生技能 ${t.id}`;
    if (!(t.group in groups)) errors.push(`${w}: 分類 "${t.group}" が未定義`);
    if ((t.cost ?? 0) + (t.costPerLevel ?? 0) * (t.minLevel ?? 1) > limit) errors.push(`${w}: コストが合計の上限 ${limit}pt を超えていて、誰も取れない`);
    if (t.cheat) { if (cheats.has(t.cheat.name)) errors.push(`${w}: 元のチート「${t.cheat.name}」が重複`); cheats.add(t.cheat.name); }
    const versusPc = (t.effects ?? []).some((e) => ['evade', 'rewind'].includes(e.type) || (e.type === 'reroll' && e.force)
      || (e.type === 'power' && (e.guard || e.sure || e.resist || e.versus || e.target)));
    if (versusPc && !t.pvp) errors.push(`${w}: 相手PCに影響するので pvp（PC同士での扱い）が必要`);
  }
  return cheats.size;
}

/** 装備の項目として書けるもの。書き間違いは、効き目のないまま気づかれないので、ここで止める。 */
const EQUIP_KEYS = ['id', 'name', 'kind', 'group', 'era', 'price', 'notes', 'skill', 'damage', 'hands', 'minSt', 'reach', 'ranged', 'throwSkill', 'reload', 'parry', 'pierce', 'dr', 'location',
  'dodgePenalty', 'stealthPenalty', 'blockBonus', 'dodgeBonus', 'bonus', 'mods', 'expend', 'tool', 'effect', 'uses', 'summonOnly', 'signature', 'cursed', 'curse', 'worn', 'modern', 'shop', 'description'];

function checkEquipment(list, skillIds, ids, bandIds, errors, rule = {}) {
  const int = (v) => Number.isInteger(v);
  for (const e of list) {
    const w = `装備 ${e.id}`;
    if (ids.has(e.id)) errors.push(`${w}: id 重複`);
    ids.add(e.id);
    if (!e.name) errors.push(`${w}: name がない`);
    if (!EQUIP_KINDS.includes(e.kind)) errors.push(`${w}: kind "${e.kind}" が不正`);
    if (e.skill && !skillIds.has(e.skill)) errors.push(`${w}: 技能 "${e.skill}" が未定義`);
    if (e.throwSkill && !skillIds.has(e.throwSkill)) errors.push(`${w}: 技能 "${e.throwSkill}" が未定義`);
    if (e.kind === 'weapon') {
      diceOk(e.damage, w, errors);
      for (const b of e.reach ?? []) if (!bandIds.has(b)) errors.push(`${w}: 距離帯 "${b}" が未定義`);
    }
    if (e.kind === 'armor' && !int(e.dr)) errors.push(`${w}: dr が必要`);
    for (const k of Object.keys(e)) if (!EQUIP_KEYS.includes(k)) errors.push(`${w}: 項目 "${k}" は使えない`);
    if (e.group !== undefined && rule.groups && !(e.group in rule.groups)) errors.push(`${w}: 分類 "${e.group}" が未定義`);
    if (e.era !== undefined && !['old', 'modern'].includes(e.era)) errors.push(`${w}: era は old / modern`);
    if (e.tool !== undefined && rule.tools && !(e.tool in rule.tools)) errors.push(`${w}: tool "${e.tool}" が未定義`);
    if (e.price !== undefined && !(int(e.price) && e.price >= 0)) errors.push(`${w}: price は0以上の整数`);
    for (const k of ['minSt', 'reload', 'pierce', 'uses']) if (e[k] !== undefined && !(int(e[k]) && e[k] > 0)) errors.push(`${w}: ${k} は1以上の整数`);
    if (e.parry !== undefined && !(int(e.parry) && Math.abs(e.parry) <= 2)) errors.push(`${w}: parry は−2〜+2`);
    if (e.worn !== undefined && !(e.worn === true && e.kind === 'weapon')) errors.push(`${w}: worn（手にはめる武器）は、武器に true とだけ書く`);
    if (e.shop !== undefined && e.shop !== false) errors.push(`${w}: shop は false（店に並ばない）だけ`);
    for (const k of Object.keys(e.modern ?? {})) if (!['name', 'notes', 'shop'].includes(k)) errors.push(`${w}: modern の "${k}" は使えない（name / notes / shop だけ）`);
    if (e.hands !== undefined && ![1, 2].includes(e.hands)) errors.push(`${w}: hands は1か2`);
    if (e.bonus !== undefined && !Array.isArray(e.bonus)) errors.push(`${w}: bonus は配列`);
    for (const b of Array.isArray(e.bonus) ? e.bonus : []) {
      if (!!b.skill === !!b.when) errors.push(`${w}: bonus には skill（技能）か when（どんな判定か）のどちらか一方を書く`);
      if (b.skill && !skillIds.has(b.skill)) errors.push(`${w}: bonus の技能 "${b.skill}" が未定義`);
      if (!int(b.value) || !b.value || Math.abs(b.value) > 3) errors.push(`${w}: bonus の value は−3〜+3（0以外）`);
      if (b.skill && b.value > 2) errors.push(`${w}: いつも付く bonus は+2まで`);
      if (b.skill && isExpendable(e)) errors.push(`${w}: 使うとなくなる品の bonus は when（場面に合えば付く形）で書く`);
      for (const k of b.against ?? []) if (!PERILS.includes(k)) errors.push(`${w}: bonus の against "${k}" が不正`);
      if (b.carried !== undefined && !(b.carried === true && b.when)) errors.push(`${w}: bonus の carried（手に持っていなくても効く）は true だけで、when と一緒に書く`);
    }
    for (const [k, v] of Object.entries(e.mods ?? {})) if (!GEAR_MODS.includes(k) || !int(v)) errors.push(`${w}: mods の "${k}" が不正`);
    for (const k of ['heal', 'mp']) if (e.effect?.[k]) diceOk(e.effect[k], w, errors);
    if (e.effect?.cure && !['poison', 'all'].includes(e.effect.cure)) errors.push(`${w}: effect.cure は poison / all`);
    if (e.effect?.buff) {
      const b = e.effect.buff;
      if (!b.name || !(int(b.rounds) || b.until === 'night')) errors.push(`${w}: effect.buff には name と、rounds か until: "night" が必要`);
      for (const [k, v] of Object.entries(b.mods ?? {})) if (!BUFF_MODS.includes(k) || !int(v)) errors.push(`${w}: effect.buff の "${k}" が不正`);
    }
    if (e.kind === 'gear' && e.effect && !e.uses) errors.push(`${w}: 使う効果のある道具には uses（1つの冒険で使える回数）が必要。1回でなくなる物は kind を consumable にする`);
    if (e.cursed && !(e.signature && e.curse?.lift)) errors.push(`${w}: 呪われた品には signature と curse.lift（解けそうな手がかり）が必要`);
    if (e.curse?.after && rule.allIds && !rule.allIds.has(e.curse.after)) errors.push(`${w}: 呪いが解けたあとの品 "${e.curse.after}" が未定義`);
  }
}

/** 初期セットの点検。そのままの中身で、最初の所持金に収まること。 */
function checkKits(data, errors) {
  const items = new Map(data.equipment.equipment.map((e) => [e.id, e]));
  const ids = new Set();
  for (const k of data.equipment.kits ?? []) {
    const w = `初期セット ${k.id}`;
    if (ids.has(k.id)) errors.push(`${w}: id 重複`);
    ids.add(k.id);
    if (!k.name || !k.note || !k.items?.length) errors.push(`${w}: name / note / items がない`);
    if (k.era !== undefined && !['old', 'modern'].includes(k.era)) errors.push(`${w}: era は old / modern`);
    for (const s of k.skills ?? []) if (!data.skills.skills.some((x) => x.id === s)) errors.push(`${w}: 技能 "${s}" が未定義`);
    for (const x of k.items ?? []) {
      const def = items.get(x.id);
      if (!def) { errors.push(`${w}: 品 "${x.id}" が未定義`); continue; }
      if (def.signature || def.summonOnly || !def.price) errors.push(`${w}: ${def.name}は店で買えない`);
      if (def.era && def.era !== k.era) errors.push(`${w}: ${def.name}は、このセットを選べる世界の一部にない`);
    }
    const cost = kitCost({ equipment: items }, k.items ?? []);
    if (cost > data.core.creation.startingMoney) errors.push(`${w}: 代金 ${cost} が最初の所持金 ${data.core.creation.startingMoney} を超えている`);
  }
  return ids;
}

/**
 * ルールデータを点検し、ワールドやシナリオの点検に使う文脈を作る。
 * @returns {{ ctx, errors, notes }}
 */
export function checkRuleData(data, backgrounds) {
  const errors = [];
  const tagSet = new Set(Object.keys(data.skills.tags));
  const bandIds = new Set(data.core.combat.rangeBands.map((b) => b.id));
  const ctx = { data, tagSet, bandIds, traitIds: new Set(), skillIds: null, allEquip: new Set(data.equipment.equipment.map((e) => e.id)), items: new Map(data.equipment.equipment.map((e) => [e.id, e])), equipIds: new Set(),
    bgIds: new Set((backgrounds?.backgrounds ?? []).filter((b) => b.scene !== false).map((b) => b.id)), originIds: new Set(), arrivalIds: new Set() };
  const preTraitIds = new Set([...data.traits.traits, ...data.reincarnation.reincarnation].map((t) => t.id));
  ctx.skillIds = checkSkills(data.skills.skills, tagSet, preTraitIds, errors);
  checkTraitList(data.traits.traits, ['advantage', 'disadvantage'], ctx, errors);
  for (const t of data.traits.traits) if (!(t.group in (data.traits.groups ?? {}))) errors.push(`特徴 ${t.id}: 分類 "${t.group}" が未定義`);
  checkTraitList(data.reincarnation.reincarnation, ['reincarnation'], ctx, errors);
  const nCheats = checkReincarnationList(data, errors);
  for (const t of [...data.traits.traits, ...data.reincarnation.reincarnation]) for (const x of t.excludes ?? []) if (!ctx.traitIds.has(x)) errors.push(`${t.id}: excludes "${x}" が未定義`);
  ctx.gear = { groups: data.equipment.groups, tools: data.equipment.tools };
  checkEquipment(data.equipment.equipment, ctx.skillIds, ctx.equipIds, bandIds, errors, { ...ctx.gear, allIds: ctx.allEquip });
  // 状況の特徴と持ち物は、GMが同じ欄に id で答えるので、かぶってはいけない
  for (const id of ctx.equipIds) if (ctx.traitIds.has(id)) errors.push(`装備 ${id}: 特徴や転生技能と同じ id`);
  for (const e of data.equipment.equipment) if (!e.group && e.id !== 'unarmed') errors.push(`装備 ${e.id}: 分類（group）がない`);
  for (const [id, t] of Object.entries(data.equipment.tools ?? {})) for (const x of t.skills) if (!ctx.skillIds.has(x)) errors.push(`道具 ${id}: 技能 "${x}" が未定義`);
  ctx.kitIds = checkKits(data, errors);
  // 「〜への抵抗」「〜に耐える」と書いた効き目は、against がないとコードが振る判定（毒・恐怖・場所の危険）に届かない
  const resists = /抵抗|耐える|恐怖/;
  for (const t of [...data.traits.traits, ...data.reincarnation.reincarnation]) for (const e of t.effects ?? []) if (e.type === 'situational' && resists.test(e.applies ?? '') && !e.against) errors.push(`${t.id}: 「${e.applies}」に against（${PERILS.join(' / ')}）がない`);
  for (const e of data.equipment.equipment) if (!isExpendable(e)) for (const b of e.bonus ?? []) if (resists.test(b.when ?? '') && !b.against) errors.push(`装備 ${e.id}: 「${b.when}」に against がない`);

  const selectable = data.traits.traits.filter((t) => !t.grantedBy);
  const adv = selectable.filter((t) => t.kind === 'advantage').length;
  const dis = selectable.filter((t) => t.kind === 'disadvantage').length;
  const nSkills = data.skills.skills.length;
  if (nSkills < MIN_SKILLS) errors.push(`技能が ${nSkills} 個しかない（最低 ${MIN_SKILLS}）`);
  if (adv + dis < MIN_TRAITS) errors.push(`特徴が ${adv + dis} 個しかない（最低 ${MIN_TRAITS}）`);
  for (const o of data.origins.origins) {
    if (ctx.originIds.has(o.id)) errors.push(`転生の型 ${o.id}: id 重複`);
    ctx.originIds.add(o.id);
    if (!o.name || !o.description || !o.gmHooks) errors.push(`転生の型 ${o.id}: name / description / gmHooks がない`);
    if (typeof o.reincarnated !== 'boolean' || typeof o.specialSkills !== 'boolean') errors.push(`転生の型 ${o.id}: reincarnated / specialSkills は true/false`);
    if (o.reincarnated) ctx.arrivalIds.add(o.id);
    for (const t of o.suggestedTraits ?? []) if (!ctx.traitIds.has(t)) errors.push(`転生の型 ${o.id}: 勧める特徴 "${t}" が未定義`);
  }
  for (const t of data.traits.traits.filter((x) => x.grantedBy)) {
    if (!ctx.originIds.has(t.grantedBy)) errors.push(`特徴 ${t.id}: grantedBy "${t.grantedBy}" が転生の型にない`);
  }
  const byTag = {};
  for (const s of data.skills.skills) for (const t of s.tags) byTag[t] = (byTag[t] ?? 0) + 1;
  return {
    ctx, errors,
    notes: [
      `技能 ${nSkills} 個（${Object.entries(byTag).map(([t, n]) => `${data.skills.tags[t]}${n}`).join(' / ')}）`,
      `特徴 ${adv + dis} 個（有利 ${adv} / 欠点 ${dis}）、自動で付く特徴 ${data.traits.traits.length - selectable.length} 個、転生技能 ${data.reincarnation.reincarnation.length} 個（うち記事のチート ${nCheats}）、装備 ${data.equipment.equipment.length} 個（店で買える品 ${data.equipment.equipment.filter((e) => e.price > 0 && !e.signature && !e.summonOnly).length}、初期セット ${(data.equipment.kits ?? []).length} 組）、転生の型 ${data.origins.origins.length} 種`,
    ],
  };
}

/**
 * 拡張ルール（ワールドやシナリオが足す技能・特徴・装備）を点検し、それを含めた文脈を返す。
 * 拡張のidは x_ で始め、上位の層と衝突してはならない。
 */
function checkExtensions(base, ext, label, errors) {
  ext ??= {};
  for (const kind of EXT_KINDS) {
    for (const x of ext[kind] ?? []) if (!x.id?.startsWith('x_')) errors.push(`${label}の拡張 ${kind} "${x.id}" は x_ で始めること`);
  }
  const c = { ...base, traitIds: new Set(base.traitIds), skillIds: new Set(base.skillIds), equipIds: new Set(base.equipIds), items: new Map([...(base.items ?? []), ...(ext.equipment ?? []).map((e) => [e.id, e])]) };
  const extSkillIds = checkSkills(ext.skills ?? [], base.tagSet, new Set([...base.traitIds, ...(ext.traits ?? []).map((t) => t.id)]), errors);
  for (const id of extSkillIds) { if (base.skillIds.has(id)) errors.push(`${label}の拡張技能 ${id} が既存の技能と衝突`); c.skillIds.add(id); }
  checkTraitList(ext.traits ?? [], ['advantage', 'disadvantage'], c, errors);
  checkTraitList(ext.reincarnation ?? [], ['reincarnation'], c, errors);
  checkEquipment(ext.equipment ?? [], c.skillIds, c.equipIds, base.bandIds, errors, { ...base.gear, allIds: new Set(c.items.keys()) });
  return c;
}

const listOf = (v) => (Array.isArray(v) ? v : []);

/** ワールドの拡張・制限をルール索引用の形にする。 */
export function worldExtension(world) {
  if (!world) return null;
  return {
    era: looksModern(world) ? 'modern' : 'old',
    ...(world.ruleExtensions ?? {}),
    restrictions: world.ruleRestrictions ?? {},
    allowedOrigins: world.reincarnation?.allowedOrigins ?? null,
  };
}

/** ワールドを点検する。 */
export function checkWorld(ctx, world) {
  const errors = [];
  const w = world ?? {};
  for (const k of ['formatVersion', 'id', 'version', 'title', 'summary', 'genre', 'reincarnation']) if (w[k] === undefined || w[k] === '') errors.push(`必須項目 ${k} がない`);
  if (!/^[a-z][a-z0-9_]*$/.test(w.id ?? '')) errors.push(`id "${w.id}" は英小文字・数字・_ のみ`);
  const re = w.reincarnation ?? {};
  if (typeof re.arrivals !== 'boolean') errors.push('reincarnation.arrivals（転生者が来るか）は true/false');
  const allowed = listOf(re.allowedOrigins);
  if (!allowed.length) errors.push('reincarnation.allowedOrigins（選べる転生の型）が空');
  for (const o of allowed) if (!ctx.originIds.has(o)) errors.push(`選べる転生の型 "${o}" は定義されていない`);
  if (re.arrivals === false && allowed.some((o) => ctx.arrivalIds.has(o))) errors.push('転生者が来ない世界では、選べる型は現地人（native）と覚醒者（awakened）だけにする');
  for (const [key, label] of [['regions', '地域'], ['factions', '勢力'], ['peoples', '種族・民']]) {
    const ids = new Set();
    for (const x of listOf(w[key])) {
      if (!x.name) errors.push(`${label}: name がない`);
      if (x.id) { if (ids.has(x.id)) errors.push(`${label} ${x.id}: id 重複`); ids.add(x.id); }
    }
  }
  for (const g of listOf(w.glossary)) if (!g.term || !g.meaning) errors.push('用語集: term / meaning がない');
  for (const b of listOf(w.backgrounds)) if (!ctx.bgIds.has(b)) errors.push(`背景 "${b}" が data/backgrounds.json にない`);
  if (w.startingPoints !== undefined && !(Number.isInteger(w.startingPoints) && w.startingPoints >= 50 && w.startingPoints <= 500)) errors.push('startingPoints は50〜500の整数');
  errors.push(...checkIncidents(ctx, w, allowed));
  const wctx = checkExtensions(ctx, w.ruleExtensions, 'ワールド', errors);
  const rr = w.ruleRestrictions ?? {};
  for (const kind of EXT_KINDS) {
    for (const id of listOf(rr[kind])) {
      const known = kind === 'skills' ? wctx.skillIds : kind === 'equipment' ? wctx.equipIds : wctx.traitIds;
      if (!known.has(id)) errors.push(`使えなくする${kind} "${id}" は定義されていない`);
    }
  }
  return { errors, ctx: wctx, notes: [`${w.genre ?? ''} ／ 地域 ${listOf(w.regions).length}・勢力 ${listOf(w.factions).length}・種族 ${listOf(w.peoples).length}・用語 ${listOf(w.glossary).length}${incidentsOf(w).length ? `・異変 ${incidentsOf(w).length}` : ''} ／ 転生の型 ${allowed.length}種${re.arrivals === false ? '（転生者なし）' : ''}`] };
}

function condFlags(c, out = []) {
  if (!c) return out;
  if (c.flag) out.push(c.flag);
  for (const k of ['all', 'any']) for (const x of c[k] ?? []) condFlags(x, out);
  if (c.not) condFlags(c.not, out);
  return out;
}

/**
 * シナリオを点検する。world はシナリオの舞台のワールド（その拡張ルールも参照できる）。
 */
export function checkScenario(ctx, scenario, world) {
  const errors = [];
  const sc = scenario ?? {};
  const need = ['formatVersion', 'id', 'version', 'title', 'worldId', 'rulesVersion', 'players', 'pvp', 'start', 'locations'];
  for (const k of need) if (sc[k] === undefined) errors.push(`必須項目 ${k} がない`);
  if (!/^[a-z][a-z0-9_]*$/.test(sc.id ?? '')) errors.push(`id "${sc.id}" は英小文字・数字・_ のみ`);
  if (!ctx.data.core.pvp.modes.includes(sc.pvp?.mode)) errors.push(`pvp.mode "${sc.pvp?.mode}" が不正`);
  if (!world) errors.push(`舞台のワールド "${sc.worldId}" が見つからない`);
  else if (world.id !== sc.worldId) errors.push(`worldId "${sc.worldId}" と渡されたワールド "${world.id}" が違う`);

  if (sc.incidents !== undefined && !Array.isArray(sc.incidents)) errors.push('incidents（起きている異変）は配列');
  const picked = listOf(sc.incidents);
  if (picked.length > MAX_INCIDENTS) errors.push(`起きている異変は${MAX_INCIDENTS}つまで`);
  if (world) for (const id of picked) if (!incidentsOf(world).some((x) => x.id === id)) errors.push(`起きている異変 "${id}" が、舞台のワールドにない`);

  let base = ctx;
  if (world) {
    const we = [];
    base = checkExtensions(ctx, world.ruleExtensions, 'ワールド', we);
  }
  const ext = sc.ruleExtensions ?? {};
  const extCtx = checkExtensions(base, ext, 'シナリオ', errors);
  const itemIds = new Set([...extCtx.equipIds, ...listOf(sc.items).map((i) => i.id)]);

  const flagIds = new Set(listOf(sc.flags).map((f) => f.id));
  const locIds = new Set();
  for (const l of listOf(sc.locations)) { if (locIds.has(l.id)) errors.push(`場所 ${l.id}: id 重複`); locIds.add(l.id); }
  const npcIds = new Set();
  for (const n of listOf(sc.npcs)) { if (npcIds.has(n.id)) errors.push(`NPC ${n.id}: id 重複`); npcIds.add(n.id); }

  const checkCond = (c, w) => { for (const f of condFlags(c)) if (!flagIds.has(f)) errors.push(`${w}: 未定義のフラグ "${f}"`); };
  const checkEffects = (effs, w) => {
    for (const e of listOf(effs)) {
      if ('setFlag' in e && !flagIds.has(e.setFlag)) errors.push(`${w}: 未定義のフラグ "${e.setFlag}"`);
      if ('moveParty' in e && !locIds.has(e.moveParty)) errors.push(`${w}: 未定義の場所 "${e.moveParty}"`);
      if ('giveItem' in e && !itemIds.has(e.giveItem)) errors.push(`${w}: 未定義のアイテム "${e.giveItem}"`);
      if ('spawnNpc' in e && !npcIds.has(e.spawnNpc)) errors.push(`${w}: 未定義のNPC "${e.spawnNpc}"`);
      if ('npcAttitude' in e && !npcIds.has(e.npcAttitude)) errors.push(`${w}: 未定義のNPC "${e.npcAttitude}"`);
      if ('npcLeaves' in e && !npcIds.has(e.npcLeaves)) errors.push(`${w}: 未定義のNPC "${e.npcLeaves}"`);
      if ('npcAttitude' in e && !ATTITUDES.includes(e.value)) errors.push(`${w}: 態度 "${e.value}" が不正`);
      if ('damage' in e) diceOk(e.damage, w, errors);
    }
  };
  const checkSkillRef = (s, w) => { if (s && !extCtx.skillIds.has(s) && !ATTRS.includes(s)) errors.push(`${w}: 技能 "${s}" が未定義`); };

  if (!locIds.has(sc.start?.locationId)) errors.push(`start.locationId "${sc.start?.locationId}" が未定義`);
  for (const l of listOf(sc.locations)) {
    const w = `場所 ${l.id}`;
    if (!l.name || !l.public) errors.push(`${w}: name / public がない`);
    if (l.background && !ctx.bgIds.has(l.background)) errors.push(`${w}: 背景 "${l.background}" が data/backgrounds.json にない`);
    for (const n of listOf(l.npcs)) if (!npcIds.has(n)) errors.push(`${w}: NPC "${n}" が未定義`);
    for (const c of listOf(l.clues)) {
      checkSkillRef(c.discover?.skill, `${w} 手がかり ${c.id}`);
      if (c.setsFlag && !flagIds.has(c.setsFlag)) errors.push(`${w} 手がかり ${c.id}: 未定義のフラグ "${c.setsFlag}"`);
    }
    for (const hz of listOf(l.hazards)) {
      for (const k of listOf(hz.kinds)) if (!PERILS.includes(k)) errors.push(`${w} 危険 ${hz.id}: kinds "${k}" が不正（${PERILS.join(' / ')}）`);
      checkSkillRef(hz.check?.skill, `${w} 危険 ${hz.id}`); checkEffects(hz.onFail, `${w} 危険 ${hz.id}`);
    }
    for (const x of listOf(l.exits)) {
      if (!locIds.has(x.to)) errors.push(`${w}: 出口の行き先 "${x.to}" が未定義`);
      checkCond(x.condition, `${w} 出口→${x.to}`);
    }
  }
  const rules = buildRules(ctx.data, worldExtension(world), ext);
  for (const n of listOf(sc.npcs)) {
    const w = `NPC ${n.id}`;
    if (!['npc', 'monster'].includes(n.kind)) errors.push(`${w}: kind は npc / monster`);
    for (const it of listOf(n.inventory)) if (!itemIds.has(it)) errors.push(`${w}: 所持品 "${it}" が未定義`);
    for (const it of listOf(n.inventory)) if (ctx.items?.get(it)?.signature) errors.push(`${w}: 所持品 "${it}" は特徴で持つ品なので、NPCには持たせられない`);
    if (n.attitude && !ATTITUDES.includes(n.attitude)) errors.push(`${w}: 態度 "${n.attitude}" が不正`);
    if (n.follow && !condFlags(n.follow).length) errors.push(`${w}: follow（一行について歩く条件）にフラグがない`);
    checkCond(n.follow, w);
    if (n.statblock) {
      const sb = n.statblock;
      for (const k of ['hp', 'dodge', 'will', 'per']) if (!Number.isInteger(sb[k])) errors.push(`${w}: statblock.${k} が必要`);
      for (const a of listOf(sb.attacks)) {
        diceOk(a.damage, `${w} 攻撃 ${a.name}`, errors);
        if (!Number.isInteger(a.skill)) errors.push(`${w} 攻撃 ${a.name}: skill（命中の技能値）は整数`);
        for (const b of listOf(a.reach)) if (!ctx.bandIds.has(b)) errors.push(`${w}: 距離帯 "${b}" が未定義`);
      }
      for (const s of Object.keys(sb.skills ?? {})) checkSkillRef(s, w);
    } else if (n.sheet) {
      const r = validateCharacter(rules, n.sheet, { phase: 'play' });
      for (const e of r.errors) errors.push(`${w}: ${e}`);
    }
  }
  for (const ev of listOf(sc.events)) {
    const w = `出来事 ${ev.id}`;
    const t = ev.trigger ?? {};
    if (t.type === 'enterLocation' && !locIds.has(t.location)) errors.push(`${w}: 場所 "${t.location}" が未定義`);
    else if (t.type === 'npcDefeated' && !npcIds.has(t.npc)) errors.push(`${w}: NPC "${t.npc}" が未定義`);
    else if (t.type === 'flag') checkCond(t.condition, w);
    else if (!['enterLocation', 'npcDefeated', 'flag', 'time', 'round'].includes(t.type)) errors.push(`${w}: trigger.type "${t.type}" が不正`);
    checkEffects(ev.effects, w);
  }
  if (!listOf(sc.endings).length) errors.push('結末（endings）が1つもない');
  for (const en of listOf(sc.endings)) checkCond(en.condition, `結末 ${en.id}`);
  if (sc.pvp?.nonLethal !== undefined && typeof sc.pvp.nonLethal !== 'boolean') errors.push('pvp.nonLethal は true / false');
  if (sc.pvp?.mode === 'zones') {
    if (!listOf(sc.pvp.zones).length) errors.push('pvp.zones: 争ってよい場所が1つもない');
    for (const z of listOf(sc.pvp.zones)) if (!locIds.has(z)) errors.push(`pvp.zones: 場所 "${z}" が未定義`);
  }
  return { errors, notes: [`場所 ${locIds.size} / NPC ${npcIds.size} / フラグ ${flagIds.size} / 出来事 ${listOf(sc.events).length} / 結末 ${listOf(sc.endings).length}`] };
}
