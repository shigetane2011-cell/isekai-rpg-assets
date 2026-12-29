// セッションの解決エンジン。AIの裁定（ai-gm.md の形式）を受け取り、ダイス・ダメージ・移動・出来事・結末を確定させる。
// AIは数値を決めない。ここで決まった結果だけが状態を変える。ブラウザ・Node 両対応の純粋なES module。
import { check, rollDice, defaultRng } from './dice.mjs';
import { buildRules, derivedValues, skillValue, skillDef, grantedTraits, chosenParry } from './points.mjs';
import { worldExtension } from './validate.mjs';
import { ownedEffect, checkBonus, usesLeft, markUsed, powersOf, whyNot, pay, addMark, rollMod, tickMarks, passNight, betterRoll } from './powers.mjs';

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

/** 登録票のキャラクターを写し、冒険の間の状態（HP・MP・使った回数など）を付ける。 */
function preparePc(rules, character) {
  const pc = structuredClone(character);
  const d = derivedValues(rules, pc);
  pc.state = { hp: d.hp, mp: d.mp, conditions: [], used: {}, marks: [], borrowed: null };
  for (const { eff } of ownedEffect(rules, pc, 'income')) pc.money = (pc.money ?? 0) + (eff.start ?? 0);
  return pc;
}

/** 新しい1人用セッションの状態を作る。world と scenario は丸ごと写して版を固定する。 */
export function initSession(rules, world, scenario, character) {
  const pc = preparePc(rules, character);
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

// ---------- 一行（複数人の卓） ----------
// 複数人の卓では、PCを s.pcs（{ pc1: …, pc2: … }）に置き、s.pc は「いま行動しているPC」を指す同じものへの参照にする。
// 保存するときは s.pc を外し（packParty）、読んだら setActor で付け直す。1人用では s.pc だけを使う。

/** 複数人の卓の状態を作る。members は [{ seat, character }]（seat は席のid）。pvp は卓で決めた設定（省けばシナリオの指定）。 */
export function initParty(rules, world, scenario, members, { pvp = null } = {}) {
  const { pc: _pc, ...s } = initSession(rules, world, scenario, members[0].character);
  Object.assign(s, { kind: 'party', members: [], pcs: {}, seatOf: {}, acted: [], done: {}, rev: 0, secretNotes: [], clueOwner: {}, pvp: pvpOf({ pvp, scenario }) });
  for (const m of members) joinParty(rules, s, m.character, m.seat);
  setActor(s, s.members[0]);
  return s;
}

export const isParty = (s) => Array.isArray(s.members);

/** 一行の全員 [{ id, pc }]（離れた人は除く）。1人用では id は 'pc'。 */
export function partyOf(s) {
  if (!isParty(s)) return [{ id: 'pc', pc: s.pc }];
  return s.members.map((id) => ({ id, pc: s.pcs[id] })).filter((x) => !x.pc.away);
}

export function joinParty(rules, s, character, seat) {
  const id = `pc${s.members.length + 1}`;
  s.members.push(id);
  s.pcs[id] = preparePc(rules, character);
  s.seatOf[id] = seat;
  return id;
}

export function setActor(s, id) {
  if (!s.pcs[id]) throw new Error(`一行に ${id} はいない`);
  s.actor = id;
  s.pc = s.pcs[id];
  return s;
}

/** 保存用の形。s.pc は s.pcs の中身と同じなので外す。 */
export function packParty(s) {
  const { pc: _pc, ...rest } = s;
  return rest;
}

/** 行動できる状態か（気絶も死亡もしていない）。 */
export const standing = (pc) => !(pc.state.conditions ?? []).some((c) => c === 'dead' || c === 'unconscious');
export const hasHostile = (s) => presentNpcs(s).some((n) => n.rt.attitude === 'hostile');

/** この巡でまだ行動していないPCのid。速度の高い順（同じなら敏捷、それも同じなら加わった順）。 */
export function waitingFor(rules, s) {
  const v = new Map(partyOf(s).map((x) => [x.id, derivedValues(rules, x.pc)]));
  return partyOf(s).filter((x) => standing(x.pc) && !s.acted.includes(x.id)).map((x) => x.id)
    .sort((a, b) => v.get(b).speed - v.get(a).speed || v.get(b).dx - v.get(a).dx);
}

/** いま行動できるか。敵がいる間は速度の順、いなければ、この巡でまだの人なら誰からでもよい。対決の間は、全員が封をして同時に出す（engine/pvp.mjs）。 */
export function canAct(rules, s, id) {
  if (s.status !== 'active' || s.clash) return false;
  const left = waitingFor(rules, s);
  return hasHostile(s) ? left[0] === id : left.includes(id);
}

// ---------- PC同士の対決 ----------
// 対決の間だけ、s.clash がある。進め方（封印・開封・裁定・異議・乱数の種）は engine/pvp.mjs、ここには「誰に手を出せるか」と解決だけを置く。

/** この卓のPVPの設定 { mode, zones, nonLethal }。「殺さない」は、指定がなければ有効にする。 */
export function pvpOf(s) {
  const p = s.pvp ?? s.scenario?.pvp ?? {};
  return { mode: p.mode ?? 'off', zones: p.zones ?? s.scenario?.pvp?.zones ?? [], nonLethal: p.nonLethal ?? true };
}

/** 今いる場所で、PC同士が争ってよいか。 */
export function pvpHere(s) {
  if (!isParty(s)) return false;
  const p = pvpOf(s);
  return p.mode === 'always' || (p.mode === 'zones' && p.zones.includes(s.location));
}

/** 対決に加わっている（立っていて、身を引いていない）PC。 */
export const clashIn = (s) => partyOf(s).filter((x) => standing(x.pc) && !s.clash?.out.includes(x.id));
export const isPc = (s, id) => isParty(s) && !!s.pcs[id];

/** 行動しているPCが、いま手を出せる相手のPC。 */
function clashFoes(s) {
  if (!s.clash || s.fled?.[s.actor] === s.location) return new Map();
  return new Map(clashIn(s).filter((x) => x.id !== s.actor).map((x) => [x.id, x.pc]));
}

/** その裁定が手を出している相手のPC。 */
export function pcTargets(s, adj) {
  const ids = [adj?.attack?.target, adj?.check?.opponent?.npc, adj?.spell?.form === 'attack' ? adj.spell.target : null, adj?.power?.target, ...(adj?.power?.targets ?? [])];
  return [...new Set(ids.filter((id) => id && isPc(s, id)))];
}

const blankResult = (kind) => ({ kind, rolls: [], hpChanges: [], mpChanges: [], defeated: [], npcActions: [], allyActions: [], revealed: [], moved: null,
  outcome: null, notes: [], urgeFailed: null, events: [], hazards: [], ending: null, pcDown: null, downs: [],
  power: null, boost: null, mainRoll: null, opposedRoll: null, rewound: null, reroll: null, before: null });

/** 行動せずに手番を終える（様子を見る・飛ばす）。巡の最後の人なら敵の手番まで進める。 */
export function passTurn(rules, s, id, rng = defaultRng) {
  const res = blankResult('pass');
  setActor(s, id);
  Object.assign(res, { before: snapshotForRewind(rules, s) });
  if (!s.acted.includes(id)) s.acted.push(id);
  if (!waitingFor(rules, s).length) endRound(rules, s, res, rng, hasHostile(s));
  rewindIfDown(rules, s, res);
  return res;
}

/** 一行から離れる。残りの全員が行動済みなら、その巡を終える。 */
export function leaveParty(rules, s, id, rng = defaultRng) {
  const res = blankResult('leave');
  s.pcs[id].away = true;
  const left = partyOf(s);
  if (!left.length) return res;
  setActor(s, left[0].id);
  if (s.clash && clashIn(s).length < 2) delete s.clash;
  if (!left.some((x) => standing(x.pc))) s.status = 'down';
  else if (s.status === 'active' && !waitingFor(rules, s).length) endRound(rules, s, res, rng, hasHostile(s));
  return res;
}

/** 倒れたPCを起こす。敵は去る。ids を省くと倒れている全員。 */
export function wakeParty(s, ids = null) {
  for (const { id, pc } of partyOf(s)) {
    if (standing(pc) || (ids && !ids.includes(id))) continue;
    pc.state.hp = Math.max(1, pc.state.hp);
    pc.state.conditions = [];
    delete pc.state.felledBy;
  }
  if (s.status !== 'down') return;
  s.status = 'active';
  if (isParty(s)) s.acted = [];
  for (const n of presentNpcs(s)) if (n.rt.attitude === 'hostile') n.rt.status = 'gone';
}

const pcId = (s, pc) => (isParty(s) ? s.members.find((id) => s.pcs[id] === pc) : undefined);
/** 判定や記録に付ける名前。1人用では付けない。 */
const whose = (s, pc) => (isParty(s) ? `${pc.name || '名前なし'}の` : '');
const subject = (s, pc) => (isParty(s) ? `${pc.name || '名前なし'}は` : '');
const hpOf = (s, pc) => (isParty(s) ? { who: 'pc', pid: pcId(s, pc) } : { who: 'pc' });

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

/** 助けた子どもや道案内のように、いま一行について歩いているNPCか。シナリオの follow（条件）が満たされている間だけついてくる。 */
export const follows = (s, def) => !!def.follow && evalCond(def.follow, s.flags);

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
  const dr = armor.filter((a) => a.location !== 'head').reduce((m, a) => Math.max(m, a.dr), 0) + d.dr;
  const drHead = armor.filter((a) => a.location === 'head').reduce((m, a) => Math.max(m, a.dr), 0) + d.dr;
  const dodgePenalty = armor.reduce((s2, a) => s2 + (a.dodgePenalty ?? 0), 0);
  const dodge = d.dodge + dodgePenalty + (shield?.dodgeBonus ?? 0);
  const weaponSkill = skillValue(rules, pc, weapon.skill, d);
  const parry = weapon.ranged || weaponSkill === null ? null
    : Math.floor(weaponSkill / 2) + 3 + d.parry + chosenParry(rules, pc, weapon.skill) + (weapon.id === 'quarterstaff' ? 1 : 0) + (weapon.skill === 'dagger' ? -1 : 0);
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
  return ownedWithEffect(rules, pc, 'situational').map(({ key, def, entry, eff }) => ({ id: key, name: def.name, value: effectAmount(eff, entry, def), applies: eff.applies, ...(eff.pc ? { versusPc: eff.pc.value } : {}) }));
}
export function urgeTraits(rules, pc) {
  return ownedWithEffect(rules, pc, 'urge').map(({ key, def, entry, eff }) => ({ id: key, name: def.name, check: eff.check, modifier: effectAmount(eff, entry, def), when: eff.when }));
}

/** 判定に使える技能か能力値か。使えなければ理由を返す。 */
function usableSkill(rules, pc, id) {
  if (ATTR_IDS.includes(id)) return { ok: true };
  const def = skillDef(rules, pc, id);
  if (!def) return { ok: false, why: `技能 "${id}" は存在しない` };
  if (skillValue(rules, pc, id) === null) return { ok: false, why: `${def.name}は習得していないので使えない` };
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
  const mates = isParty(s) ? new Map(partyOf(s).map((x) => [x.id, x.pc])) : new Map();
  const foes = clashFoes(s);
  const here = (id) => present.has(id) || foes.has(id);
  const notHere = (id) => (!mates.has(id) ? 'はこの場にいない'
    : s.clash ? 'には、いま手を出せない（自分自身か、倒れているか、身を引いている）'
      : pvpHere(s) ? 'は倒れているので、手を出せない' : 'はPCなので選べない。この場所では、PC同士で争えない');
  // 争ってよい場所で相手のPCに手を出そうとした：対決を始めてから、封をして出してもらう
  if (!s.clash && pvpHere(s)) {
    const aim = { attack: raw.attack?.target, contest: raw.check?.opponent?.npc, spell: raw.spell?.form === 'attack' ? raw.spell?.target : null, power: raw.power?.target }[kind];
    if (mates.has(aim) && aim !== s.actor && standing(mates.get(aim)) && !(kind === 'power' && offersPact(rules, pc, raw.power?.id))) return { adj: { ...adj, kind: 'clash', target: aim }, problems: [] };
  }
  if (s.clash) adj.visibility = 'all';
  if (raw.breaksPact && pcPacts(s).length) adj.breaksPact = true;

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
      if (!here(opp.npc)) problems.push(`対抗する相手 "${opp.npc}" ${notHere(opp.npc)}`);
      adj.check.opponent = { npc: String(opp.npc), skill: String(opp.skill ?? 'will') };
      if (foes.has(opp.npc)) {
        sanitizeAim(c, foes.get(opp.npc), adj.check);
        if (c.appraise && ownedEffect(rules, pc, 'appraise').length) adj.check.appraise = true;
      }
    }
  } else if (kind === 'attack') {
    const a = raw.attack ?? {};
    if (!here(a.target)) problems.push(`攻撃対象 "${a.target}" ${notHere(a.target)}`);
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
    if (!sd || !(sd.tags ?? []).includes('magic') || sd.cast === false || skillValue(rules, pc, school) === null) problems.push(`魔法 "${school}" は使えない（未習得か魔法適性がない）`);
    const scale = scales.includes(sp.scale) ? sp.scale : 'minor';
    const sc = rules.core.magic.scales.find((x) => x.id === scale);
    if (pc.state.mp < sc.mp) problems.push(`MPが足りない（必要 ${sc.mp}、残り ${pc.state.mp}）`);
    const form = ['attack', 'heal', 'other'].includes(sp.form) ? sp.form : 'other';
    if (form === 'attack' && !here(sp.target)) problems.push(`魔法の対象 "${sp.target}" ${notHere(sp.target)}`);
    adj.spell = {
      school, scale, form, area: !!sp.area,
      target: form === 'heal' ? (mates.has(sp.target) ? sp.target : 'self') : String(sp.target ?? ''),
      resist: ['dodge', 'will', 'ht', 'none'].includes(sp.resist) ? sp.resist : 'dodge',
      modifier: clampMod(sp.modifier),
      modifierReason: String(sp.modifierReason ?? '').slice(0, 120),
    };
    if (foes.has(adj.spell.target) && adj.spell.resist === 'none') adj.spell.resist = 'dodge'; // 相手がPCなら、必ず抵抗できる
  } else if (kind === 'move') {
    if (s.clash) problems.push('対決の最中は、一行で場所を移れない。この争いから離れるなら、contest に "aim":"escape" を付ける');
    const ex = exitsOf(s).find((x) => x.to === raw.move?.to);
    if (!ex) problems.push(`出口 "${raw.move?.to}" はここにない`);
    else if (!ex.open) problems.push(`出口「${ex.label}」はまだ通れない`);
    adj.move = { to: String(raw.move?.to) };
  } else if (kind === 'rest') {
    adj.rest = { kind: raw.rest?.kind === 'night' ? 'night' : 'short' };
    if (s.clash) problems.push('対決の最中は休めない');
  } else if (kind === 'use_item') {
    const id = String(raw.item?.id);
    const has = (pc.equipment ?? []).find((e) => e.id === id && (e.qty ?? 1) > 0);
    const def = rules.equipment.get(id);
    if (!has || def?.kind !== 'consumable') problems.push(`使える消耗品 "${id}" を持っていない`);
    adj.item = { id, ...(mates.has(raw.item?.target) ? { target: raw.item.target } : {}) };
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
    else if (s.clash && !pcUsesLeft(pc, p.id, p.eff)) problems.push(`「${p.name}」は、PC同士の戦いではもう使えない`);
    else {
      const extra = adj.spell ? rules.core.magic.scales.find((x) => x.id === adj.spell.scale).mp : 0;
      const why = whyNot(pc, p, extra);
      if (why) problems.push(why); else adj.power = { id: p.id };
    }
  }
  return { adj, problems };
}

const AIMS = ['none', 'hinder', 'stop', 'take', 'escape'];
/** PCとの対抗判定で、勝ったら何が起きるか。奪えるのは、相手が持っていて、身に着けていない物かお金だけ。 */
function sanitizeAim(raw, foe, out) {
  out.aim = AIMS.includes(raw.aim) ? raw.aim : 'none';
  if (out.aim !== 'take') return;
  const t = raw.take ?? {};
  const item = (foe.equipment ?? []).find((e) => e.id === t.item && !e.equipped && (e.qty ?? 1) > 0);
  const money = Math.min(foe.money ?? 0, 50, Math.max(0, Math.round(Number(t.money) || 0)));
  if (item) out.take = { item: item.id };
  else if (money) out.take = { money };
  else out.aim = 'hinder';
}

/** PC同士の戦いで、その力をまだ使えるか（PC相手だけの回数の決まりがあるもの）。 */
const pcUsesLeft = (pc, id, eff) => !eff.pc?.uses || (pc.state.used?.[`${id}:pc`] ?? 0) < eff.pc.uses;
/** PC同士で交わした、破れない契約のうち、行動しているPCが縛られているもの。 */
const pcPacts = (s) => (s.pacts ?? []).filter((p) => p.with && [p.pid, p.with].includes(s.actor));
const offersPact = (rules, pc, id) => powersOf(rules, pc).some((p) => p.id === id && p.eff.onSuccess?.some((x) => x.kind === 'pact'));

/** 転生技能そのものを使う行動（kind: power）の検証。 */
function sanitizePower(rules, s, raw, clampMod, problems) {
  const pc = s.pc;
  const p = powersOf(rules, pc).find((x) => x.id === raw.id);
  if (!p) { problems.push(`転生技能 "${raw.id}" は持っていないか、自分の意思で使うものではない`); return null; }
  const { eff, name } = p;
  if (eff.mode !== 'act') { problems.push(`「${name}」は、それで有利にする行動（check / contest / attack / spell / move / no_roll）に power を添えて使う`); return null; }
  const why = whyNot(pc, p);
  if (why) problems.push(why);
  if (eff.calm && (s.clash || presentNpcs(s).some((n) => n.rt.attitude === 'hostile'))) problems.push(`敵がいる間は「${name}」を使えない`);
  const out = { id: p.id, modifier: clampMod(raw.modifier), modifierReason: String(raw.modifierReason ?? '').slice(0, 120) };
  const here = eff.target === 'defeated'
    ? Object.entries(s.npcs).filter(([, rt]) => rt.location === s.location && rt.status === 'defeated').map(([id]) => ({ id, def: npcDef(s, id) }))
    : presentNpcs(s);
  const pact = eff.onSuccess.some((x) => x.kind === 'pact');
  const foe = raw.target ? pcTarget(rules, s, eff, raw.target, pact) : null;
  const target = foe ?? (raw.target ? here.find((n) => n.id === raw.target) : null);
  if (eff.target && !target) problems.push(`「${name}」の相手 "${raw.target ?? ''}" は${eff.target === 'defeated' ? '、この場に倒れていない' : 'この場にいない'}`);
  if (eff.target === 'monster' && target && target.def.kind !== 'monster') problems.push(`「${name}」は魔物にしか効かない`);
  const master = target && s.npcs[target.id]?.tamer;
  if (master && master !== s.actor && !s.clash) problems.push(`${target.def.name}は${s.pcs[master]?.name}の配下。奪うなら、対決を始めてから`);
  if (eff.area && s.clash) {
    const all = [...clashFoes(s).keys()];
    const named = (Array.isArray(raw.targets) ? raw.targets : []).filter((id) => all.includes(id));
    out.targets = named.length ? named : all;
  }
  if (eff.area && !out.targets?.length && !presentNpcs(s).some((n) => ['hostile', 'unfriendly'].includes(n.rt.attitude))) problems.push(`「${name}」の相手になる、敵意のある者がいない`);
  if (eff.versus && raw.target && !target) problems.push(`「${name}」の相手 "${raw.target}" はこの場にいない`);
  if (target) out.target = target.id;
  if (eff.consent) out.summary = out.promise = String(raw.promise || '').slice(0, 160);
  if (eff.consent && raw.consent === true) out.consent = true;
  if (eff.consent && foe) out.offer = true; // 相手がPCなら、同意は本人が画面で決める
  else if (eff.consent && raw.consent !== true) problems.push(`「${name}」には相手の同意が要る（同意していれば consent を true にする）`);
  const kinds = eff.onSuccess.map((x) => x.kind);
  if (kinds.includes('borrow') && target) {
    const v = target.def ? borrowable(rules, target.def, foe && eff.pc?.shownOnly)[raw.skill] : undefined;
    if (v === undefined) problems.push(`${target.def.name}は技能 "${raw.skill ?? ''}" を持っていない（持っている技能: ${Object.keys(borrowable(rules, target.def, foe && eff.pc?.shownOnly)).join('、') || 'なし'}）`);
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

/** 力を向ける相手がPCのとき { id, def: PC, pc }。倒した相手から奪う力は倒れたPCに、契約はいつでも、ほかは対決の間だけ向けられる。 */
function pcTarget(rules, s, eff, id, pact) {
  if (!isPc(s, id) || id === s.actor || s.pcs[id].away) return null;
  const pc = s.pcs[id];
  const okHere = eff.target === 'defeated' ? pvpHere(s) && !standing(pc) && !!pc.state.felledBy : pact ? standing(pc) && !s.clash : eff.target !== 'monster' && clashFoes(s).has(id);
  return okHere ? { id, def: pc, pc } : null;
}

/** 奪う・真似ることのできる技能 { 技能id: 技能値 }。shownOnly なら、この冒険で実際に使ったものだけ（相手がPCのとき）。 */
export function borrowable(rules, def, shownOnly = false) {
  if (def.state) return Object.fromEntries(Object.keys(def.skills ?? {}).filter((id) => !shownOnly || def.state.shown?.includes(id)).map((id) => [id, skillValue(rules, def, id)]).filter(([, v]) => v !== null));
  if (def.sheet) return Object.fromEntries(Object.keys(def.sheet.skills ?? {}).map((id) => [id, skillValue(rules, def.sheet, id)]).filter(([, v]) => v !== null));
  return { ...(def.statblock?.skills ?? {}) };
}

// ---------- 解決 ----------

/** 効果の相手になるPC。指定がなければ行動している本人。 */
const recipient = (s, id) => (isParty(s) && s.pcs[id] && !s.pcs[id].away ? s.pcs[id] : s.pc);

function roll(rules, label, effective, rng) {
  const r = check(effective, rules.core.check, rng);
  return { label, effective, dice: r.dice, total: r.total, margin: r.margin, success: r.success, critical: r.critical };
}

function traitBonus(rules, pc, ids, versusPc = false) {
  const sit = new Map(situationalTraits(rules, pc).map((t) => [t.id, t]));
  return ids.reduce((sum, id) => sum + ((versusPc ? sit.get(id)?.versusPc : null) ?? sit.get(id)?.value ?? 0), 0);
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

/** 相手がPCのときの、対抗・抵抗に使う値。習っていない技能は、元になる能力値−5。 */
function pcValue(rules, pc, what) {
  if (what === 'dodge') return pcCombat(rules, pc).dodge + (pc.state.stance?.defense ?? 0);
  return baseValue(rules, pc, what) ?? (derivedValues(rules, pc)[skillDef(rules, pc, what)?.attr] ?? 10) - 5;
}

const ATTR_LABEL = (rules, pc, id) => ATTR_NAME[id] ?? (id === 'dodge' ? '回避' : null) ?? skillDef(rules, pc, id)?.name ?? id;

function damagePc(rules, s, pc, raw, location, res, { ignoreDr = false } = {}) {
  const prof = pcCombat(rules, pc);
  const dr = ignoreDr ? 0 : location === 'head' ? prof.drHead : prof.dr;
  const mult = rules.core.combat.hitLocations.find((h) => h.id === location)?.damageMultiplier ?? 1;
  const dmg = Math.max(0, Math.floor(Math.max(0, raw - dr) * mult));
  pc.state.hp -= dmg;
  res.hpChanges.push({ ...hpOf(s, pc), delta: -dmg, raw, dr });
  return dmg;
}

/** HPが0以下になったPCの意識・生死の判定。立っているPCがいなくなったら、冒険は「倒れた」になる。by は手を下したPC。 */
function pcConsciousness(rules, s, pc, res, rng, by = null) {
  const hp = pc.state.hp;
  if (hp > 0 || !standing(pc)) return;
  const { hp: max, ht } = derivedValues(rules, pc);
  // 対決の間、死に戻りは時を巻き戻さない。倒れる一撃を、1回だけHP1で踏みとどまる
  const rw = s.clash && ownedEffect(rules, pc, 'rewind').find((x) => x.eff.pc?.endure && usesLeft(pc, x.def.id, x.eff) > 0);
  if (rw) {
    markUsed(pc, rw.def.id);
    addMark(pc, rw.eff.backlash);
    pc.state.hp = 1;
    res.notes.push(`${subject(s, pc)}「${rw.def.name}」で、倒れる寸前に踏みとどまった`);
    return;
  }
  const fall = (how) => {
    pc.state.conditions = [how];
    if (by) pc.state.felledBy = by;
    res.pcDown = how;
    res.downs.push({ ...hpOf(s, pc), how });
    if (!partyOf(s).some((x) => standing(x.pc))) s.status = 'down';
  };
  if (by && pvpOf(s).nonLethal) { // 「殺さない」卓では、PC同士の争いはHP0で気絶して止まる
    pc.state.hp = 0;
    fall('unconscious');
    return;
  }
  if (hp <= -2 * max) { fall('dead'); return; }
  if (hp <= -max) {
    const r = roll(rules, `${whose(s, pc)}死亡判定（体力）`, ht + checkBonus(rules, pc, 'survive'), rng);
    res.rolls.push(r);
    if (!r.success) { fall('dead'); return; }
  }
  const r = roll(rules, `${whose(s, pc)}意識判定（体力）`, ht + checkBonus(rules, pc, 'awake'), rng);
  res.rolls.push(r);
  if (!r.success) fall('unconscious');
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

/** PCが攻撃を防御する（最も高い防御を自動で選ぶ）。失敗したとき、防御の振り直しが残っていれば自動で使う。 */
function pcDefend(rules, s, pc, ranged, res, rng, { modifier = 0, dodgeOnly = false } = {}) {
  const prof = pcCombat(rules, pc);
  const options = [['回避', prof.dodge]];
  if (!ranged && !dodgeOnly && prof.parry !== null) options.push(['受け', prof.parry]);
  if (!dodgeOnly && prof.block !== null) options.push(['盾防御', prof.block]);
  const [label, value] = options.sort((a, b) => b[1] - a[1])[0];
  let r = roll(rules, `${whose(s, pc)}防御（${label}）`, value + (pc.state.stance?.defense ?? 0) + modifier, rng);
  res.rolls.push(r);
  if (!r.success) {
    const re = ownedEffect(rules, pc, 'reroll').find((x) => x.eff.scope === 'defense' && usesLeft(pc, x.def.id, x.eff) > 0);
    if (re) {
      markUsed(pc, re.def.id);
      const again = roll(rules, `${subject(s, pc)}${re.def.name}で防御を振り直し`, r.effective, rng);
      res.rolls.push(again);
      r = betterRoll(r, again);
    }
  }
  return r;
}

/** 防ぎきれなかった物理攻撃を、自動で無効にする（絶対回避）。使ったら技能の名前を返す。 */
function autoEvade(rules, pc, versusPc = false) {
  const ev = ownedEffect(rules, pc, 'evade').find((x) => usesLeft(pc, x.def.id, x.eff) > 0 && (!versusPc || pcUsesLeft(pc, x.def.id, x.eff)));
  if (!ev) return null;
  markUsed(pc, ev.def.id);
  if (versusPc) markUsed(pc, `${ev.def.id}:pc`);
  return ev.def.name;
}

/** PCがPCを傷つける。大けがで朦朧としても行動は失わず、次の行動の判定に−4。 */
function woundPc(rules, s, id, raw, location, res, rng, opts) {
  const pc = s.pcs[id];
  const dmg = damagePc(rules, s, pc, raw, location, res, opts);
  const { hp: max, ht } = derivedValues(rules, pc);
  if (dmg > max * rules.core.combat.majorWoundRatio && pc.state.hp > 0) {
    const r = roll(rules, `${whose(s, pc)}重傷の朦朧判定（体力）`, ht + checkBonus(rules, pc, 'stun'), rng);
    res.rolls.push(r);
    if (!r.success) hinder(s, id, '大けがの朦朧', -4, res);
  }
  pcConsciousness(rules, s, pc, res, rng, s.actor);
  return dmg;
}

/** 相手のPCの、次の行動の判定を不利にする。 */
function hinder(s, id, name, value, res) {
  addMark(s.pcs[id], { name, until: 'next', mods: { roll: value } });
  res.notes.push(`${s.pcs[id].name}は、次の行動の判定に${value}（${name}）`);
}

/** 分身や影、止まった時の中にいるPCには、攻撃が届かないことがある。届かなければその訳を返す。 */
function misled(rules, s, id, { res, rng }) {
  const st = s.pcs[id].state.stance;
  if (!st?.guard) return null;
  if (!st.see) return `${s.pcs[id].name}は${st.guard}のうちにあって、手が届かなかった`;
  const a = roll(rules, `${whose(s, s.pc)}見分け（${ATTR_LABEL(rules, s.pc, st.see.skill)}）`, baseValue(rules, s.pc, st.see.skill), rng);
  res.rolls.push(a);
  if (!st.see.against) return a.success ? null : `${s.pcs[id].name}の${st.guard}を見破れなかった`;
  const b = roll(rules, `${s.pcs[id].name}の${st.guard}（${ATTR_LABEL(rules, s.pc, st.see.against)}）`, pcValue(rules, s.pcs[id], st.see.against), rng);
  res.rolls.push(b);
  return a.success && (!b.success || a.margin > b.margin) ? null : `${s.pcs[id].name}の${st.guard}を見破れなかった`;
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

/** 敵が狙うPC。最後に自分を攻撃した者を半分の確率で狙い、そうでなければ等しい確率で選ぶ。1人なら乱数を使わない。 */
function pickTarget(rt, targets, rng) {
  if (targets.length === 1) return targets[0];
  const grudge = targets.find((x) => x.id === rt.grudge);
  if (grudge && rng() < 0.5) return grudge;
  return targets[Math.floor(rng() * targets.length)];
}

/** 敵対的なNPCの手番。いま敵対していて攻撃手段を持つNPCが、立っているPCの1人を攻撃する。 */
function hostileTurns(rules, s, res, rng) {
  if (s.status !== 'active') return;
  const foes = presentNpcs(s);
  if (isParty(s)) foes.sort((a, b) => (b.def.statblock?.speed ?? 0) - (a.def.statblock?.speed ?? 0));
  const up = () => partyOf(s).filter((x) => standing(x.pc));
  if (up().every((x) => x.pc.state.stance?.guard)) {
    // 時を止めた・分身が引き受けたなどの間は攻撃されない
    if (hasHostile(s)) for (const { pc } of up()) res.notes.push(`${subject(s, pc)}${pc.state.stance.guard}で、敵の攻撃を受けなかった`);
    return;
  }
  for (const { id, def, rt } of foes) {
    if (rt.attitude !== 'hostile' || rt.status !== 'active' || rt.tamed) continue;
    if (rt.stunned > 0) {
      rt.stunned -= 1;
      res.notes.push(`${def.name}は身動きがとれず、何もできなかった`);
      continue;
    }
    const atk = def.statblock?.attacks?.[0];
    const targets = up().filter((x) => !x.pc.state.stance?.guard);
    if (!atk || !targets.length) continue;
    const { id: tid, pc } = pickTarget(rt, targets, rng);
    const a = roll(rules, `${def.name}の${atk.name}${isParty(s) ? `（${pc.name}へ）` : ''}`, atk.skill, rng);
    res.rolls.push(a);
    const act = { npc: id, attack: atk.name, hit: false, damage: 0, ...(isParty(s) ? { target: tid } : {}) };
    if (a.success) {
      let defended = false;
      if (a.critical !== 'success') {
        defended = pcDefend(rules, s, pc, !!atk.ranged, res, rng).success;
      }
      if (!defended && (act.evaded = autoEvade(rules, pc))) defended = true;
      if (!defended) {
        const dmgRoll = rollDice(atk.damage, rng);
        const dmg = damagePc(rules, s, pc, Math.max(1, dmgRoll.total), 'torso', res);
        act.hit = true;
        act.damage = dmg;
        act.damageRoll = dmgRoll.rolls;
        const { hp: max, ht } = derivedValues(rules, pc);
        if (dmg > max * rules.core.combat.majorWoundRatio && pc.state.hp > 0) {
          const r = roll(rules, `${whose(s, pc)}重傷の朦朧判定（体力）`, ht + checkBonus(rules, pc, 'stun'), rng);
          res.rolls.push(r);
          if (!r.success) act.stunned = true;
        }
        pcConsciousness(rules, s, pc, res, rng);
      }
    }
    res.npcActions.push(act);
    if (s.status !== 'active') break;
  }
}

/** 巡の終わり。配下と敵が動き、再生が働き、構え（この巡だけの守り）が解ける。1人用では毎回の行動がひと巡になる。 */
function endRound(rules, s, res, rng, inFight) {
  if (s.status === 'active') {
    allyTurns(rules, s, res, rng);
    hostileTurns(rules, s, res, rng);
  }
  for (const { pc } of partyOf(s)) {
    delete pc.state.stance;
    const regen = ownedEffect(rules, pc, 'regen').reduce((n, x) => n + (x.eff.value ?? 0), 0);
    if (regen && inFight && s.status === 'active' && standing(pc) && pc.state.hp > 0) {
      const g = Math.min(regen, derivedValues(rules, pc).hp - pc.state.hp);
      if (g > 0) { pc.state.hp += g; res.hpChanges.push({ ...hpOf(s, pc), delta: g, why: '再生' }); }
    }
  }
  if (!isParty(s)) return;
  s.round += 1;
  s.acted = [];
  // 戦いが終わっていれば、気絶した仲間は介抱されて目を覚ます
  if (s.status === 'active' && !hasHostile(s) && !s.clash) {
    for (const { pc } of partyOf(s)) {
      if (!pc.state.conditions.includes('unconscious')) continue;
      pc.state.conditions = [];
      pc.state.hp = Math.max(1, pc.state.hp);
      delete pc.state.felledBy;
      res.notes.push(`${pc.name}が目を覚ました`);
    }
  }
}

/** 死に戻りを持つ者がいるなら、行動の前の状態を控える。対決の間は、時は巻き戻らない（pcConsciousness を参照）。 */
function snapshotForRewind(rules, s) {
  if (s.clash) return null;
  const can = partyOf(s).some(({ pc }) => standing(pc) && ownedEffect(rules, pc, 'rewind').some((x) => usesLeft(pc, x.def.id, x.eff) > 0));
  return can ? structuredClone(s) : null;
}

/**
 * 裁定済みの行動を解決し、状態 s を書き換える。結果を返す。
 * rng は差し替え可能（試験・共同乱数用）。
 * reroll は振り直しの情報 { ids, best, opposed, force }（rerollFrom が作る）。振り直すときは、行動の前の状態からもう一度解決する。
 */
export function resolveAction(rules, s, adj, rng = defaultRng, reroll = null) {
  const pc = s.pc;
  const res = { ...blankResult(adj.kind), reroll, before: snapshotForRewind(rules, s) };
  if (!isParty(s)) s.round += 1; // 複数人の卓では、ひと巡を1回と数える（endRound）
  delete pc.state.stance;
  const marksBefore = [...(pc.state.marks ?? [])];
  const inFight = hasHostile(s) || !!s.clash;

  // 欠点の衝動：失敗すると、その行動はとれない
  for (const id of reroll ? [] : adj.urges ?? []) {
    const u = urgeTraits(rules, pc).find((t) => t.id === id);
    const r = roll(rules, `${whose(s, pc)}${u.name}の衝動（${ATTR_NAME[u.check]}）`, baseValue(rules, pc, u.check) + u.modifier + checkBonus(rules, pc, 'urge'), rng);
    res.rolls.push(r);
    if (!r.success) { res.urgeFailed = id; res.outcome = 'urge'; break; }
  }
  // PC同士で交わした破れない契約に背くには、意志−6の判定に勝たなければならない
  if (adj.breaksPact && !res.urgeFailed && !reroll) {
    const r = roll(rules, `${whose(s, pc)}契約に背く意志`, derivedValues(rules, pc).will - 6, rng);
    res.rolls.push(r);
    if (!r.success) { res.urgeFailed = 'pact'; res.outcome = 'urge'; }
  }

  // 自分の行動の判定。転生技能の後押しと反動を足し、振り直しならその結果と比べて良い方を採る
  const mainRoll = (what, effective) => {
    const label = `${whose(s, pc)}${what}`;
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
      if (p.eff.guard || p.eff.defense) pc.state.stance = { guard: p.eff.guard ? p.name : null, defense: p.eff.defense ?? 0, ...(s.clash && p.eff.pc?.see ? { see: p.eff.pc.see } : {}) };
      if (s.clash && p.eff.pc?.uses) markUsed(pc, `${p.id}:pc`);
    }
    resolveKind(rules, s, adj, ctx);
    if (s.clash && res.boost?.eff.pc?.escape) {
      withdraw(s, res);
      s.fled = { ...(s.fled ?? {}), [s.actor]: s.location }; // 必ず離れられるが、この場面ではもう相手に手を出せない
    }
    if (res.boost) applyBacklash(rules, s, res.boost, res.mainRoll?.success !== false, ctx);
    if (reroll?.force) {
      const f = ownedEffect(rules, pc, 'reroll').find((x) => x.def.id === reroll.ids.at(-1));
      if (f?.eff.backlash) addMark(pc, f.eff.backlash);
    }
  }

  // 敵の手番（移動で逃げた場合は、移動先にいる敵が対象）。複数人の卓では、全員が行動した後にまとめて動く
  if (isParty(s)) {
    if (!s.acted.includes(s.actor)) s.acted.push(s.actor);
    for (const x of [...res.hpChanges, ...res.mpChanges]) if (x.who === 'pc') x.pid ??= s.actor;
  }
  if (!isParty(s) || (s.status === 'active' && !waitingFor(rules, s).length)) endRound(rules, s, res, rng, inFight);
  tickMarks(pc, marksBefore);
  rewindIfDown(rules, s, res);
  return res;
}

/** 振り直すときに resolveAction へ渡す情報を作る。choice は rerollChoices の1つ。 */
export function rerollFrom(res, choice) {
  return { ids: [...(res.reroll?.ids ?? []), choice.id], names: [...(res.reroll?.names ?? []), choice.name], best: res.mainRoll, opposed: res.opposedRoll, force: choice.force };
}

/** 死に戻り：持ち主が倒れたら、行動の前の状態に戻す。使った回数と、すり減った心だけが残る。 */
function rewindIfDown(rules, s, res) {
  if (!res.before || res.rewound) return;
  const fallen = partyOf(s).filter((x) => !standing(x.pc)).map((x) => x.id);
  const was = partyOf(res.before).filter((x) => fallen.includes(x.id) && standing(x.pc));
  const who = was.find((x) => ownedEffect(rules, x.pc, 'rewind').some((o) => usesLeft(x.pc, o.def.id, o.eff) > 0));
  if (!who) return;
  const rw = ownedEffect(rules, who.pc, 'rewind')[0];
  for (const k of Object.keys(s)) delete s[k];
  Object.assign(s, structuredClone(res.before));
  const pc = isParty(s) ? s.pcs[who.id] : s.pc;
  markUsed(pc, rw.def.id);
  addMark(pc, rw.eff.backlash);
  res.rewound = rw.def.name;
  if (isParty(s)) res.rewinder = who.id;
  Object.assign(res, { moved: null, defeated: [], revealed: [], ending: null });
}

/** 転生技能の反動。ok は行動の判定に成功したか。 */
function applyBacklash(rules, s, p, ok, { res, rng }) {
  const b = p.eff.backlash;
  if (!b || (b.onFail && ok)) return;
  if (b.check) {
    const r = roll(rules, `${whose(s, s.pc)}${p.name}の反動（${ATTR_NAME[b.check]}）`, baseValue(rules, s.pc, b.check), rng);
    res.rolls.push(r);
    if (r.success) return;
  }
  if (b.hp) {
    s.pc.state.hp -= b.hp;
    res.hpChanges.push({ who: 'pc', delta: -b.hp, why: `${p.name}の反動` });
    pcConsciousness(rules, s, s.pc, res, rng);
  }
  if (b.name) { addMark(s.pc, b); res.notes.push(`${p.name}の反動：${b.name}`); }
}

/** 対決から身を引く。終わるまで、手も出せず、出されもしない。 */
function withdraw(s, res) {
  if (!s.clash.out.includes(s.actor)) s.clash.out.push(s.actor);
  res.notes.push(`${s.pc.name}は、この争いから離れた`);
}

/** 使った技能を覚えておく（ほかのPCが真似られるのは、実際に使ったものだけ）。 */
function showSkill(s, id) {
  if (isParty(s) && id && !ATTR_IDS.includes(id) && !s.pc.state.shown?.includes(id)) s.pc.state.shown = [...(s.pc.state.shown ?? []), id];
}

/** PCの抵抗。複数あれば、いちばん高いもので抵抗する。必ず成功する力でも、PCには抵抗の余地がある。 */
function pcResists(rules, s, id, what, r, { opposedRoll, res }) {
  if (r?.critical === 'success') return false;
  const pc = s.pcs[id];
  const [how, value] = [what].flat().map((w) => [w, pcValue(rules, pc, w)]).sort((a, b) => b[1] - a[1])[0];
  const d = opposedRoll(`${pc.name}の抵抗（${ATTR_LABEL(rules, pc, how)}）`, value + (res.boost?.eff.pc?.defense ?? 0));
  return how === 'dodge' ? d.success : d.success && (!r || d.margin >= r.margin);
}

/** 相手の抵抗。敏捷な回避は成功すれば防げ、意志や体力は成功度で上回れば防げる。 */
function resists(rules, s, npcId, what, r, ctx) {
  if (isPc(s, npcId)) return pcResists(rules, s, npcId, what, r, ctx);
  const { opposedRoll, res } = ctx;
  if (what === 'none' || r?.forced || r?.critical === 'success' || res.boost?.eff.sure) return false;
  const master = s.clash && s.npcs[npcId].tamed && s.npcs[npcId].tamer !== s.actor ? s.pcs[s.npcs[npcId].tamer] : null; // ほかのPCの配下は、主人の意志で抵抗する
  const d = opposedRoll(`${npcDef(s, npcId).name}の抵抗（${master ? `主人の${ATTR_NAME.will}` : what === 'dodge' ? '回避' : ATTR_NAME[what]}）`, master ? derivedValues(rules, master).will : npcValue(rules, s, npcId, what));
  return what === 'dodge' ? d.success : d.success && (!r || d.margin >= r.margin);
}

/** 相手を攻撃した。敵対し、誰にやられたかを覚える。 */
function provoke(s, npcId) {
  if (isPc(s, npcId)) return;
  s.npcs[npcId].attitude = 'hostile';
  if (isParty(s)) s.npcs[npcId].grudge = s.actor;
}

function resolveKind(rules, s, adj, ctx) {
  const { res, rng, mainRoll, opposedRoll } = ctx;
  const pc = s.pc;
  const loc = currentLocation(s);
  if (adj.kind === 'no_roll') {
    res.outcome = 'success';
  } else if (adj.kind === 'check' || adj.kind === 'contest') {
    const c = adj.check;
    const foe = adj.kind === 'contest' && isPc(s, c.opponent.npc) ? c.opponent.npc : null;
    const r = mainRoll(`${ATTR_LABEL(rules, pc, c.skill)}判定`, baseValue(rules, pc, c.skill) + c.modifier + traitBonus(rules, pc, c.appliedTraits, !!foe));
    showSkill(s, c.skill);
    if (foe) {
      const r2 = opposedRoll(`${s.pcs[foe].name}の${ATTR_LABEL(rules, s.pcs[foe], c.opponent.skill)}`, pcValue(rules, s.pcs[foe], c.opponent.skill) + (res.boost?.eff.pc?.defense ?? 0));
      res.outcome = r.success && (!r2.success || r.margin > r2.margin) ? 'success' : 'failure';
      if (res.outcome === 'success') winContest(rules, s, foe, c, res);
    } else if (adj.kind === 'contest' && !(r.success && (r.forced || res.boost?.eff.sure))) {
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
    const foe = isPc(s, a.target) ? a.target : null;
    const r = mainRoll(`${w.name}で攻撃（${hl.name}）`, skillValue(rules, pc, w.skill) + a.modifier + hl.modifier + (a.maneuver === 'all_out_hit' ? rules.core.combat.allOutAttackHit : 0));
    provoke(s, a.target);
    showSkill(s, w.skill);
    if (r.success) {
      let defended = false;
      if (foe) {
        const why = misled(rules, s, foe, ctx);
        if (why) { res.notes.push(why); defended = true; }
        if (!defended && r.critical !== 'success') defended = pcDefend(rules, s, s.pcs[foe], !!w.ranged, res, rng, { modifier: res.boost?.eff.pc?.defense ?? 0 }).success;
        const ev = defended ? null : autoEvade(rules, s.pcs[foe], true);
        if (ev) { res.notes.push(`${s.pcs[foe].name}の「${ev}」が自動でかわした`); defended = true; }
      } else if (r.critical !== 'success' && !r.forced && !res.boost?.eff.sure) {
        defended = opposedRoll(`${npcDef(s, a.target).name}の回避`, npcValue(rules, s, a.target, 'dodge')).success;
      }
      if (defended) res.outcome = 'defended';
      else {
        const dr = rollDice(w.damage, rng);
        const bonus = (w.ranged ? 0 : prof.derived.str_bonus) + (a.maneuver === 'all_out_damage' ? rules.core.combat.allOutAttackDamage : 0);
        const dmg = foe ? woundPc(rules, s, foe, Math.max(1, dr.total + bonus), a.location, res, rng) : damageNpc(rules, s, a.target, Math.max(1, dr.total + bonus), a.location, res);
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
    showSkill(s, sp.school);
    if (!r.success) {
      res.outcome = r.critical === 'failure' ? 'fumble' : 'failure';
      if (r.critical === 'failure') {
        const back = rollDice('1d6', rng);
        damagePc(rules, s, pc, back.total, 'torso', res);
        res.notes.push('魔法が暴走して術者が傷ついた');
        pcConsciousness(rules, s, pc, res, rng);
      }
    } else if (sp.form === 'heal') {
      healPc(rules, s, recipient(s, sp.target), rollDice(sc.heal, rng).total, res);
      res.outcome = 'success';
    } else if (sp.form === 'attack') {
      provoke(s, sp.target);
      const why = isPc(s, sp.target) ? misled(rules, s, sp.target, ctx) : null;
      if (why) { res.notes.push(why); res.outcome = 'resisted'; }
      else if (resists(rules, s, sp.target, sp.resist, r, ctx)) res.outcome = 'resisted';
      else {
        const dr = rollDice(sc.damage, rng);
        const dmg = isPc(s, sp.target) ? woundPc(rules, s, sp.target, dr.total, 'torso', res, rng) : damageNpc(rules, s, sp.target, dr.total, 'torso', res);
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
    else { for (const x of partyOf(s)) restPc(rules, s, x.pc, adj.rest.kind === 'night', res, rng); res.outcome = 'success'; }
  } else if (adj.kind === 'use_item') {
    const def = rules.equipment.get(adj.item.id);
    removeItem(pc, adj.item.id);
    const to = recipient(s, adj.item.target);
    if (def.effect?.heal) healPc(rules, s, to, rollDice(def.effect.heal, rng).total, res);
    if (def.effect?.mp) {
      const g = Math.min(rollDice(def.effect.mp, rng).total, derivedValues(rules, to).mp - to.state.mp);
      to.state.mp += g;
      res.mpChanges.push({ ...hpOf(s, to), delta: g });
    }
    // 毒や麻痺は治せるが、死んだ者は生き返らない
    if (def.effect?.cure) to.state.conditions = to.state.conditions.filter((c) => c === 'dead' || (def.effect.cure !== 'all' && c !== def.effect.cure));
    res.outcome = 'success';
  } else if (adj.kind === 'power') {
    resolvePower(rules, s, adj.power, ctx);
  }
}

/** PCとの対抗判定に勝ったとき、起きること。 */
function winContest(rules, s, foe, c, res) {
  const pc = s.pcs[foe];
  if (c.appraise) {
    const d = derivedValues(rules, pc);
    const skills = Object.keys(pc.skills ?? {}).map((id) => [skillDef(rules, pc, id)?.name, skillValue(rules, pc, id)]).filter(([n, v]) => n && v !== null).sort((a, b) => b[1] - a[1]).slice(0, 5);
    res.notes.push(`${pc.name}の力が見えた：筋力${d.st} 敏捷${d.dx} 知力${d.iq} 体力${d.ht}、HP${pc.state.hp}/${d.hp} MP${pc.state.mp}/${d.mp}、${skills.map(([n, v]) => `${n}${v}`).join(' ')}`);
  }
  if (c.aim === 'escape') withdraw(s, res);
  else if (c.aim === 'take') {
    if (c.take.item && removeItem(pc, c.take.item)) { addItem(s.pc, c.take.item); res.notes.push(`${s.pc.name}は${pc.name}から${rules.equipment.get(c.take.item)?.name ?? c.take.item}を奪った`); }
    else if (c.take.money) {
      const v = Math.min(pc.money ?? 0, c.take.money);
      pc.money = (pc.money ?? 0) - v;
      s.pc.money = (s.pc.money ?? 0) + v;
      res.notes.push(`${s.pc.name}は${pc.name}から銀貨${v}枚を奪った`);
    }
  } else if (c.aim === 'stop' || c.aim === 'hinder') {
    // 「止める」が効くのは、まだ動いていない相手の、争い以外の行動だけ（engine/pvp.mjs が見る）。ほかは体勢を崩すだけになる
    if (c.aim === 'stop' && s.clash.stoppable?.includes(foe)) { s.clash.stopped = { ...(s.clash.stopped ?? {}), [foe]: s.pc.name }; res.notes.push(`${s.pc.name}は、${pc.name}がしようとしていたことを止めた`); }
    else hinder(s, foe, '崩れた体勢', -2, res);
  }
}

function healPc(rules, s, pc, amount, res) {
  if (pc.state.conditions.includes('dead')) { res.notes.push(`${pc.name}はもう息をしていない`); return; }
  const g = Math.max(0, Math.min(amount, derivedValues(rules, pc).hp - pc.state.hp));
  pc.state.hp += g;
  res.hpChanges.push({ ...hpOf(s, pc), delta: g });
  if (pc.state.hp > 0 && pc.state.conditions.includes('unconscious')) {
    pc.state.conditions = pc.state.conditions.filter((c) => c !== 'unconscious');
    res.notes.push(`${pc.name}が意識を取り戻した`);
  }
}

/** 休む。一晩なら、一晩で消えるもの（反動・真似た技能・作った物）も片づける。 */
function restPc(rules, s, pc, night, res, rng) {
  if (pc.state.conditions.includes('dead')) return;
  if (night) {
    const gone = passNight(rules, pc);
    if (gone.length) res.notes.push(`${whose(s, pc)}一晩たって消えたもの: ${gone.join('、')}`);
    for (const { eff, def } of ownedEffect(rules, pc, 'income')) {
      pc.money = (pc.money ?? 0) + (eff.night ?? 0);
      res.notes.push(`${subject(s, pc)}${def.name}で銀貨${eff.night}枚が増えた`);
    }
  }
  const d = derivedValues(rules, pc);
  const regen = ownedEffect(rules, pc, 'regen').map((x) => x.eff);
  const mult = Math.max(1, ...regen.map((e) => e.restMultiplier ?? 1));
  const hpWant = !night ? 0 : regen.some((e) => e.nightFull) ? d.hp : Math.floor(d.ht / 3) * mult;
  // 悪夢・不眠：よく眠れなかった夜は、戻る量が半分になる
  const poor = new Set();
  for (const { def, eff } of night ? ownedEffect(rules, pc, 'restless') : []) {
    const r = roll(rules, `${whose(s, pc)}${def.name}（${ATTR_NAME[eff.check]}）`, d[eff.check], rng);
    res.rolls.push(r);
    if (!r.success) { poor.add(eff.lose); res.notes.push(`${subject(s, pc)}${def.name}でよく眠れなかった`); }
  }
  const hpGain = Math.max(0, Math.min(poor.has('hp') ? Math.floor(hpWant / 2) : hpWant, d.hp - pc.state.hp));
  const mpGain = Math.max(0, night ? (poor.has('mp') ? Math.floor((d.mp - pc.state.mp) / 2) : d.mp - pc.state.mp) : Math.min(Math.floor(d.iq / 4), d.mp - pc.state.mp));
  pc.state.hp += hpGain;
  pc.state.mp += mpGain;
  if (hpGain) res.hpChanges.push({ ...hpOf(s, pc), delta: hpGain });
  if (mpGain) res.mpChanges.push({ ...hpOf(s, pc), delta: mpGain });
}

/** 場所を移る。配下にした魔物もついてくる。 */
function moveTo(s, id) {
  for (const { def, rt } of presentNpcs(s)) if (rt.tamed || follows(s, def)) rt.location = id;
  s.location = id;
  delete s.fled;
}

// ---------- 転生技能そのものを使う行動 ----------

/** 相手を傷つける・縛る効果。使えば敵対される。 */
const HARMFUL = ['slay', 'cow', 'damage', 'stun'];
/** 相手がPCのときの扱いが書かれていない力も、勝負を一手で決めないように弱める。 */
const SOFTEN = {
  slay: (e) => ({ kind: 'damage', dice: e.dice ?? '2d6', ignoreDr: true }),
  cow: () => ({ kind: 'hinder', name: '気圧された', value: -2 }),
  stun: () => ({ kind: 'hinder', name: '封じられた動き', value: -3 }),
};

function resolvePower(rules, s, use, ctx) {
  const { res, mainRoll } = ctx;
  const pc = s.pc;
  const p = powersOf(rules, pc).find((x) => x.id === use.id);
  const { eff } = p;
  res.power = { id: p.id, name: p.name };
  pay(pc, p, res);

  if (s.clash && eff.pc?.uses) markUsed(pc, `${p.id}:pc`);

  // 相手に向けて使うときだけ、抵抗と効果が変わるもの（念動力・重力操作・糸操作）。相手がPCなら、その扱い（pc）を重ねる
  const vs = eff.versus && use.target ? eff.versus : eff;
  const forPc = { ...vs, ...(eff.pc ?? {}) };
  forPc.onSuccess = forPc.onSuccess.map((e) => SOFTEN[e.kind]?.(e) ?? e);
  const targets = eff.area ? [...presentNpcs(s).filter((n) => ['hostile', 'unfriendly'].includes(n.rt.attitude)).map((n) => n.id), ...(use.targets ?? [])] : use.target ? [use.target] : [];
  if (use.offer) { offerPact(s, use, p, res); return; }
  let r = null;
  if (eff.skill) {
    const d = derivedValues(rules, pc);
    // 習っていない技能なら「知力−2」で代える
    const base = ATTR_IDS.includes(eff.skill) ? d[eff.skill] : Math.max(skillValue(rules, pc, eff.skill) ?? -Infinity, d.iq - 2);
    showSkill(s, eff.skill);
    const healthy = eff.healthyPenalty && s.npcs[use.target] && s.npcs[use.target].hp * 2 > npcMaxHp(rules, npcDef(s, use.target)) ? eff.healthyPenalty : 0;
    r = mainRoll(`${p.name}（${ATTR_LABEL(rules, pc, eff.skill)}）`, base + (eff.modifier ?? 0) + healthy + use.modifier);
  }
  const harmful = vs.onSuccess.some((x) => HARMFUL.includes(x.kind));
  if (harmful) for (const id of targets) provoke(s, id);
  if (r && !r.success) {
    res.outcome = r.critical === 'failure' ? 'fumble' : 'failure';
  } else if (targets.length && vs.resist) {
    let any = false;
    for (const id of targets) {
      const how = isPc(s, id) ? forPc : vs;
      const why = isPc(s, id) && !eff.area ? misled(rules, s, id, ctx) : null;
      if (why) { res.notes.push(why); continue; }
      if (resists(rules, s, id, how.resist, r, ctx)) continue;
      any = true;
      applyPower(rules, s, how.onSuccess, id, use, p, ctx);
    }
    res.outcome = any ? 'success' : 'resisted';
  } else {
    applyPower(rules, s, isPc(s, targets[0]) ? forPc.onSuccess : vs.onSuccess, targets[0] ?? null, use, p, ctx);
    res.outcome = 'success';
  }
  applyBacklash(rules, s, p, res.outcome === 'success', ctx);
}

/** 契約を相手のPCに持ちかける。相手が画面で同意したときに成り立つ（engine/pvp.mjs の answerPact）。 */
function offerPact(s, use, p, res) {
  s.offers = [...(s.offers ?? []).filter((o) => !(o.from === s.actor && o.to === use.target)), { from: s.actor, to: use.target, text: use.summary, power: p.name }];
  res.notes.push(`${s.pc.name}は${s.pcs[use.target].name}に契約を持ちかけた「${use.summary}」。${s.pcs[use.target].name}が同意すれば成り立つ`);
  res.outcome = 'success';
}

function applyPower(rules, s, effects, target, use, p, { res, rng }) {
  const pc = s.pc;
  const foe = isPc(s, target) ? s.pcs[target] : null;
  const def = foe ?? (target ? npcDef(s, target) : null);
  const rt = target && !foe ? s.npcs[target] : null;
  const shared = effects.some((e) => e.kind === 'heal'); // 料理のように癒やす力は、一行の全員に効く
  for (const e of effects) {
    if (e.kind === 'slay') {
      if (npcMaxHp(rules, def) <= e.maxHp) { rt.hp = Math.min(rt.hp, 0); defeatNpc(s, target, res); res.notes.push(`${def.name}の命が尽きた`); }
      else damageNpc(rules, s, target, rollDice(e.dice, rng).total, 'torso', res, { ignoreDr: true });
    } else if (e.kind === 'cow') {
      if (npcMaxHp(rules, def) <= e.maxHp) { defeatNpc(s, target, res); res.notes.push(`${def.name}は気を失った`); }
      else { rt.stunned = (rt.stunned ?? 0) + e.rounds; res.notes.push(`${def.name}は気圧されて動けない`); }
    } else if (e.kind === 'damage') {
      const n = Math.max(1, rollDice(e.dice, rng).total);
      if (foe) woundPc(rules, s, target, n, 'torso', res, rng, { ignoreDr: e.ignoreDr });
      else damageNpc(rules, s, target, n, 'torso', res);
    } else if (e.kind === 'hinder') {
      if (standing(foe)) hinder(s, target, e.name, e.value, res);
    } else if (e.kind === 'confess') {
      res.notes.push(`${foe.name}は、いま考えていることを1つ、正直に答える（相談の欄で本人が書く）`);
    } else if (e.kind === 'stun') {
      if (rt.status === 'active') { rt.stunned = (rt.stunned ?? 0) + e.rounds; res.notes.push(`${def.name}は動きを封じられた（${e.rounds}回分）`); }
    } else if (e.kind === 'create') {
      const item = use.item ? rules.equipment.get(use.item) : null;
      if (item) {
        pc.equipment.push({ id: item.id, qty: 1, temp: true, ...(['weapon', 'armor', 'shield'].includes(item.kind) ? { equipped: true } : {}) });
        res.notes.push(`${item.name}を作り出した（一晩で消える）`);
      } else res.notes.push('思い描いた物が形になった（一晩で消える）');
    } else if (e.kind === 'mark') {
      for (const x of shared ? partyOf(s).filter((y) => standing(y.pc)) : [{ pc }]) addMark(x.pc, e);
    } else if (e.kind === 'tame') {
      Object.assign(rt, { tamed: true, attitude: 'friendly', stunned: 0, ...(isParty(s) ? { tamer: s.actor } : {}) });
      res.tamed = [...(res.tamed ?? []), target];
      res.notes.push(`${def.name}が配下になった`);
    } else if (e.kind === 'secret') {
      rt.secretKnown = isParty(s) ? [...new Set([...(rt.secretKnown || []), s.actor])] : true;
      res.notes.push(`${def.name}の心の中: ${def.secret ?? def.motivation ?? 'とくに隠し事はない'}`);
    } else if (e.kind === 'pact') {
      s.pacts = [...(s.pacts ?? []), { npc: target, text: use.summary ?? '', ...(isParty(s) ? { pid: s.actor } : {}) }];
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
      const n = rollDice(e.dice, rng).total;
      for (const x of partyOf(s)) if (!x.pc.state.conditions.includes('dead')) healPc(rules, s, x.pc, n, res);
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
    const v = (baseValue(rules, s.pc, id) ?? (derivedValues(rules, s.pc)[skillDef(rules, s.pc, id)?.attr] ?? 10) - 5) + (hz.check?.modifier ?? 0) + checkBonus(rules, s.pc, 'hazard');
    const r = roll(rules, `${hz.text}（${whose(s, s.pc)}${ATTR_LABEL(rules, s.pc, id)}）`, v, rng);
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
    if ('npcLeaves' in e && s.npcs[e.npcLeaves]?.status === 'active') s.npcs[e.npcLeaves].status = 'gone';
    if ('damage' in e) {
      // to が party なら全員、そうでなければ行動した（先頭の）PCだけ
      for (const { pc } of e.to === 'party' ? partyOf(s).filter((x) => standing(x.pc)) : [{ pc: s.pc }]) {
        const dmg = Math.max(0, rollDice(e.damage, rng).total - (e.armor ? pcCombat(rules, pc).dr : 0));
        pc.state.hp -= dmg;
        res.hpChanges.push({ ...hpOf(s, pc), delta: -dmg });
        pcConsciousness(rules, s, pc, res, rng);
      }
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
      if (en.rewards?.money) for (const { pc } of partyOf(s)) pc.money = (pc.money ?? 0) + en.rewards.money;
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
  /** 受け取るPC。to がなければ行動した本人。 */
  const taker = (e) => recipient(s, e.to);
  const to = (e) => (isParty(s) && taker(e) !== s.pc ? { to: e.to } : {});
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
      addItem(taker(e), id);
      applied.push({ giveItem: id, ...to(e) });
    } else if ('handItem' in e) {
      if (!isParty(s) || taker(e) === s.pc) { drop('渡す相手のPCがいない'); continue; }
      if (!removeItem(s.pc, e.handItem)) { drop('持っていない'); continue; }
      addItem(taker(e), e.handItem);
      applied.push({ handItem: e.handItem, to: e.to });
    } else if ('handMoney' in e) {
      const v = Math.min(s.pc.money ?? 0, Math.max(0, Math.round(Number(e.handMoney) || 0)));
      if (!isParty(s) || taker(e) === s.pc) { drop('渡す相手のPCがいない'); continue; }
      if (!v) { drop('渡せるお金がない'); continue; }
      s.pc.money -= v;
      taker(e).money = (taker(e).money ?? 0) + v;
      applied.push({ handMoney: v, to: e.to });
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
      taker(e).money = Math.max(0, (taker(e).money ?? 0) + v);
      applied.push({ money: v, ...to(e) });
    } else {
      drop('使えない効果');
    }
  }
  return { applied, dropped };
}
