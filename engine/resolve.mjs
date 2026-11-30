// セッションの解決エンジン。AIの裁定（ai-gm.md の形式）を受け取り、ダイス・ダメージ・移動・出来事・結末を確定させる。
// AIは数値を決めない。ここで決まった結果だけが状態を変える。ブラウザ・Node 両対応の純粋なES module。
import { check, rollDice, defaultRng } from './dice.mjs';
import { buildRules, derivedValues, skillValue, skillDef } from './points.mjs';
import { worldExtension } from './validate.mjs';

export const ATTR_IDS = ['st', 'dx', 'iq', 'ht', 'will', 'per'];
const ATTR_NAME = { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' };
const ATTITUDES = ['hostile', 'unfriendly', 'neutral', 'favorable', 'friendly'];
const KINDS = ['no_roll', 'check', 'contest', 'attack', 'spell', 'move', 'rest', 'use_item', 'ooc', 'refuse'];

// ---------- 準備 ----------

/** 本体 → ワールド → シナリオの順に拡張を重ねたルール索引。 */
export function rulesFor(data, world, scenario) {
  return buildRules(data, worldExtension(world), scenario?.ruleExtensions ?? null);
}

/** 新しい1人用セッションの状態を作る。world と scenario は丸ごと写して版を固定する。 */
export function initSession(rules, world, scenario, character) {
  const pc = structuredClone(character);
  const d = derivedValues(rules, pc);
  pc.state = { hp: d.hp, mp: d.mp, conditions: [] };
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

/** 持っている特徴のうち、指定の種類の効果を持つもの。 */
function ownedWithEffect(rules, pc, type) {
  const out = [];
  for (const e of [...(pc.traits ?? []), ...(pc.reincarnation ?? [])]) {
    const def = rules.traits.get(e.id) ?? rules.reincarnation.get(e.id);
    const eff = def?.effects?.find((x) => x.type === type);
    if (eff) out.push({ def, entry: e, eff });
  }
  return out;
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
  return ownedWithEffect(rules, pc, 'situational').map(({ def, entry, eff }) => ({ id: def.id, name: def.name, value: effectAmount(eff, entry, def), applies: eff.applies }));
}
export function urgeTraits(rules, pc) {
  return ownedWithEffect(rules, pc, 'urge').map(({ def, entry, eff }) => ({ id: def.id, name: def.name, check: eff.check, modifier: effectAmount(eff, entry, def), when: eff.when }));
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
  } else if (kind === 'ooc') {
    adj.question = String(raw.question ?? '').slice(0, 300);
  } else if (kind === 'refuse') {
    adj.reason = String(raw.reason ?? '').slice(0, 300);
  }
  return { adj, problems };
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

function damageNpc(rules, s, npcId, raw, location, res) {
  const def = npcDef(s, npcId);
  const rt = s.npcs[npcId];
  const dr = def.statblock?.dr ?? 0;
  const mult = rules.core.combat.hitLocations.find((h) => h.id === location)?.damageMultiplier ?? 1;
  const dmg = Math.max(0, Math.floor(Math.max(0, raw - dr) * mult));
  rt.hp -= dmg;
  res.hpChanges.push({ who: npcId, delta: -dmg, raw, dr });
  if (rt.hp <= 0 && rt.status === 'active') {
    rt.status = 'defeated';
    res.defeated.push(npcId);
  }
  return dmg;
}

/** PCがNPCの攻撃を防御する（最も高い防御を自動で選ぶ）。 */
function pcDefend(rules, s, ranged, rng) {
  const prof = pcCombat(rules, s.pc);
  const options = [['回避', prof.dodge]];
  if (!ranged && prof.parry !== null) options.push(['受け', prof.parry]);
  if (prof.block !== null) options.push(['盾防御', prof.block]);
  const [label, value] = options.sort((a, b) => b[1] - a[1])[0];
  return roll(rules, `防御（${label}）`, value, rng);
}

/** 敵対的なNPCの手番。いま敵対していて攻撃手段を持つNPCが、PCを攻撃する。 */
function hostileTurns(rules, s, res, rng) {
  if (s.status !== 'active') return;
  for (const { id, def, rt } of presentNpcs(s)) {
    if (rt.attitude !== 'hostile' || rt.status !== 'active') continue;
    const atk = def.statblock?.attacks?.[0];
    if (!atk) continue;
    const a = roll(rules, `${def.name}の${atk.name}`, atk.skill, rng);
    res.rolls.push(a);
    const act = { npc: id, attack: atk.name, hit: false, damage: 0 };
    if (a.success) {
      let defended = false;
      if (a.critical !== 'success') {
        const d = pcDefend(rules, s, !!atk.ranged, rng);
        res.rolls.push(d);
        defended = d.success;
      }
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
 */
export function resolveAction(rules, s, adj, rng = defaultRng) {
  const pc = s.pc;
  const res = { kind: adj.kind, rolls: [], hpChanges: [], mpChanges: [], defeated: [], npcActions: [], revealed: [], moved: null,
    outcome: null, notes: [], urgeFailed: null, events: [], hazards: [], ending: null, pcDown: null };
  s.round += 1;

  // 欠点の衝動：失敗すると、その行動はとれない
  for (const id of adj.urges ?? []) {
    const u = urgeTraits(rules, pc).find((t) => t.id === id);
    const r = roll(rules, `${u.name}の衝動（${ATTR_NAME[u.check]}）`, baseValue(rules, pc, u.check) + u.modifier, rng);
    res.rolls.push(r);
    if (!r.success) { res.urgeFailed = id; res.outcome = 'urge'; break; }
  }

  if (!res.urgeFailed) {
    const loc = currentLocation(s);
    if (adj.kind === 'no_roll') {
      res.outcome = 'success';
    } else if (adj.kind === 'check' || adj.kind === 'contest') {
      const c = adj.check;
      const eff = baseValue(rules, pc, c.skill) + c.modifier + traitBonus(rules, pc, c.appliedTraits);
      const r = roll(rules, `${ATTR_LABEL(rules, pc, c.skill)}判定`, eff, rng);
      res.rolls.push(r);
      if (adj.kind === 'contest') {
        const o = c.opponent;
        const od = npcDef(s, o.npc);
        const r2 = roll(rules, `${od.name}の${ATTR_LABEL(rules, pc, o.skill)}`, npcValue(rules, s, o.npc, o.skill), rng);
        res.rolls.push(r2);
        let win;
        if (r.success && !r2.success) win = true;
        else if (!r.success) win = false;
        else win = r.margin > r2.margin;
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
      const eff = skillValue(rules, pc, w.skill) + a.modifier + hl.modifier + (a.maneuver === 'all_out_hit' ? rules.core.combat.allOutAttackHit : 0);
      const r = roll(rules, `${w.name}で攻撃（${hl.name}）`, eff, rng);
      res.rolls.push(r);
      const target = npcDef(s, a.target);
      s.npcs[a.target].attitude = 'hostile';
      if (r.success) {
        let defended = false;
        if (r.critical !== 'success') {
          const d = roll(rules, `${target.name}の回避`, npcValue(rules, s, a.target, 'dodge'), rng);
          res.rolls.push(d);
          defended = d.success;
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
      const eff = skillValue(rules, pc, sp.school) + sc.modifier + (sp.area ? rules.core.magic.areaModifier : 0) + sp.modifier;
      const r = roll(rules, `${skillDef(rules, pc, sp.school).name}（${sc.name}）`, eff, rng);
      res.rolls.push(r);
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
        const h = rollDice(sc.heal, rng);
        const max = derivedValues(rules, pc).hp;
        const gain = Math.min(h.total, max - pc.state.hp);
        pc.state.hp += gain;
        res.hpChanges.push({ who: 'pc', delta: gain });
        res.outcome = 'success';
      } else if (sp.form === 'attack') {
        const target = npcDef(s, sp.target);
        s.npcs[sp.target].attitude = 'hostile';
        let resisted = false;
        if (sp.resist !== 'none' && r.critical !== 'success') {
          const what = sp.resist === 'dodge' ? 'dodge' : sp.resist;
          const d = roll(rules, `${target.name}の抵抗（${sp.resist === 'dodge' ? '回避' : ATTR_NAME[sp.resist]}）`, npcValue(rules, s, sp.target, what), rng);
          res.rolls.push(d);
          resisted = sp.resist === 'dodge' ? d.success : d.success && d.margin >= r.margin;
        }
        if (resisted) res.outcome = 'resisted';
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
      s.location = adj.move.to;
      res.moved = adj.move.to;
      res.outcome = 'success';
      enterLocation(rules, s, res, rng);
    } else if (adj.kind === 'rest') {
      const hostile = presentNpcs(s).some((n) => n.rt.attitude === 'hostile');
      if (hostile) { res.outcome = 'failure'; res.notes.push('敵がいるので休めない'); }
      else {
        const d = derivedValues(rules, pc);
        const hpGain = adj.rest.kind === 'night' ? Math.min(Math.floor(d.ht / 3), d.hp - pc.state.hp) : 0;
        const mpGain = adj.rest.kind === 'night' ? d.mp - pc.state.mp : Math.min(Math.floor(d.iq / 4), d.mp - pc.state.mp);
        pc.state.hp += hpGain;
        pc.state.mp += mpGain;
        if (hpGain) res.hpChanges.push({ who: 'pc', delta: hpGain });
        if (mpGain) res.mpChanges.push({ who: 'pc', delta: mpGain });
        res.outcome = 'success';
      }
    } else if (adj.kind === 'use_item') {
      const entry = pc.equipment.find((e) => e.id === adj.item.id);
      const def = rules.equipment.get(adj.item.id);
      entry.qty = (entry.qty ?? 1) - 1;
      if (entry.qty <= 0) pc.equipment = pc.equipment.filter((e) => e !== entry);
      const d = derivedValues(rules, pc);
      if (def.effect?.heal) {
        const g = Math.min(rollDice(def.effect.heal, rng).total, d.hp - pc.state.hp);
        pc.state.hp += g;
        res.hpChanges.push({ who: 'pc', delta: g });
      }
      if (def.effect?.mp) {
        const g = Math.min(rollDice(def.effect.mp, rng).total, d.mp - pc.state.mp);
        pc.state.mp += g;
        res.mpChanges.push({ who: 'pc', delta: g });
      }
      if (def.effect?.cure) pc.state.conditions = pc.state.conditions.filter((c) => c !== def.effect.cure);
      res.outcome = 'success';
    }
  }

  // 敵の手番（移動で逃げた場合は、移動先にいる敵が対象）
  if (!['ooc', 'refuse'].includes(adj.kind)) hostileTurns(rules, s, res, rng);
  return res;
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
    if ('moveParty' in e) { s.location = e.moveParty; res.moved = e.moveParty; }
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
      else if (t.type === 'npcDefeated') hit = res.defeated.includes(t.npc);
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
  if (!s.ending) {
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
      const cheap = rules.equipment.get(id)?.price <= 20;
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
