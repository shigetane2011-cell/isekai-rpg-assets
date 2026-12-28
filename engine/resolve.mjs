// セッションの解決エンジン。AIの裁定（ai-gm.md の形式）を受け取り、ダイス・ダメージ・移動・出来事・結末を確定させる。
// AIは数値を決めない。ここで決まった結果だけが状態を変える。ブラウザ・Node 両対応の純粋なES module。
import { check, rollDice, defaultRng } from './dice.mjs';
import { buildRules, derivedValues, skillValue, skillDef, grantedTraits } from './points.mjs';
import { worldExtension } from './validate.mjs';
import { ownedEffect, usesLeft, markUsed, powersOf, whyNot, pay, addMark, rollMod, tickMarks, passNight, betterRoll } from './powers.mjs';

export const ATTR_IDS = ['st', 'dx', 'iq', 'ht', 'will', 'per'];
const ATTR_NAME = { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' };
const ATTITUDES = ['hostile', 'unfriendly', 'neutral', 'favorable', 'friendly'];
const KINDS = ['no_roll', 'check', 'contest', 'attack', 'spell', 'move', 'rest', 'use_item', 'power', 'ooc', 'refuse'];
/** 転生技能を添えて有利にできる行動。 */
const BOOSTABLE = ['no_roll', 'check', 'contest', 'attack', 'spell', 'move'];

// ---------- 準備 ----------

/** 本体 → ワールド → シナリオの順に拡張を重ねたルール索引。 */
export function rulesFor(data, world, scenario) {
  return buildRules(data, worldExtension(world), scenario?.ruleExtensions ?? null);
}

/** 新しい1人用セッションの状態を作る。world と scenario は丸ごと写して版を固定する。 */
export function initSession(rules, world, scenario, character) {
  const pc = structuredClone(character);
  const d = derivedValues(rules, pc);
  pc.state = { hp: d.hp, mp: d.mp, conditions: [], used: {}, marks: [], borrowed: null };
  for (const { eff } of ownedEffect(rules, pc, 'income')) pc.money = (pc.money ?? 0) + (eff.start ?? 0);
  const npcs = {};
  for (const loc of scenario.locations) {
    for (const id of loc.npcs ?? []) {
      const def = scenario.npcs.find((n) => n.id === id);
      if (def && !npcs[id]) npcs[id] = { hp: npcMaxHp(rules, def), attitude: def.attitude ?? 'neutral', location: loc.id, status: 'active' };
    }
  }
  const flags = Object.fromEntries((scenario.flags ?? []).map((f) => [f.id, f.initial ?? false]));
  return {
    kind: 'solo',
    status: 'active',
    world: structuredClone(world),
    worldId: world.id,
    worldVersion: world.version,
    scenario: structuredClone(scenario),
    scenarioId: scenario.id,
    scenarioVersion: scenario.version,
    rulesVersion: rules.core.rulesVersion,
    pc,
    location: scenario.start.locationId,
    time: scenario.start.time ?? '',
    flags,
    npcs,
    revealedClues: [],
    firedEvents: [],
    triggeredHazards: [],
    round: 0,
    summary: '',
    summaryUpTo: 0,
    pendingGmTexts: [],
    logCount: 0,
    ending: null,
  };
}

function npcMaxHp(rules, def) {
  if (def.statblock) return def.statblock.hp;
  if (def.sheet) return derivedValues(rules, def.sheet).hp;
  return 10;
}

// ---------- 参照 ----------

export const currentLocation = (s) => s.scenario.locations.find((l) => l.id === s.location);
export const npcDef = (s, id) => s.scenario.npcs.find((n) => n.id === id);

/** 今いる場所にいる、退場していないNPC。 */
export function presentNpcs(s) {
  return Object.entries(s.npcs)
    .filter(([, rt]) => rt.location === s.location && rt.status === 'active')
    .map(([id, rt]) => ({ id, def: npcDef(s, id), rt }));
}

export function evalCond(c, flags) {
  if (!c) return true;
  if (c.all) return c.all.every((x) => evalCond(x, flags));
  if (c.any) return c.any.some((x) => evalCond(x, flags));
  if (c.not) return !evalCond(c.not, flags);
  if (c.flag) return (flags[c.flag] ?? false) === (c.eq ?? true);
  return true;
}

/** 出口と、今通れるかどうか。 */
export function exitsOf(s) {
  return (currentLocation(s).exits ?? []).map((x) => ({ ...x, open: evalCond(x.condition, s.flags) }));
}

/** PCの戦闘に関わる値。 */
export function pcCombat(rules, pc) {
  const d = derivedValues(rules, pc);
  const equipped = (pc.equipment ?? []).filter((e) => e.equipped).map((e) => rules.equipment.get(e.id)).filter(Boolean);
  const weapons = equipped.filter((e) => e.kind === 'weapon');
  const weapon = weapons[0] ?? rules.equipment.get('unarmed');
  const shield = equipped.find((e) => e.kind === 'shield');
  const armor = equipped.filter((e) => e.kind === 'armor');
  const dr = armor.filter((a) => a.location !== 'head').reduce((m, a) => Math.max(m, a.dr), 0);
  const drHead = armor.filter((a) => a.location === 'head').reduce((m, a) => Math.max(m, a.dr), 0);
  const dodgePenalty = armor.reduce((s2, a) => s2 + (a.dodgePenalty ?? 0), 0);
  const dodge = d.dodge + dodgePenalty + (shield?.dodgeBonus ?? 0);
  const weaponSkill = skillValue(rules, pc, weapon.skill, d);
  const parry = weapon.ranged || weaponSkill === null ? null
    : Math.floor(weaponSkill / 2) + 3 + d.parry + (weapon.id === 'quarterstaff' ? 1 : 0) + (weapon.skill === 'dagger' ? -1 : 0);
  const shieldSkill = shield ? skillValue(rules, pc, 'shield', d) : null;
  const block = shieldSkill === null ? null : Math.floor(shieldSkill / 2) + 3 + (shield.blockBonus ?? 0) + d.block;
  return { derived: d, weapons, weapon, weaponSkill, dodge, parry, block, dr, drHead };
}

// ---------- 裁定の検証 ----------

/** 指定の種類の効果。型によって自動で付く特徴も含む。1つの特徴に2つ以上あれば、2つ目からは id に #2 を付けて区別する。 */
function ownedWithEffect(rules, pc, type) {
  const granted = grantedTraits(rules, pc).map((def) => ({ id: def.id }));
  const seen = {};
  return ownedEffect(rules, { traits: [...granted, ...(pc.traits ?? [])], reincarnation: pc.reincarnation }, type).map((x) => {
    const n = (seen[x.def.id] = (seen[x.def.id] ?? 0) + 1);
    return { ...x, key: n === 1 ? x.def.id : `${x.def.id}#${n}` };
  });
}

function effectAmount(eff, entry, def) {
  if (eff.valueByOption) return eff.valueByOption[entry.option] ?? 0;
  if (eff.modifierByOption) return eff.modifierByOption[entry.option] ?? 0;
  const lv = entry.level ?? (def.costPerLevel ? def.minLevel ?? 1 : 0);
  const v = eff.value ?? eff.modifier ?? 0;
  return eff.perLevel ? v * lv : v;
}

/** 状況依存の特徴の一覧（AIに渡す用）。 */
export function situationalTraits(rules, pc) {
  return ownedWithEffect(rules, pc, 'situational').map(({ key, def, entry, eff }) => ({ id: key, name: def.name, value: effectAmount(eff, entry, def), applies: eff.applies }));
}
export function urgeTraits(rules, pc) {
  return ownedWithEffect(rules, pc, 'urge').map(({ key, def, entry, eff }) => ({ id: key, name: def.name, check: eff.check, modifier: effectAmount(eff, entry, def), when: eff.when }));
}

/** 判定に使える技能か能力値か。使えなければ理由を返す。 */
function usableSkill(rules, pc, id) {
  if (ATTR_IDS.includes(id)) return { ok: true };
  const def = skillDef(rules, pc, id);
  if (!def) return { ok: false, why: `技能 "${id}" は存在しない` };
  if (skillValue(rules, pc, id) === null) return { ok: false, why: `${def.name}は未修得では使えない` };
  return { ok: true };
}

/**
 * AIの裁定を検証・正規化する。problems があれば差し戻す（1回まで）。
 * 範囲外の修正値は切り詰め、持っていない特徴は捨てる（problems には入れない）。
 */
export function sanitizeAdjudication(rules, s, raw) {
  const problems = [];
  const pc = s.pc;
  const j = rules.core.judging;
  const kind = KINDS.includes(raw?.kind) ? raw.kind : null;
  if (!kind) return { adj: null, problems: [`kind "${raw?.kind}" は使えない`] };
  const adj = { kind, summary: String(raw.summary ?? '').slice(0, 120) };
  const clampMod = (m) => Math.max(j.situationalModifierMin, Math.min(j.situationalModifierMax, Math.round(Number(m) || 0)));
  const sit = new Map(situationalTraits(rules, pc).map((t) => [t.id, t]));
  const urges = new Map(urgeTraits(rules, pc).map((t) => [t.id, t]));
  adj.urges = (Array.isArray(raw.urges) ? raw.urges : []).map((u) => String(u?.trait ?? u)).filter((id) => urges.has(id));
  adj.visibility = raw.visibility === 'actor' ? 'actor' : 'all';
  const present = new Map(presentNpcs(s).map((n) => [n.id, n]));

  if (kind === 'check' || kind === 'contest') {
    const c = raw.check ?? {};
    const u = usableSkill(rules, pc, String(c.skill));
    if (!u.ok) problems.push(u.why);
    adj.check = {
      skill: String(c.skill),
      modifier: clampMod(c.modifier),
      modifierReason: String(c.modifierReason ?? '').slice(0, 120),
      appliedTraits: (Array.isArray(c.appliedTraits) ? c.appliedTraits : []).map(String).filter((id) => sit.has(id)),
      clue: null,
    };
    const loc = currentLocation(s);
    if (c.clue && (loc.clues ?? []).some((x) => x.id === c.clue) && !s.revealedClues.includes(c.clue)) adj.check.clue = String(c.clue);
    if (kind === 'contest') {
      const opp = c.opponent ?? {};
      if (!present.has(opp.npc)) problems.push(`対抗する相手 "${opp.npc}" はこの場にいない`);
      adj.check.opponent = { npc: String(opp.npc), skill: String(opp.skill ?? 'will') };
    }
  } else if (kind === 'attack') {
    const a = raw.attack ?? {};
    if (!present.has(a.target)) problems.push(`攻撃対象 "${a.target}" はこの場にいない`);
    const prof = pcCombat(rules, pc);
    const weapon = prof.weapons.find((w) => w.id === a.weapon) ?? prof.weapon;
    if (skillValue(rules, pc, weapon.skill) === null) problems.push(`${weapon.name}を扱う技能（${skillDef(rules, pc, weapon.skill)?.name}）を持っていない`);
    const locs = rules.core.combat.hitLocations.map((h) => h.id);
    adj.attack = {
      target: String(a.target),
      weapon: weapon.id,
      maneuver: ['normal', 'all_out_hit', 'all_out_damage'].includes(a.maneuver) ? a.maneuver : 'normal',
      location: locs.includes(a.location) ? a.location : 'torso',
      modifier: clampMod(a.modifier),
      modifierReason: String(a.modifierReason ?? '').slice(0, 120),
    };
  } else if (kind === 'spell') {
    const sp = raw.spell ?? {};
    const scales = rules.core.magic.scales.map((x) => x.id);
    const school = String(sp.school);
    const sd = rules.skills.get(school);
    if (!sd || !(sd.tags ?? []).includes('magic') || skillValue(rules, pc, school) === null) problems.push(`魔法 "${school}" は使えない（未修得か魔法適性がない）`);
    const scale = scales.includes(sp.scale) ? sp.scale : 'minor';
    const sc = rules.core.magic.scales.find((x) => x.id === scale);
    if (pc.state.mp < sc.mp) problems.push(`MPが足りない（必要 ${sc.mp}、残り ${pc.state.mp}）`);
    const form = ['attack', 'heal', 'other'].includes(sp.form) ? sp.form : 'other';
    if (form === 'attack' && !present.has(sp.target)) problems.push(`魔法の対象 "${sp.target}" はこの場にいない`);
    adj.spell = {
      school, scale, form, area: !!sp.area,
      target: form === 'heal' ? 'self' : String(sp.target ?? ''),
      resist: ['dodge', 'will', 'ht', 'none'].includes(sp.resist) ? sp.resist : 'dodge',
      modifier: clampMod(sp.modifier),
      modifierReason: String(sp.modifierReason ?? '').slice(0, 120),
    };
  } else if (kind === 'move') {
    const ex = exitsOf(s).find((x) => x.to === raw.move?.to);
    if (!ex) problems.push(`出口 "${raw.move?.to}" はここにない`);
    else if (!ex.open) problems.push(`出口「${ex.label}」はまだ通れない`);
    adj.move = { to: String(raw.move?.to) };
  } else if (kind === 'rest') {
    adj.rest = { kind: raw.rest?.kind === 'night' ? 'night' : 'short' };
  } else if (kind === 'use_item') {
    const id = String(raw.item?.id);
    const has = (pc.equipment ?? []).find((e) => e.id === id && (e.qty ?? 1) > 0);
    const def = rules.equipment.get(id);
    if (!has || def?.kind !== 'consumable') problems.push(`使える消耗品 "${id}" を持っていない`);
    adj.item = { id };
  } else if (kind === 'power') {
    adj.power = sanitizePower(rules, s, raw.power ?? {}, clampMod, problems);
  } else if (kind === 'ooc') {
    adj.question = String(raw.question ?? '').slice(0, 300);
  } else if (kind === 'refuse') {
    adj.reason = String(raw.reason ?? '').slice(0, 300);
  }
  if (BOOSTABLE.includes(kind) && raw.power?.id) {
    const p = powersOf(rules, pc).find((x) => x.id === raw.power.id);
    if (!p) problems.push(`転生技能 "${raw.power.id}" は持っていないか、自分の意思で使うものではない`);
    else if (p.eff.mode !== 'boost') problems.push(`「${p.name}」は kind を power にして使う`);
    else {
      const extra = adj.spell ? rules.core.magic.scales.find((x) => x.id === adj.spell.scale).mp : 0;
      const why = whyNot(pc, p, extra);
      if (why) problems.push(why); else adj.power = { id: p.id };
    }
  }
  return { adj, problems };
}

/** 転生技能そのものを使う行動（kind: power）の検証。 */
function sanitizePower(rules, s, raw, clampMod, problems) {
  const pc = s.pc;
  const p = powersOf(rules, pc).find((x) => x.id === raw.id);
  if (!p) { problems.push(`転生技能 "${raw.id}" は持っていないか、自分の意思で使うものではない`); return null; }
  const { eff, name } = p;
  if (eff.mode !== 'act') { problems.push(`「${name}」は、それで有利にする行動（check / contest / attack / spell / move / no_roll）に power を添えて使う`); return null; }
  const why = whyNot(pc, p);
  if (why) problems.push(why);
  if (eff.calm && presentNpcs(s).some((n) => n.rt.attitude === 'hostile')) problems.push(`敵がいる間は「${name}」を使えない`);
  const out = { id: p.id, modifier: clampMod(raw.modifier), modifierReason: String(raw.modifierReason ?? '').slice(0, 120) };
  const here = eff.target === 'defeated'
    ? Object.entries(s.npcs).filter(([, rt]) => rt.location === s.location && rt.status === 'defeated').map(([id]) => ({ id, def: npcDef(s, id) }))
    : presentNpcs(s);
  const target = raw.target ? here.find((n) => n.id === raw.target) : null;
  if (eff.target && !target) problems.push(`「${name}」の相手 "${raw.target ?? ''}" は${eff.target === 'defeated' ? '、この場に倒れていない' : 'この場にいない'}`);
  if (eff.target === 'monster' && target && target.def.kind !== 'monster') problems.push(`「${name}」は魔物にしか効かない`);
  if (eff.area && !presentNpcs(s).some((n) => ['hostile', 'unfriendly'].includes(n.rt.attitude))) problems.push(`「${name}」の相手になる、敵意のある者がいない`);
  if (eff.versus && raw.target && !target) problems.push(`「${name}」の相手 "${raw.target}" はこの場にいない`);
  if (target) out.target = target.id;
  if (eff.consent) out.summary = String(raw.promise || '').slice(0, 160);
  if (eff.consent && raw.consent !== true) problems.push(`「${name}」には相手の同意が要る（同意していれば consent を true にする）`);
  const kinds = eff.onSuccess.map((x) => x.kind);
  if (kinds.includes('borrow') && target) {
    const v = borrowable(rules, target.def)[raw.skill];
    if (v === undefined) problems.push(`${target.def.name}は技能 "${raw.skill ?? ''}" を持っていない（持っている技能: ${Object.keys(borrowable(rules, target.def)).join('、') || 'なし'}）`);
    else out.skill = String(raw.skill);
  }
  if (kinds.includes('scout')) {
    const ex = exitsOf(s).find((x) => x.to === raw.to);
    if (!ex) problems.push(`「${name}」で見る先 "${raw.to ?? ''}" は、ここから行ける場所ではない`); else out.to = ex.to;
  }
  const create = eff.onSuccess.find((x) => x.kind === 'create');
  if (create && raw.item) {
    const def = rules.equipment.get(String(raw.item));
    if (def && !def.summonOnly && def.id !== 'unarmed' && def.price <= create.maxPrice) out.item = def.id;
  }
  return out;
}

/** 奪う・真似ることのできる技能 { 技能id: 技能値 }。 */
export function borrowable(rules, def) {
  if (def.sheet) return Object.fromEntries(Object.keys(def.sheet.skills ?? {}).map((id) => [id, skillValue(rules, def.sheet, id)]).filter(([, v]) => v !== null));
  return { ...(def.statblock?.skills ?? {}) };
}

// ---------- 解決 ----------

function roll(rules, label, effective, rng) {
  const r = check(effective, rules.core.check, rng);
  return { label, effective, dice: r.dice, total: r.total, margin: r.margin, success: r.success, critical: r.critical };
}

function traitBonus(rules, pc, ids) {
  const sit = new Map(situationalTraits(rules, pc).map((t) => [t.id, t]));
  return ids.reduce((sum, id) => sum + (sit.get(id)?.value ?? 0), 0);
}

function baseValue(rules, pc, id) {
  if (ATTR_IDS.includes(id)) return derivedValues(rules, pc)[id];
  return skillValue(rules, pc, id);
}

function npcValue(rules, s, npcId, what) {
  const def = npcDef(s, npcId);
  if (def.statblock) {
    const sb = def.statblock;
    if (what in (sb.skills ?? {})) return sb.skills[what];
    if (['will', 'per', 'dodge'].includes(what)) return sb[what];
    if (what === 'ht') return sb.ht ?? 10;
    return 10;
  }
  if (def.sheet) {
    if (what === 'dodge') return derivedValues(rules, def.sheet).dodge;
    return baseValue(rules, def.sheet, what) ?? 10;
  }
  return 10;
}

const ATTR_LABEL = (rules, pc, id) => ATTR_NAME[id] ?? skillDef(rules, pc, id)?.name ?? id;

function damagePc(rules, s, raw, location, res) {
  const prof = pcCombat(rules, s.pc);
  const dr = location === 'head' ? prof.drHead : prof.dr;
  const mult = rules.core.combat.hitLocations.find((h) => h.id === location)?.damageMultiplier ?? 1;
  const dmg = Math.max(0, Math.floor(Math.max(0, raw - dr) * mult));
  const before = s.pc.state.hp;
  s.pc.state.hp -= dmg;
  res.hpChanges.push({ who: 'pc', delta: -dmg, raw, dr });
  return { dmg, before };
}

/** HPが0以下になったPCの意識・生死の判定。 */
function pcConsciousness(rules, s, res, rng) {
  const hp = s.pc.state.hp;
  if (hp > 0) return;
  const max = derivedValues(rules, s.pc).hp;
  const ht = derivedValues(rules, s.pc).ht;
  if (hp <= -2 * max) { s.status = 'down'; s.pc.state.conditions = ['dead']; res.pcDown = 'dead'; return; }
  if (hp <= -max) {
    const r = roll(rules, '死亡判定（体力）', ht, rng);
    res.rolls.push(r);
    if (!r.success) { s.status = 'down'; s.pc.state.conditions = ['dead']; res.pcDown = 'dead'; return; }
  }
  const r = roll(rules, '意識判定（体力）', ht, rng);
  res.rolls.push(r);
  if (!r.success) { s.status = 'down'; s.pc.state.conditions = ['unconscious']; res.pcDown = 'unconscious'; }
}

function damageNpc(rules, s, npcId, raw, location, res, { ignoreDr = false } = {}) {
  const def = npcDef(s, npcId);
  const rt = s.npcs[npcId];
  const dr = ignoreDr ? 0 : def.statblock?.dr ?? 0;
  const mult = rules.core.combat.hitLocations.find((h) => h.id === location)?.damageMultiplier ?? 1;
  const dmg = Math.max(0, Math.floor(Math.max(0, raw - dr) * mult));
  rt.hp -= dmg;
  res.hpChanges.push({ who: npcId, delta: -dmg, raw, dr });
  if (rt.hp <= 0) defeatNpc(s, npcId, res);
  return dmg;
}

function defeatNpc(s, npcId, res) {
  const rt = s.npcs[npcId];
  if (rt.status !== 'active') return;
  rt.status = 'defeated';
  res.defeated.push(npcId);
}

/** PCがNPCの攻撃を防御する（最も高い防御を自動で選ぶ）。失敗したとき、防御の振り直しが残っていれば自動で使う。 */
function pcDefend(rules, s, ranged, res, rng) {
  const prof = pcCombat(rules, s.pc);
  const options = [['回避', prof.dodge]];
  if (!ranged && prof.parry !== null) options.push(['受け', prof.parry]);
  if (prof.block !== null) options.push(['盾防御', prof.block]);
  const [label, value] = options.sort((a, b) => b[1] - a[1])[0];
  let r = roll(rules, `防御（${label}）`, value + (res.boost?.eff.defense ?? 0), rng);
  res.rolls.push(r);
  if (!r.success) {
    const re = ownedEffect(rules, s.pc, 'reroll').find((x) => x.eff.scope === 'defense' && usesLeft(s.pc, x.def.id, x.eff) > 0);
    if (re) {
      markUsed(s.pc, re.def.id);
      const again = roll(rules, `${re.def.name}で防御を振り直し`, r.effective, rng);
      res.rolls.push(again);
      r = betterRoll(r, again);
    }
  }
  return r;
}

/** 防ぎきれなかった物理攻撃を、自動で無効にする（絶対回避）。使ったら技能の名前を返す。 */
function autoEvade(rules, pc) {
  const ev = ownedEffect(rules, pc, 'evade').find((x) => usesLeft(pc, x.def.id, x.eff) > 0);
  if (!ev) return null;
  markUsed(pc, ev.def.id);
  return ev.def.name;
}

/** 配下にした魔物の手番。敵対する相手を1体ずつ攻撃する。 */
function allyTurns(rules, s, res, rng) {
  for (const { id, def, rt } of presentNpcs(s).filter((n) => n.rt.tamed)) {
    const atk = def.statblock?.attacks?.[0];
    const foe = presentNpcs(s).find((n) => n.rt.attitude === 'hostile' && !n.rt.tamed);
    if (!atk || !foe) continue;
    const a = roll(rules, `配下の${def.name}の${atk.name}`, atk.skill, rng);
    res.rolls.push(a);
    let hit = a.success;
    if (hit && a.critical !== 'success') {
      const d = roll(rules, `${foe.def.name}の回避`, npcValue(rules, s, foe.id, 'dodge'), rng);
      res.rolls.push(d);
      hit = !d.success;
    }
    const dmg = hit ? damageNpc(rules, s, foe.id, Math.max(1, rollDice(atk.damage, rng).total), 'torso', res) : 0;
    res.allyActions.push({ npc: id, attack: atk.name, target: foe.id, hit, damage: dmg });
    rt.attitude = 'friendly';
  }
}

/** 敵対的なNPCの手番。いま敵対していて攻撃手段を持つNPCが、PCを攻撃する。 */
function hostileTurns(rules, s, res, rng) {
  if (s.status !== 'active') return;
  for (const { id, def, rt } of presentNpcs(s)) {
    if (rt.attitude !== 'hostile' || rt.status !== 'active' || rt.tamed) continue;
    if (rt.stunned > 0) {
      rt.stunned -= 1;
      res.notes.push(`${def.name}は身動きがとれず、何もできなかった`);
      continue;
    }
    const atk = def.statblock?.attacks?.[0];
    if (!atk) continue;
    const a = roll(rules, `${def.name}の${atk.name}`, atk.skill, rng);
    res.rolls.push(a);
    const act = { npc: id, attack: atk.name, hit: false, damage: 0 };
    if (a.success) {
      let defended = false;
      if (a.critical !== 'success') {
        defended = pcDefend(rules, s, !!atk.ranged, res, rng).success;
      }
      if (!defended && (act.evaded = autoEvade(rules, s.pc))) defended = true;
      if (!defended) {
        const dmgRoll = rollDice(atk.damage, rng);
        const { dmg } = damagePc(rules, s, Math.max(1, dmgRoll.total), 'torso', res);
        act.hit = true;
        act.damage = dmg;
        act.damageRoll = dmgRoll.rolls;
        const max = derivedValues(rules, s.pc).hp;
        if (dmg > max * rules.core.combat.majorWoundRatio && s.pc.state.hp > 0) {
          const r = roll(rules, '重傷の朦朧判定（体力）', derivedValues(rules, s.pc).ht, rng);
          res.rolls.push(r);
          if (!r.success) act.stunned = true;
        }
        pcConsciousness(rules, s, res, rng);
      }
    }
    res.npcActions.push(act);
    if (s.status !== 'active') break;
  }
}

/**
 * 裁定済みの行動を解決し、状態 s を書き換える。結果を返す。
 * rng は差し替え可能（試験・共同乱数用）。
 * reroll は振り直しの情報 { ids, best, opposed, force }（rerollFrom が作る）。振り直すときは、行動の前の状態からもう一度解決する。
 */
export function resolveAction(rules, s, adj, rng = defaultRng, reroll = null) {
  const pc = s.pc;
  const res = { kind: adj.kind, rolls: [], hpChanges: [], mpChanges: [], defeated: [], npcActions: [], allyActions: [], revealed: [], moved: null,
    outcome: null, notes: [], urgeFailed: null, events: [], hazards: [], ending: null, pcDown: null,
    power: null, boost: null, mainRoll: null, opposedRoll: null, rewound: null, reroll };
  // 死に戻りを持つなら、行動の前の状態を控えておく
  const canRewind = ownedEffect(rules, pc, 'rewind').some((x) => usesLeft(pc, x.def.id, x.eff) > 0);
  Object.defineProperty(res, 'before', { value: canRewind ? structuredClone(s) : null, enumerable: true });
  s.round += 1;
  const marksBefore = [...(pc.state.marks ?? [])];
  const inFight = presentNpcs(s).some((n) => n.rt.attitude === 'hostile');

  // 欠点の衝動：失敗すると、その行動はとれない
  for (const id of reroll ? [] : adj.urges ?? []) {
    const u = urgeTraits(rules, pc).find((t) => t.id === id);
    const r = roll(rules, `${u.name}の衝動（${ATTR_NAME[u.check]}）`, baseValue(rules, pc, u.check) + u.modifier, rng);
    res.rolls.push(r);
    if (!r.success) { res.urgeFailed = id; res.outcome = 'urge'; break; }
  }

  // 自分の行動の判定。転生技能の後押しと反動を足し、振り直しならその結果と比べて良い方を採る
  const mainRoll = (label, effective) => {
    const eff = effective + rollMod(pc) + (res.boost?.eff.bonus ?? 0);
    let r;
    if (reroll?.force) r = { ...reroll.best, success: true, critical: null, margin: 0, forced: true };
    else {
      r = roll(rules, label, eff, rng);
      if (reroll) { const again = r; res.rolls.push(reroll.best); r = betterRoll(reroll.best, again); res.rolls.push({ ...again, label: `${label}（振り直し）` }); }
    }
    if (!reroll || reroll.force) res.rolls.push(r);
    res.mainRoll = r;
    return r;
  };
  // 相手の抵抗・対抗の判定。振り直しでは、相手の出目は前のものを使う
  const opposedRoll = (label, effective) => {
    const r = reroll?.opposed ?? roll(rules, label, effective, rng);
    res.rolls.push(r);
    res.opposedRoll = r;
    return r;
  };
  const ctx = { res, rng, mainRoll, opposedRoll };

  if (!res.urgeFailed) {
    for (const id of reroll?.ids ?? []) markUsed(pc, id);
    if (adj.power && adj.kind !== 'power') {
      const p = powersOf(rules, pc).find((x) => x.id === adj.power.id);
      pay(pc, p, res);
      res.boost = p;
      res.power = { id: p.id, name: p.name };
    }
    resolveKind(rules, s, adj, ctx);
    if (res.boost) applyBacklash(rules, s, res.boost, res.mainRoll?.success !== false, ctx);
    if (reroll?.force) {
      const f = ownedEffect(rules, pc, 'reroll').find((x) => x.def.id === reroll.ids.at(-1));
      if (f?.eff.backlash) addMark(pc, f.eff.backlash);
    }
  }

  // 敵の手番（移動で逃げた場合は、移動先にいる敵が対象）。時を止めた・分身が引き受けたなどの間は攻撃されない
  if (s.status === 'active') {
    allyTurns(rules, s, res, rng);
    if (res.boost?.eff.guard && !res.urgeFailed) {
      if (presentNpcs(s).some((n) => n.rt.attitude === 'hostile')) res.notes.push(`${res.boost.name}で、敵の攻撃を受けなかった`);
    } else hostileTurns(rules, s, res, rng);
  }

  const regen = ownedEffect(rules, pc, 'regen').reduce((n, x) => n + (x.eff.value ?? 0), 0);
  if (regen && inFight && s.status === 'active' && pc.state.hp > 0) {
    const g = Math.min(regen, derivedValues(rules, pc).hp - pc.state.hp);
    if (g > 0) { pc.state.hp += g; res.hpChanges.push({ who: 'pc', delta: g, why: '再生' }); }
  }
  tickMarks(pc, marksBefore);
  rewindIfDown(rules, s, res);
  return res;
}

/** 振り直すときに resolveAction へ渡す情報を作る。choice は rerollChoices の1つ。 */
export function rerollFrom(res, choice) {
  return { ids: [...(res.reroll?.ids ?? []), choice.id], names: [...(res.reroll?.names ?? []), choice.name], best: res.mainRoll, opposed: res.opposedRoll, force: choice.force };
}

/** 死に戻り：倒れたら、行動の前の状態に戻す。使った回数と、すり減った心だけが残る。 */
function rewindIfDown(rules, s, res) {
  if (s.status !== 'down' || !res.before || res.rewound) return;
  const rw = ownedEffect(rules, res.before.pc, 'rewind')[0];
  for (const k of Object.keys(s)) delete s[k];
  Object.assign(s, structuredClone(res.before));
  markUsed(s.pc, rw.def.id);
  addMark(s.pc, rw.eff.backlash);
  res.rewound = rw.def.name;
  Object.assign(res, { moved: null, defeated: [], revealed: [], ending: null });
}

/** 転生技能の反動。ok は行動の判定に成功したか。 */
function applyBacklash(rules, s, p, ok, { res, rng }) {
  const b = p.eff.backlash;
  if (!b || (b.onFail && ok)) return;
  if (b.check) {
    const r = roll(rules, `${p.name}の反動（${ATTR_NAME[b.check]}）`, baseValue(rules, s.pc, b.check), rng);
    res.rolls.push(r);
    if (r.success) return;
  }
  if (b.hp) {
    s.pc.state.hp -= b.hp;
    res.hpChanges.push({ who: 'pc', delta: -b.hp, why: `${p.name}の反動` });
    pcConsciousness(rules, s, res, rng);
  }
  if (b.name) { addMark(s.pc, b); res.notes.push(`${p.name}の反動：${b.name}`); }
}

/** 相手の抵抗。敏捷な回避は成功すれば防げ、意志や体力は成功度で上回れば防げる。 */
function resists(rules, s, npcId, what, r, { opposedRoll, res }) {
  if (what === 'none' || r?.forced || r?.critical === 'success' || res.boost?.eff.sure) return false;
  const d = opposedRoll(`${npcDef(s, npcId).name}の抵抗（${what === 'dodge' ? '回避' : ATTR_NAME[what]}）`, npcValue(rules, s, npcId, what));
  return what === 'dodge' ? d.success : d.success && (!r || d.margin >= r.margin);
}

function resolveKind(rules, s, adj, ctx) {
  const { res, rng, mainRoll, opposedRoll } = ctx;
  const pc = s.pc;
  const loc = currentLocation(s);
  if (adj.kind === 'no_roll') {
    res.outcome = 'success';
  } else if (adj.kind === 'check' || adj.kind === 'contest') {
    const c = adj.check;
    const r = mainRoll(`${ATTR_LABEL(rules, pc, c.skill)}判定`, baseValue(rules, pc, c.skill) + c.modifier + traitBonus(rules, pc, c.appliedTraits));
    if (adj.kind === 'contest' && !(r.success && (r.forced || res.boost?.eff.sure))) {
      const o = c.opponent;
      const r2 = opposedRoll(`${npcDef(s, o.npc).name}の${ATTR_LABEL(rules, pc, o.skill)}`, npcValue(rules, s, o.npc, o.skill));
      const win = r.success && (!r2.success || r.margin > r2.margin);
      res.outcome = win ? 'success' : 'failure';
    } else {
      res.outcome = r.success ? 'success' : 'failure';
    }
    if (res.outcome === 'success' && c.clue) {
      s.revealedClues.push(c.clue);
      res.revealed.push(c.clue);
      const clue = (loc.clues ?? []).find((x) => x.id === c.clue);
      if (clue?.setsFlag) s.flags[clue.setsFlag] = true;
    }
  } else if (adj.kind === 'attack') {
    const a = adj.attack;
    const prof = pcCombat(rules, pc);
    const w = rules.equipment.get(a.weapon);
    const hl = rules.core.combat.hitLocations.find((h) => h.id === a.location);
    const r = mainRoll(`${w.name}で攻撃（${hl.name}）`, skillValue(rules, pc, w.skill) + a.modifier + hl.modifier + (a.maneuver === 'all_out_hit' ? rules.core.combat.allOutAttackHit : 0));
    s.npcs[a.target].attitude = 'hostile';
    if (r.success) {
      let defended = false;
      if (r.critical !== 'success' && !r.forced && !res.boost?.eff.sure) {
        defended = opposedRoll(`${npcDef(s, a.target).name}の回避`, npcValue(rules, s, a.target, 'dodge')).success;
      }
      if (defended) res.outcome = 'defended';
      else {
        const dr = rollDice(w.damage, rng);
        const bonus = (w.ranged ? 0 : prof.derived.str_bonus) + (a.maneuver === 'all_out_damage' ? rules.core.combat.allOutAttackDamage : 0);
        const dmg = damageNpc(rules, s, a.target, Math.max(1, dr.total + bonus), a.location, res);
        res.outcome = 'hit';
        res.damageRoll = { rolls: dr.rolls, bonus: dr.mod + bonus, damage: dmg };
      }
    } else {
      res.outcome = r.critical === 'failure' ? 'fumble' : 'miss';
    }
  } else if (adj.kind === 'spell') {
    const sp = adj.spell;
    const sc = rules.core.magic.scales.find((x) => x.id === sp.scale);
    const r = mainRoll(`${skillDef(rules, pc, sp.school).name}（${sc.name}）`, skillValue(rules, pc, sp.school) + sc.modifier + (sp.area ? rules.core.magic.areaModifier : 0) + sp.modifier);
    const cost = r.success ? sc.mp : Math.ceil(sc.mp * rules.core.magic.failureMpRatio);
    pc.state.mp -= cost;
    res.mpChanges.push({ who: 'pc', delta: -cost });
    if (!r.success) {
      res.outcome = r.critical === 'failure' ? 'fumble' : 'failure';
      if (r.critical === 'failure') {
        const back = rollDice('1d6', rng);
        damagePc(rules, s, back.total, 'torso', res);
        res.notes.push('魔法が暴走して術者が傷ついた');
        pcConsciousness(rules, s, res, rng);
      }
    } else if (sp.form === 'heal') {
      healPc(rules, s, rollDice(sc.heal, rng).total, res);
      res.outcome = 'success';
    } else if (sp.form === 'attack') {
      s.npcs[sp.target].attitude = 'hostile';
      if (resists(rules, s, sp.target, sp.resist, r, ctx)) res.outcome = 'resisted';
      else {
        const dr = rollDice(sc.damage, rng);
        const dmg = damageNpc(rules, s, sp.target, dr.total, 'torso', res);
        res.outcome = 'hit';
        res.damageRoll = { rolls: dr.rolls, bonus: 0, damage: dmg };
      }
    } else {
      res.outcome = 'success';
    }
  } else if (adj.kind === 'move') {
    moveTo(s, adj.move.to);
    res.moved = adj.move.to;
    res.outcome = 'success';
    enterLocation(rules, s, res, rng);
  } else if (adj.kind === 'rest') {
    const hostile = presentNpcs(s).some((n) => n.rt.attitude === 'hostile');
    if (hostile) { res.outcome = 'failure'; res.notes.push('敵がいるので休めない'); }
    else { restPc(rules, s, adj.rest.kind === 'night', res); res.outcome = 'success'; }
  } else if (adj.kind === 'use_item') {
    const def = rules.equipment.get(adj.item.id);
    removeItem(pc, adj.item.id);
    if (def.effect?.heal) healPc(rules, s, rollDice(def.effect.heal, rng).total, res);
    if (def.effect?.mp) {
      const g = Math.min(rollDice(def.effect.mp, rng).total, derivedValues(rules, pc).mp - pc.state.mp);
      pc.state.mp += g;
      res.mpChanges.push({ who: 'pc', delta: g });
    }
    if (def.effect?.cure) pc.state.conditions = def.effect.cure === 'all' ? [] : pc.state.conditions.filter((c) => c !== def.effect.cure);
    res.outcome = 'success';
  } else if (adj.kind === 'power') {
    resolvePower(rules, s, adj.power, ctx);
  }
}

function healPc(rules, s, amount, res) {
  const g = Math.max(0, Math.min(amount, derivedValues(rules, s.pc).hp - s.pc.state.hp));
  s.pc.state.hp += g;
  res.hpChanges.push({ who: 'pc', delta: g });
}

/** 休む。一晩なら、一晩で消えるもの（反動・真似た技能・作った物）も片づける。 */
function restPc(rules, s, night, res) {
  const pc = s.pc;
  if (night) {
    const gone = passNight(rules, pc);
    if (gone.length) res.notes.push(`一晩たって消えたもの: ${gone.join('、')}`);
    for (const { eff, def } of ownedEffect(rules, pc, 'income')) {
      pc.money = (pc.money ?? 0) + (eff.night ?? 0);
      res.notes.push(`${def.name}で銀貨${eff.night}枚が増えた`);
    }
  }
  const d = derivedValues(rules, pc);
  const regen = ownedEffect(rules, pc, 'regen').map((x) => x.eff);
  const mult = Math.max(1, ...regen.map((e) => e.restMultiplier ?? 1));
  const hpWant = !night ? 0 : regen.some((e) => e.nightFull) ? d.hp : Math.floor(d.ht / 3) * mult;
  const hpGain = Math.max(0, Math.min(hpWant, d.hp - pc.state.hp));
  const mpGain = Math.max(0, night ? d.mp - pc.state.mp : Math.min(Math.floor(d.iq / 4), d.mp - pc.state.mp));
  pc.state.hp += hpGain;
  pc.state.mp += mpGain;
  if (hpGain) res.hpChanges.push({ who: 'pc', delta: hpGain });
  if (mpGain) res.mpChanges.push({ who: 'pc', delta: mpGain });
}

/** 場所を移る。配下にした魔物もついてくる。 */
function moveTo(s, id) {
  for (const { rt } of presentNpcs(s)) if (rt.tamed) rt.location = id;
  s.location = id;
}

// ---------- 転生技能そのものを使う行動 ----------

/** 相手を傷つける・縛る効果。使えば敵対される。 */
const HARMFUL = ['slay', 'cow', 'damage', 'stun'];

function resolvePower(rules, s, use, ctx) {
  const { res, mainRoll } = ctx;
  const pc = s.pc;
  const p = powersOf(rules, pc).find((x) => x.id === use.id);
  const { eff } = p;
  res.power = { id: p.id, name: p.name };
  pay(pc, p, res);

  // 相手に向けて使うときだけ、抵抗と効果が変わるもの（念動力・重力操作・糸操作）
  const vs = eff.versus && use.target ? eff.versus : eff;
  const targets = eff.area ? presentNpcs(s).filter((n) => ['hostile', 'unfriendly'].includes(n.rt.attitude)).map((n) => n.id) : use.target ? [use.target] : [];
  let r = null;
  if (eff.skill) {
    const d = derivedValues(rules, pc);
    // 習っていない技能なら「知力−2」で代える
    const base = ATTR_IDS.includes(eff.skill) ? d[eff.skill] : Math.max(skillValue(rules, pc, eff.skill) ?? -Infinity, d.iq - 2);
    const healthy = eff.healthyPenalty && use.target && s.npcs[use.target].hp * 2 > npcMaxHp(rules, npcDef(s, use.target)) ? eff.healthyPenalty : 0;
    r = mainRoll(`${p.name}（${ATTR_LABEL(rules, pc, eff.skill)}）`, base + (eff.modifier ?? 0) + healthy + use.modifier);
  }
  const harmful = vs.onSuccess.some((x) => HARMFUL.includes(x.kind));
  if (harmful) for (const id of targets) s.npcs[id].attitude = 'hostile';
  if (r && !r.success) {
    res.outcome = r.critical === 'failure' ? 'fumble' : 'failure';
  } else if (targets.length && vs.resist) {
    let any = false;
    for (const id of targets) {
      if (resists(rules, s, id, vs.resist, r, ctx)) continue;
      any = true;
      applyPower(rules, s, vs.onSuccess, id, use, p, ctx);
    }
    res.outcome = any ? 'success' : 'resisted';
  } else {
    applyPower(rules, s, vs.onSuccess, targets[0] ?? null, use, p, ctx);
    res.outcome = 'success';
  }
  applyBacklash(rules, s, p, res.outcome === 'success', ctx);
}

function applyPower(rules, s, effects, target, use, p, { res, rng }) {
  const pc = s.pc;
  const def = target ? npcDef(s, target) : null;
  const rt = target ? s.npcs[target] : null;
  for (const e of effects) {
    if (e.kind === 'slay') {
      if (npcMaxHp(rules, def) <= e.maxHp) { rt.hp = Math.min(rt.hp, 0); defeatNpc(s, target, res); res.notes.push(`${def.name}の命が尽きた`); }
      else damageNpc(rules, s, target, rollDice(e.dice, rng).total, 'torso', res, { ignoreDr: true });
    } else if (e.kind === 'cow') {
      if (npcMaxHp(rules, def) <= e.maxHp) { defeatNpc(s, target, res); res.notes.push(`${def.name}は気を失った`); }
      else { rt.stunned = (rt.stunned ?? 0) + e.rounds; res.notes.push(`${def.name}は気圧されて動けない`); }
    } else if (e.kind === 'damage') {
      damageNpc(rules, s, target, Math.max(1, rollDice(e.dice, rng).total), 'torso', res);
    } else if (e.kind === 'stun') {
      if (rt.status === 'active') { rt.stunned = (rt.stunned ?? 0) + e.rounds; res.notes.push(`${def.name}は動きを封じられた（${e.rounds}回分）`); }
    } else if (e.kind === 'create') {
      const item = use.item ? rules.equipment.get(use.item) : null;
      if (item) {
        pc.equipment.push({ id: item.id, qty: 1, temp: true, ...(['weapon', 'armor', 'shield'].includes(item.kind) ? { equipped: true } : {}) });
        res.notes.push(`${item.name}を作り出した（一晩で消える）`);
      } else res.notes.push('思い描いた物が形になった（一晩で消える）');
    } else if (e.kind === 'mark') {
      addMark(pc, e);
    } else if (e.kind === 'tame') {
      Object.assign(rt, { tamed: true, attitude: 'friendly', stunned: 0 });
      res.tamed = [...(res.tamed ?? []), target];
      res.notes.push(`${def.name}が配下になった`);
    } else if (e.kind === 'secret') {
      rt.secretKnown = true;
      res.notes.push(`${def.name}の心の中: ${def.secret ?? def.motivation ?? 'とくに隠し事はない'}`);
    } else if (e.kind === 'pact') {
      s.pacts = [...(s.pacts ?? []), { npc: target, text: use.summary ?? '' }];
      res.notes.push(`${def.name}との契約が結ばれた。どちらも背けない`);
    } else if (e.kind === 'scout') {
      s.scouted = [...new Set([...(s.scouted ?? []), use.to])];
      const l = s.scenario.locations.find((x) => x.id === use.to);
      const who = Object.entries(s.npcs).filter(([, n]) => n.location === use.to && n.status === 'active').map(([id]) => npcDef(s, id).name);
      res.notes.push(`「${l.name}」が見えた: ${l.public} そこにいるのは: ${who.join('、') || '誰もいない'}`);
    } else if (e.kind === 'borrow') {
      const value = borrowable(rules, def)[use.skill] + (e.penalty ?? 0);
      const name = skillDef(rules, pc, use.skill)?.name ?? use.skill;
      pc.state.borrowed = { skill: use.skill, name, value, until: e.until, from: def.name };
      res.notes.push(`${def.name}の「${name}」（技能値${value}）を${e.until === 'night' ? '一晩のあいだ使える' : 'この冒険のあいだ使える'}`);
    } else if (e.kind === 'money') {
      pc.money = (pc.money ?? 0) + e.value;
      res.notes.push(`銀貨${e.value}枚分の金を作り出した`);
    } else if (e.kind === 'gacha' || e.kind === 'give') {
      const id = e.items[Math.floor(rng() * e.items.length)];
      addItem(pc, id);
      res.notes.push(`${rules.equipment.get(id).name}を手に入れた`);
    } else if (e.kind === 'heal') {
      healPc(rules, s, rollDice(e.dice, rng).total, res);
    }
  }
}

/** 場所に入ったときの処理：危険の判定（1回だけ）。 */
function enterLocation(rules, s, res, rng) {
  const loc = currentLocation(s);
  for (const hz of loc.hazards ?? []) {
    if (s.triggeredHazards.includes(hz.id)) continue;
    s.triggeredHazards.push(hz.id);
    const id = hz.check?.skill ?? 'per';
    const v = (baseValue(rules, s.pc, id) ?? (derivedValues(rules, s.pc)[skillDef(rules, s.pc, id)?.attr] ?? 10) - 5) + (hz.check?.modifier ?? 0);
    const r = roll(rules, `${hz.text}（${ATTR_LABEL(rules, s.pc, id)}）`, v, rng);
    res.rolls.push(r);
    res.hazards.push({ id: hz.id, text: hz.text, success: r.success });
    if (!r.success) applyScenarioEffects(rules, s, hz.onFail ?? [], res, rng);
  }
}

/** シナリオに書かれた効果（出来事・危険）を適用する。AIの提案ではないので検証は最小限。 */
function applyScenarioEffects(rules, s, effects, res, rng) {
  for (const e of effects) {
    if ('setFlag' in e) s.flags[e.setFlag] = e.value ?? true;
    if ('moveParty' in e) { moveTo(s, e.moveParty); res.moved = e.moveParty; }
    if ('giveItem' in e) addItem(s.pc, e.giveItem);
    if ('takeItem' in e) removeItem(s.pc, e.takeItem);
    if ('spawnNpc' in e) {
      const def = npcDef(s, e.spawnNpc);
      s.npcs[e.spawnNpc] = { hp: npcMaxHp(rules, def), attitude: def.attitude ?? 'neutral', location: e.at ?? s.location, status: 'active' };
    }
    if ('npcAttitude' in e && s.npcs[e.npcAttitude]) s.npcs[e.npcAttitude].attitude = e.value;
    if ('damage' in e) {
      const d = rollDice(e.damage, rng);
      const prof = pcCombat(rules, s.pc);
      const dmg = Math.max(0, d.total - (e.armor ? prof.dr : 0));
      s.pc.state.hp -= dmg;
      res.hpChanges.push({ who: 'pc', delta: -dmg });
      pcConsciousness(rules, s, res, rng);
    }
    if ('money' in e) s.pc.money = (s.pc.money ?? 0) + e.money;
  }
}

function addItem(pc, id, qty = 1) {
  const e = pc.equipment.find((x) => x.id === id);
  if (e) e.qty = (e.qty ?? 1) + qty; else pc.equipment.push({ id, qty });
}
function removeItem(pc, id) {
  const e = pc.equipment.find((x) => x.id === id);
  if (!e) return false;
  e.qty = (e.qty ?? 1) - 1;
  if (e.qty <= 0) pc.equipment = pc.equipment.filter((x) => x !== e);
  return true;
}

/**
 * 出来事と結末を処理する。行動の解決と、AIの描写の効果の適用の両方の後に呼ぶ。
 * 発火した出来事の gmText を返す（AIに描写させる）。
 */
export function runEvents(rules, s, res, rng = defaultRng) {
  const texts = [];
  let guard = 0;
  let fired = true;
  while (fired && guard++ < 10) {
    fired = false;
    for (const ev of s.scenario.events ?? []) {
      if (ev.once !== false && s.firedEvents.includes(ev.id)) continue;
      const t = ev.trigger ?? {};
      let hit = false;
      if (t.type === 'enterLocation') hit = res.moved === t.location;
      else if (t.type === 'npcDefeated') hit = res.defeated.includes(t.npc) || !!res.tamed?.includes(t.npc);
      else if (t.type === 'flag') hit = evalCond(t.condition, s.flags);
      else if (t.type === 'round') hit = s.round >= (t.round ?? Infinity);
      if (!hit) continue;
      s.firedEvents.push(ev.id);
      applyScenarioEffects(rules, s, ev.effects ?? [], res, rng);
      if (ev.gmText) texts.push(ev.gmText);
      res.events.push(ev.id);
      fired = true;
    }
  }
  rewindIfDown(rules, s, res);
  if (!s.ending && !res.rewound) {
    const en = (s.scenario.endings ?? []).find((e) => e.condition && evalCond(e.condition, s.flags));
    if (en) {
      s.ending = { id: en.id, title: en.title, text: en.text, rewards: en.rewards ?? {} };
      s.status = 'ended';
      if (en.rewards?.money) s.pc.money = (s.pc.money ?? 0) + en.rewards.money;
      res.ending = s.ending;
    }
  }
  return texts;
}

// ---------- AIの描写が提案する効果 ----------

/** ai-gm.md 5章の表に従って、AIの提案した効果を検証して適用する。 */
export function applyNarrationEffects(rules, s, effects) {
  const applied = [];
  const dropped = [];
  const loc = currentLocation(s);
  const flagDefs = new Map((s.scenario.flags ?? []).map((f) => [f.id, f]));
  const present = new Map(presentNpcs(s).map((n) => [n.id, n]));
  let moneyLeft = 20;
  for (const e of Array.isArray(effects) ? effects : []) {
    const drop = (why) => dropped.push({ effect: e, why });
    if (e == null || typeof e !== 'object') { drop('形式が不正'); continue; }
    if ('setFlag' in e) {
      const f = flagDefs.get(e.setFlag);
      if (!f) { drop('未定義のフラグ'); continue; }
      if (f.eventOnly) { drop('出来事でしか変わらないフラグ'); continue; }
      s.flags[e.setFlag] = e.value ?? true;
      applied.push(e);
    } else if ('revealClue' in e) {
      if (!(loc.clues ?? []).some((c) => c.id === e.revealClue)) { drop('この場所の手がかりではない'); continue; }
      if (!s.revealedClues.includes(e.revealClue)) {
        s.revealedClues.push(e.revealClue);
        const clue = loc.clues.find((c) => c.id === e.revealClue);
        if (clue.setsFlag) s.flags[clue.setsFlag] = true;
      }
      applied.push(e);
    } else if ('moveParty' in e) {
      drop('移動は描写ではなく行動として解決する');
    } else if ('giveItem' in e) {
      const id = e.giveItem;
      const inNpc = [...present.values()].find((n) => (n.def.inventory ?? []).includes(id));
      const def = rules.equipment.get(id);
      const cheap = def?.price <= 20 && !def.summonOnly;
      const scenarioItem = (s.scenario.items ?? []).some((i) => i.id === id) || (s.scenario.ruleExtensions?.equipment ?? []).some((i) => i.id === id);
      if (!rules.equipment.has(id) && !scenarioItem) { drop('未定義のアイテム'); continue; }
      if (!inNpc && !cheap && !scenarioItem) { drop('その場にない高価なアイテム'); continue; }
      if (inNpc) inNpc.def.inventory = inNpc.def.inventory.filter((x) => x !== id);
      addItem(s.pc, id);
      applied.push(e);
    } else if ('takeItem' in e) {
      if (!removeItem(s.pc, e.takeItem)) { drop('持っていない'); continue; }
      applied.push(e);
    } else if ('npcAttitude' in e) {
      if (!present.has(e.npcAttitude)) { drop('この場にいないNPC'); continue; }
      if (!ATTITUDES.includes(e.value)) { drop('態度の値が不正'); continue; }
      s.npcs[e.npcAttitude].attitude = e.value;
      applied.push(e);
    } else if ('npcLeaves' in e) {
      if (!present.has(e.npcLeaves)) { drop('この場にいないNPC'); continue; }
      s.npcs[e.npcLeaves].status = 'gone';
      applied.push(e);
    } else if ('money' in e) {
      const v = Math.max(-moneyLeft, Math.min(moneyLeft, Math.round(Number(e.money) || 0)));
      if (!v) { drop('金額が0か範囲外'); continue; }
      moneyLeft -= Math.abs(v);
      s.pc.money = Math.max(0, (s.pc.money ?? 0) + v);
      applied.push({ money: v });
    } else {
      drop('使えない効果');
    }
  }
  return { applied, dropped };
}
