// ポイント計算とキャラクター検証。ルールデータ（data/rules/*.json）を受け取り、
// コストと技能値を計算する。AIはここで決まった数値を変えられない。
import { modGear } from './gear.mjs';

const TIERS = ['easy', 'average', 'hard'];

/** その時代での品物の姿。 */
function inEra({ modern, ...e }, era, here) {
  return { ...e, ...(era === 'modern' ? modern : null), ...(here ? {} : { foreign: true }) };
}

/**
 * ルールデータを索引化する。extensions はワールド・シナリオが足す技能・特徴・装備（上の層から順に、null 可）。
 * 拡張は { skills, traits, reincarnation, equipment, kits?, restrictions?, allowedOrigins?, limits? } の形。
 * restrictions に挙げたidは使えなくなる（ワールドが禁じる技能など）。allowedOrigins は選べる転生の型。
 * era は世界の時代（'old' か 'modern'）。その時代だけの初期セット・特徴を選り分ける。時代に合わない品物には foreign を付け、店や候補に出さない
 * （すでに持っている物は、そのまま使える）。品物に時代ごとの言い方（modern: { name, notes, shop }）があれば、それに替える。
 * @param {{core, skills, traits, reincarnation, equipment, origins}} data 各JSONの中身
 */
export function buildRules(data, ...extensions) {
  const exts = extensions.filter(Boolean);
  const merged = (key, base) => {
    const off = new Set(exts.flatMap((e) => e.restrictions?.[key] ?? []));
    return [...base, ...exts.flatMap((e) => e[key] ?? [])].filter((x) => !off.has(x.id));
  };
  const era = exts.find((e) => e.era)?.era ?? null;
  const fits = (x) => !era || !x.era || x.era === era;
  const limits = exts.map((e) => e.limits).filter(Boolean); // 作成時の上限を、世界ごとに変える（桁違いに強い人で遊ぶ世界など）
  const allowed = [...exts].reverse().find((e) => Array.isArray(e.allowedOrigins))?.allowedOrigins ?? null;
  return {
    core: limits.length ? { ...data.core, creation: Object.assign({}, data.core.creation, ...limits) } : data.core,
    skills: new Map(merged('skills', data.skills.skills).map((s) => [s.id, s])),
    traits: new Map(merged('traits', data.traits.traits).filter(fits).map((t) => [t.id, t])),
    reincarnation: new Map(merged('reincarnation', data.reincarnation.reincarnation).map((t) => [t.id, t])),
    equipment: new Map(merged('equipment', data.equipment.equipment).map((e) => [e.id, inEra(e, era, fits(e))])),
    gearGroups: data.equipment.groups ?? {},
    tools: data.equipment.tools ?? {},
    kits: merged('kits', []).concat(data.equipment.kits ?? []).filter((k) => fits(k) && !exts.some((e) => e.restrictions?.kits?.includes(k.id))),
    skillTags: data.skills.tags ?? {},
    names: new Map([...data.skills.skills, ...data.traits.traits, ...data.reincarnation.reincarnation].map((x) => [x.id, x.name])), // この世界で使えないものも、名前で言えるように
    origins: new Map((data.origins?.origins ?? []).map((o) => [o.id, o])),
    allowedOrigins: allowed,
  };
}

/**
 * 対象を選んで初めて効く特徴（武芸の才・天賦の才など）の選択肢 [{ id, name }]。そうでない特徴なら null。
 * 選んだものは entry.detail に id で入れる。
 */
export function targetsOf(rules, def) {
  for (const e of def?.effects ?? []) {
    if (e.type === 'chosenSkill') return [...rules.skills.values()].filter((s) => (s.tags ?? []).includes(e.tag)).map(({ id, name }) => ({ id, name }));
    if (e.type === 'skillCostTier') return Object.entries(rules.skillTags).map(([id, name]) => ({ id, name }));
  }
  return null;
}

/** 名前で書かれた対象を id に直す（AIは「魔法」「剣術」のように書くことがある）。見つからなければ null。 */
export function targetId(rules, def, detail) {
  const list = targetsOf(rules, def) ?? [];
  const q = String(detail ?? '').trim();
  if (!q) return null;
  return (list.find((t) => t.id === q || t.name === q)
    ?? list.filter((t) => q.includes(t.name) || t.name.includes(q)).sort((a, b) => b.name.length - a.name.length)[0])?.id ?? null;
}

/** 特徴の中身を、人が読む言葉で返す（id で持っている対象は名前に直す）。 */
export function detailText(rules, def, entry) {
  return targetsOf(rules, def)?.find((t) => t.id === entry.detail)?.name ?? entry.detail ?? '';
}

/** 特徴1つのコスト。options / cost + costPerLevel * level のどちらか。選ぶ物をまだ選んでいなければ（option が空）0。 */
export function traitCost(def, entry) {
  if (def.options) {
    if (entry.option === '') return 0;
    const opt = def.options.find((o) => o.id === entry.option);
    if (!opt) throw new Error(`${def.name}: 選択肢 "${entry.option}" がありません`);
    return opt.cost;
  }
  const level = entry.level ?? (def.costPerLevel ? def.minLevel ?? 1 : 0);
  return (def.cost ?? 0) + (def.costPerLevel ?? 0) * level;
}

/** 能力値や意志・知覚を、基準から n 段動かすのに使うポイント。下げて戻るのは、上げるときの半分ほど。 */
export const stepCost = (x, n) => n * (n < 0 ? x.refundPerLevel ?? x.costPerLevel : x.costPerLevel);

/** 技能に使えるポイント値か（1, 2, 4, 8, 12, ...）。 */
export function isValidSkillPoints(p) {
  return p === 1 || p === 2 || (p >= 4 && p % 4 === 0);
}

/** ポイントと難度から、基準能力値への修正を出す。1pt・2pt・4ptは表のとおりで、そのあとは4ptごとに+1。 */
export function skillOffset(points, difficulty, core) {
  const [one, two, four] = core.skillCost.offsets[difficulty];
  return points === 1 ? one : points === 2 ? two : four + (points - 4) / 4;
}

/**
 * 能力値 base から、習ったぶんだけで出せる技能値 { value, reach }。points が 0 なら、習わずに試すときの値。
 * 能力値がどれだけ高くても、習いかたが浅いうちは reach までしか届かない（特徴や道具の修正は、このあとに足す）。届く所に限りがなければ null。
 */
export function taught(points, difficulty, base, core) {
  const raw = base + (points > 0 ? skillOffset(points, difficulty, core) : core.skillCost.untrainedPenalty);
  const r = core.skillCost.reach[points > 0 ? points : 0];
  const reach = r === undefined ? null : Math.max(core.creation.skillValueCap, 16) + r;
  return { value: reach === null ? raw : Math.min(raw, reach), reach };
}

function levelOf(def, entry) {
  return entry.level ?? (def.costPerLevel ? def.minLevel ?? 1 : 0);
}

/** 前世のある型か（前世の欄と「前世の知識」の前提）。型が未選択なら、あるものとして扱う。 */
export const hasPastLife = (originDef) => originDef?.reincarnated !== false;
/** 転生技能（覚醒者では「覚醒スキル」）を取れる型か。 */
export const canTakeSpecial = (originDef) => originDef?.specialSkills !== false;

/** 転生の型によって自動で付く特徴（現地人の「土地の者」など）。 */
export function grantedTraits(rules, ch) {
  const type = ch.origin?.type;
  if (!type) return [];
  return [...rules.traits.values()].filter((t) => t.grantedBy === type);
}

/** キャラクターが持つ特徴・転生技能を {def, entry, level} の列にする。 */
function ownedEffects(rules, ch) {
  const out = grantedTraits(rules, ch).map((def) => ({ def, entry: { id: def.id }, level: 0 }));
  for (const e of ch.traits ?? []) {
    const def = rules.traits.get(e.id);
    if (def) out.push({ def, entry: e, level: levelOf(def, e) });
  }
  for (const e of ch.reincarnation ?? []) {
    const def = rules.reincarnation.get(e.id);
    if (def) out.push({ def, entry: e, level: levelOf(def, e) });
  }
  return out;
}

function effectValue(eff, level, entry) {
  if (eff.valueByOption) return eff.valueByOption[entry.option] ?? 0;
  const v = eff.value ?? 0;
  return eff.perLevel ? v * Math.max(level, 0) : v;
}

/** 技能定義（シナリオ固有・前世の知識による独自技能を含む）を引く。 */
export function skillDef(rules, ch, id) {
  return rules.skills.get(id) ?? (ch.customSkills ?? []).find((s) => s.id === id);
}

/** 天賦の才などで難度を軽くした結果。 */
export function effectiveDifficulty(rules, ch, def) {
  let idx = TIERS.indexOf(def.difficulty);
  for (const { def: t, entry } of ownedEffects(rules, ch)) {
    for (const eff of t.effects ?? []) {
      if (eff.type === 'skillCostTier' && (def.tags ?? []).includes(entry.detail)) {
        idx = Math.max(0, idx + eff.shift);
      }
    }
  }
  return TIERS[idx];
}

/** 能力値・派生値の現在値。 */
export function derivedValues(rules, ch) {
  const a = ch.attributes;
  const b = ch.derivedBought ?? {};
  const v = {
    st: a.st, dx: a.dx, iq: a.iq, ht: a.ht,
    hp: Math.ceil((a.st + a.ht) / 2) + (b.hp ?? 0),
    mp: a.iq + (b.mp ?? 0),
    will: a.iq + (b.will ?? 0),
    per: a.iq + (b.per ?? 0),
    speed: (a.dx + a.ht) / 4,
    dodge: Math.floor(a.dx / 2) + 3,
    str_bonus: Math.floor((a.st - 10) / 2),
    parry: 0, block: 0, reaction: 0, dr: 0,
  };
  for (const { def, entry, level } of ownedEffects(rules, ch)) {
    for (const eff of def.effects ?? []) {
      if (eff.type === 'derived') v[eff.target] += effectValue(eff, level, entry);
      if (eff.type === 'derivedMultiplier') v[eff.target] *= eff.value;
    }
  }
  // 身に着けている品（ゆかりの品など）
  for (const { def } of modGear(rules, ch)) {
    for (const [k, n] of Object.entries(def.mods ?? {})) if (k in v) v[k] += n;
  }
  // 冒険中の反動や一時的な強化（engine/powers.mjs の印）
  for (const m of ch.state?.marks ?? []) {
    for (const [k, n] of Object.entries(m.mods ?? {})) if (k in v) v[k] += n;
  }
  return v;
}

/** 技能値（常時有効な特徴の修正込み）。未修得なら既定値、使えなければ null。奪った・真似た技能の方が高ければそちら。 */
export function skillValue(rules, ch, id, derived = derivedValues(rules, ch)) {
  const own = ownSkillValue(rules, ch, id, derived);
  const b = ch.state?.borrowed;
  return b?.skill === id ? Math.max(own ?? -Infinity, b.value) : own;
}

function ownSkillValue(rules, ch, id, derived) {
  const def = skillDef(rules, ch, id);
  if (!def) return null;
  const owned = ownedEffects(rules, ch);
  if (def.requires && !owned.some((o) => o.def.id === def.requires)) return null;
  const points = (ch.skills ?? {})[id] ?? 0;
  const base = derived[def.attr];
  // 武器マスターのように、習っていなくても一定の腕前になるもの
  const floors = owned.flatMap((o) => o.def.effects ?? [])
    .filter((e) => e.type === 'skillFloor' && e.tags.some((t) => (def.tags ?? []).includes(t)))
    .map((e) => Math.min(rules.core.creation.skillValueCap, base + e.offset));
  let value = floors.length ? Math.max(...floors) : null;
  if (points > 0) value = Math.max(value ?? -Infinity, taught(points, effectiveDifficulty(rules, ch, def), base, rules.core).value);
  else if (def.default) value = Math.max(value ?? -Infinity, taught(0, def.difficulty, base, rules.core).value);
  if (value === null) return null;

  for (const { def: t, entry, level } of owned) {
    for (const eff of t.effects ?? []) {
      if (eff.type === 'skill' && eff.target === id) value += effectValue(eff, level, entry);
      if (eff.type === 'tag' && (def.tags ?? []).includes(eff.target)) value += effectValue(eff, level, entry);
      if (eff.type === 'chosenSkill' && entry.detail === id) value += effectValue(eff, level, entry);
    }
  }
  return value;
}

/** 選んだ武器だけに付く受けの修正（武芸の才）。 */
export function chosenParry(rules, ch, skillId) {
  return ownedEffects(rules, ch).reduce((n, { def, entry }) => n
    + (def.effects ?? []).reduce((m, e) => m + (e.type === 'chosenSkill' && entry.detail === skillId ? e.parry ?? 0 : 0), 0), 0);
}

/** ポイント内訳。前世の知識の無償ポイントは技能コストから差し引く。 */
export function pointBreakdown(rules, ch) {
  const core = rules.core;
  const attrs = core.attributes.reduce((s, at) => s + stepCost(at, ch.attributes[at.id] - at.base), 0);
  const derived = core.derived.reduce((s, d) => s + stepCost(d, (ch.derivedBought ?? {})[d.id] ?? 0), 0);

  // 能力値・意志・知覚を下げて戻る分。欠点と合わせて、作成時の上限までにする
  const lowered = core.attributes.reduce((s, at) => s + Math.min(0, stepCost(at, ch.attributes[at.id] - at.base)), 0) + core.derived.reduce((s, d) => s + Math.min(0, stepCost(d, (ch.derivedBought ?? {})[d.id] ?? 0)), 0);

  let skills = Object.values(ch.skills ?? {}).reduce((s, p) => s + p, 0);
  for (const e of ch.reincarnation ?? []) {
    const def = rules.reincarnation.get(e.id);
    for (const eff of def?.effects ?? []) {
      if (eff.type === 'customSkill' && e.customSkillId) {
        const spent = (ch.skills ?? {})[e.customSkillId] ?? 0;
        skills -= Math.min(spent, eff.freePoints);
      }
    }
  }

  let advantages = 0, disadvantages = 0, reincarnation = 0;
  for (const e of ch.traits ?? []) {
    const def = rules.traits.get(e.id);
    if (!def) continue;
    const c = traitCost(def, e);
    if (c < 0) disadvantages += c; else advantages += c;
  }
  for (const e of ch.reincarnation ?? []) {
    const def = rules.reincarnation.get(e.id);
    if (def) reincarnation += traitCost(def, e);
  }
  const spent = attrs + derived + skills + advantages + disadvantages + reincarnation;
  // 解けた呪いの分（pointsDebt）は、成長ポイントで返し終えるまで持ち点に足しておく
  const total = ch.pointsTotal + (ch.pointsDebt ?? 0);
  return { attrs, derived, lowered, skills, advantages, disadvantages, reincarnation, spent, total, unspent: total - spent };
}

/** 冒険に出る前か後かで、確かめ方を変える（validateCharacter に渡すもの）。 */
export const checkAs = (ch) => (ch.before ? { phase: 'play', previous: ch.before } : { phase: ch.history?.length ? 'play' : 'creation' });

/**
 * キャラクターを検証する。phase: "creation"（作成時の上限を適用）か "play"。
 * previous を渡すと、成長時に転生技能を新規取得していないかも確かめる。
 * unknown は、この世界のルールにないもの。errors の文にはidを出さないので、画面はこれで名前と外す所を決める。
 */
export function validateCharacter(rules, ch, { phase = 'creation', previous = null } = {}) {
  const errors = [];
  const unknown = []; // この世界のルールにないもの { at: errors の何番目か, kind, id }
  const warn = [];
  const core = rules.core;
  const cr = core.creation;
  const strange = (kind, label, id) => {
    unknown.push({ at: errors.length, kind, id });
    errors.push(`この世界では使えない${label}${rules.names?.has(id) ? `「${rules.names.get(id)}」` : ''}が残っています`);
  };

  for (const at of core.attributes) {
    const v = ch.attributes?.[at.id];
    if (!Number.isInteger(v)) { errors.push(`${at.name}が未設定です`); continue; }
    if (phase === 'creation' && (v < cr.attributeMin || v > cr.attributeMax)) {
      errors.push(`${at.name} ${v} は作成時の範囲 ${cr.attributeMin}〜${cr.attributeMax} の外です`);
    }
  }
  for (const d of core.derived) {
    const v = (ch.derivedBought ?? {})[d.id] ?? 0;
    if (v < d.minBought || v > d.maxBought) errors.push(`${d.name}の購入数 ${v} は ${d.minBought}〜${d.maxBought} の外です`);
  }

  const owned = new Set([...(ch.traits ?? []), ...(ch.reincarnation ?? [])].map((e) => e.id));
  const seen = new Set();
  const checkEntry = (e, def, kind, label) => {
    if (!def) { strange(kind, label, e.id); return; }
    if (seen.has(e.id)) errors.push(`${def.name}が重複しています`);
    seen.add(e.id);
    if (def.options && !def.options.some((o) => o.id === e.option)) errors.push(`${def.name}: 選択肢を選んでください`);
    if (def.costPerLevel) {
      const lv = e.level ?? def.minLevel ?? 1;
      if (lv < (def.minLevel ?? 1) || lv > def.maxLevel) errors.push(`${def.name}: レベル ${lv} は ${def.minLevel ?? 1}〜${def.maxLevel} の外です`);
    }
    const targets = targetsOf(rules, def);
    if (targets) { if (!targets.some((t) => t.id === e.detail)) errors.push(`${def.name}: 対象を選んでください（選ぶまで効果がありません）`); }
    else if (def.requiresDetail && !e.detail) errors.push(`${def.name}: 内容を書いてください`);
    if (def.requiresTrait && !owned.has(def.requiresTrait)) errors.push(`${def.name}には「${rules.traits.get(def.requiresTrait)?.name ?? def.requiresTrait}」が必要です`);
  };
  for (const e of ch.traits ?? []) {
    const def = rules.traits.get(e.id);
    checkEntry(e, def, 'traits', '特徴');
    if ((ch.gaveUp ?? []).includes(e.id)) errors.push(`${def?.name ?? e.id}は、失くしてあきらめた品なので、もう一度取ることはできません`);
    if (def?.grantedBy) errors.push(`${def.name}は転生のしかたによって自動で付く特徴なので、取得できません`);
  }
  for (const e of ch.reincarnation ?? []) checkEntry(e, rules.reincarnation.get(e.id), 'reincarnation', '転生技能');
  for (const id of owned) {
    const def = rules.traits.get(id) ?? rules.reincarnation.get(id);
    for (const x of def?.excludes ?? []) {
      if (owned.has(x)) errors.push(`「${def.name}」と「${(rules.traits.get(x) ?? rules.reincarnation.get(x))?.name ?? x}」は一緒に取れません`);
    }
  }
  if (phase === 'creation') {
    for (const e of ch.equipment ?? []) {
      const def = rules.equipment.get(e.id);
      if (def?.summonOnly) errors.push(`${def.name}は最初から持つことはできません`);
    }
  }

  const originType = ch.origin?.type;
  const originDef = originType ? rules.origins?.get(originType) : null;
  if (originType && rules.origins?.size && !originDef) errors.push(`転生のしかた "${originType}" は定義されていません`);
  if (originType && rules.allowedOrigins && !rules.allowedOrigins.includes(originType)) {
    errors.push(`この世界では、転生のしかた「${originDef?.name ?? originType}」は選べません`);
  }
  if (originDef && !canTakeSpecial(originDef) && (ch.reincarnation ?? []).length) {
    errors.push(`${originDef.name}は転生技能を取れません（転生していないため）`);
  } else if (originDef && !hasPastLife(originDef)) {
    for (const e of ch.reincarnation ?? []) {
      const def = rules.reincarnation.get(e.id);
      if (def?.requiresPastLife) errors.push(`${originDef.name}には前世がないので、「${def.name}」は取れません`);
    }
  }

  if (previous) {
    const before = new Set((previous.reincarnation ?? []).map((e) => e.id));
    for (const e of ch.reincarnation ?? []) {
      if (!before.has(e.id)) errors.push(`転生技能「${rules.reincarnation.get(e.id)?.name ?? e.id}」は作成時にしか取得できません`);
    }
    const beforeTraits = new Map((previous.traits ?? []).map((e) => [e.id, e]));
    for (const e of ch.traits ?? []) {
      const def = rules.traits.get(e.id);
      if (def?.kind !== 'disadvantage') continue;
      const was = beforeTraits.get(e.id);
      if (!was) errors.push(`欠点「${def.name}」は、冒険に出たあとは新しく取れません`);
      else if (traitCost(def, e) < traitCost(def, was)) errors.push(`欠点「${def.name}」は、冒険に出たあとは重くできません`);
    }
  }

  for (const [id, p] of Object.entries(ch.skills ?? {})) {
    const def = skillDef(rules, ch, id);
    if (!def) { strange('skills', '技能', id); continue; }
    if (!isValidSkillPoints(p)) errors.push(`${def.name}: ${p}pt は使えません（1, 2, 4, 8, 12...）`);
    if (def.requires && !owned.has(def.requires)) errors.push(`${def.name}には「${rules.traits.get(def.requires)?.name}」が必要です`);
  }

  const bd = pointBreakdown(rules, ch);
  if (phase === 'creation') {
    const back = -(bd.disadvantages + bd.lowered);
    if (back > -cr.disadvantageLimit) errors.push(`${bd.disadvantages ? '欠点' : '能力値を下げること'}で戻るポイント ${back}${bd.disadvantages && bd.lowered ? `（能力値を下げた分の${-bd.lowered}を含む）` : ''} が上限 ${-cr.disadvantageLimit} を超えています`);
    if (bd.reincarnation > cr.reincarnationLimit) errors.push(`転生技能の合計 ${bd.reincarnation}pt が上限 ${cr.reincarnationLimit}pt を超えています`);
  }
  if (bd.unspent < 0) errors.push(`ポイントが ${-bd.unspent} 足りません（使用 ${bd.spent} / ${bd.total}）`);
  if (bd.unspent > 0) warn.push(`未使用ポイントが ${bd.unspent} あります`);

  const derived = derivedValues(rules, ch);
  const skillValues = {};
  for (const id of Object.keys(ch.skills ?? {})) {
    const v = skillValue(rules, ch, id, derived);
    skillValues[id] = v;
    if (phase === 'creation' && v !== null && v > cr.skillValueCap) {
      errors.push(`${skillDef(rules, ch, id).name} ${v} が作成時の上限 ${cr.skillValueCap} を超えています`);
    }
  }
  return { ok: errors.length === 0, errors, unknown, warnings: warn, breakdown: bd, derived, skillValues };
}
