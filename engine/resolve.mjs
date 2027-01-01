// セッションの解決エンジン。AIの裁定（ai-gm.md の形式）を受け取り、ダイス・ダメージ・移動・出来事を確定させる。
// AIは数値を決めない。ここで決まった結果だけが状態を変える。ブラウザ・Node 両対応の純粋なES module。
import { packPast, lineOf, callings } from './chronicle.mjs';
import { check, rollDice, defaultRng } from './dice.mjs';
import { buildRules, derivedValues, skillValue, skillDef, grantedTraits, chosenParry, traitCost } from './points.mjs';
import { worldExtension } from './validate.mjs';
import { looksModern } from './fate.mjs';
import { improvise, install, named, applyImprov, personOf, placeTo, stay, rejoin, bring, bound, seePlace, ownersOf, nextId, nextMorning, ROLLED, IMPROV_KEYS } from './improv.mjs';
import { evalCond } from './cond.mjs';
import {
  ownedEffect, checkBonus, checkParts, resistParts, usesLeft, markUsed, powersOf, whyNot, pay, addMark, rollMod, markLine, tickMarks, passNight, betterRoll, resistBonus,
  softens, gmUses, renewGmUses, crave, satisfy,
} from './powers.mjs';
import {
  WEARABLE, activeGear, findGear, gearBonus, gearSituations, overAuto, strainOf, handsOf, shieldReady, wear, takeOff, gain, spend, handOver, pickUp, inHand, rowOf,
  isGoods, isExpendable, sellPrice, coins, packGear, tally, loseRelic, regainRelic, lostTrait, cursesOf, liftCurse,
} from './gear.mjs';

export const ATTR_IDS = ['st', 'dx', 'iq', 'ht', 'will', 'per'];
const ATTR_NAME = { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' };
const ATTITUDES = ['hostile', 'unfriendly', 'neutral', 'favorable', 'friendly'];
const KINDS = ['no_roll', 'check', 'contest', 'attack', 'spell', 'move', 'rest', 'use_item', 'trade', 'power', 'ooc', 'refuse'];
/** 転生技能を添えて有利にできる行動。 */
const BOOSTABLE = ['no_roll', 'check', 'contest', 'attack', 'spell', 'move'];
/** 賭けや商売で、1回に張れる銀貨の枚数。商売が育てば、張れる額も育つ（持っている分の半分まで）。 */
export const stakeMax = (pc) => Math.min(pc.money ?? 0, Math.max(100, Math.floor((pc.money ?? 0) / 2)));
/** 描写の中で動くお金の、1回の上限（銀貨の枚数）。earned は、判定に成功した番か。払うほうは、本人が払うと決めたときの分もあるので、持っている分の半分まで。 */
export const moneyRoom = (pc, earned) => ({ in: earned ? Math.max(100, Math.floor((pc.money ?? 0) / 4)) : 50, out: Math.max(100, Math.floor((pc.money ?? 0) / 2)) });
/** 預けた・貸した自分のお金が返る分（効果の back）は、もうけではないので、受け取る上限とは別に、この枚数か、ふだんの上限の多いほうまで受け取れる。 */
export const BACK_MAX = 100;
/** 判定に勝って、描写の中で手に入れられる品の、いちばん高い値段（銀貨の枚数）。 */
const PRIZE_MAX = 150;
/** 呪いを解こうとする判定の修正。 */
const LIFT_PENALTY = -4;
/** 戦いの最中に武器を持ち替えて攻撃するときの修正（「早抜き」を習得していれば付かない）。 */
const DRAW_PENALTY = -2;

export { evalCond };

// ---------- 準備 ----------

/** 本体 → ワールド → シナリオの順に拡張を重ねたルール索引。 */
export function rulesFor(data, world, scenario) {
  return buildRules(data, worldExtension(world), scenario?.ruleExtensions ?? null);
}

/** 登録票のキャラクターを写し、冒険の間の状態（HP・MP・使った回数など）を付ける。 */
function preparePc(rules, character) {
  const { chronicle, ...own } = character;
  const pc = structuredClone(own);
  if (chronicle?.length) pc.chronicle = structuredClone(chronicle);
  const brought = packGear(rules, pc);
  pc.state = { hp: 0, mp: 0, conditions: [], used: {}, marks: [], borrowed: null, brought };
  const d = derivedValues(rules, pc);
  Object.assign(pc.state, { hp: d.hp, mp: d.mp });
  for (const { eff } of ownedEffect(rules, pc, 'income')) pc.money = (pc.money ?? 0) + (eff.start ?? 0);
  return pc;
}

/** 話の始まりで手にしている品（start.items）を渡す。each の付いた品は全員に、ほかは先頭の1人に。 */
function handStart(rules, scenario, pc, first) {
  for (const x of scenario.start?.items ?? []) {
    const { id, each } = typeof x === 'string' ? { id: x } : x;
    if ((first || each) && rules.equipment.has(id)) gain(rules, pc, id, 1, true);
  }
}

/** 新しい1人用セッションの状態を作る。world と scenario は丸ごと写して版を固定する。 */
export function initSession(rules, world, scenario, character, size = 1) {
  const pc = preparePc(rules, character);
  const npcs = {};
  for (const loc of scenario.locations) {
    for (const id of loc.npcs ?? []) {
      const def = scenario.npcs.find((n) => n.id === id);
      if (def && !npcs[id]) npcs[id] = { hp: npcMaxHp(rules, def), attitude: def.attitude ?? 'neutral', location: loc.id, status: 'active' };
    }
  }
  const flags = Object.fromEntries((scenario.flags ?? []).map((f) => [f.id, f.initial ?? false]));
  const s = {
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
    met: [],
    ending: null,
  };
  packRecords(s, pc, size);
  if (size === 1) knownFolk(s, pc);
  handStart(rules, scenario, pc, true);
  meet(s);
  return s;
}

/** 登録票に名前のある人（許せない相手、手放せない人など）は、はじめから知っている人なので、名乗る前の呼び方で伏せない。 */
function knownFolk(s, pc) {
  const { rival, dear, goal, regret } = pc.origin ?? {};
  const sheet = [pc.concept, rival, dear, goal, regret].filter((x) => typeof x === 'string').join('\n');
  for (const n of s.scenario.npcs) if (n.stranger && callings(n.name, true).some((x) => sheet.includes(x))) delete n.stranger;
}

/** 冒険に持っていく記録を、いまの世界と人数に合わせて絞る（1つの保存データに、全員の分が入るため）。 */
function packRecords(s, pc, size) {
  if (pc.chronicle) pc.chronicle = packPast(pc, lineOf(s), size);
}

// ---------- 一行（複数人の卓） ----------
// 複数人の卓では、PCを s.pcs（{ pc1: …, pc2: … }）に置き、s.pc は「いま行動しているPC」を指す同じものへの参照にする。
// 保存するときは s.pc を外し（packParty）、読んだら setActor で付け直す。1人用では s.pc だけを使う。

/** 複数人の卓の状態を作る。members は [{ seat, character }]（seat は席のid）。pvp は卓で決めた設定（省けばシナリオの指定）。 */
export function initParty(rules, world, scenario, members, { pvp = null } = {}) {
  const { pc: _pc, ...s } = initSession(rules, world, scenario, members[0].character, members.length);
  Object.assign(s, { kind: 'party', members: [], pcs: {}, seatOf: {}, acted: [], done: {}, rev: 0, secretNotes: [], clueOwner: {}, pvp: pvpOf({ pvp, scenario }) });
  for (const m of members) joinParty(rules, s, m.character, m.seat, members.length);
  setActor(s, s.members[0]);
  return s;
}

export const isParty = (s) => Array.isArray(s.members);

/** 一行の全員 [{ id, pc }]（離れた人は除く）。1人用では id は 'pc'。 */
export function partyOf(s) {
  if (!isParty(s)) return [{ id: 'pc', pc: s.pc }];
  return s.members.map((id) => ({ id, pc: s.pcs[id] })).filter((x) => !x.pc.away);
}

export function joinParty(rules, s, character, seat, size = 4, sid = null) {
  const back = s.members.find((id) => s.pcs[id].away && s.pcs[id].id && s.pcs[id].id === character.id);
  if (back) { // 途中で抜けた人が同じキャラクターで戻ったら、抜けたときの姿で続ける
    delete s.pcs[back].away;
    delete s.pcs[back].state?.held; // いなかった間に、ほどけている
    // いなかった間の記録を、本人が見たこととして数えないように控える
    if (s.left?.[back] !== undefined) s.absent = { ...(s.absent ?? {}), [back]: [...(s.absent?.[back] ?? []), [s.left[back], s.logCount ?? 0]] };
    delete s.left?.[back];
    delete s.leftWith?.[back];
    s.seatOf[back] = seat;
    // 抜けたときに持ち物を登録票へ戻していたら、ここからの増え減りだけを、次に戻すときに数える
    const st = s.pcs[back].state;
    const trip = st.trip ?? sid;
    if (character.returned?.includes(trip)) Object.assign(st, { brought: tally(rules, s.pcs[back]), trip: `${trip}+`, lifted: [], sold: {} });
    if (s.status === 'down' && standing(s.pcs[back])) Object.assign(s, { status: 'active', acted: [] });
    return back;
  }
  const id = `pc${s.members.length + 1}`;
  s.members.push(id);
  s.pcs[id] = preparePc(rules, character);
  packRecords(s, s.pcs[id], size);
  handStart(rules, s.scenario, s.pcs[id], s.members.length === 1);
  s.seatOf[id] = seat;
  if (s.rev || s.round) s.joined = { ...(s.joined ?? {}), [id]: s.logCount ?? 0 };
  if (s.status === 'down' && standing(s.pcs[id])) Object.assign(s, { status: 'active', acted: [] });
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

/** その裁定が手を出している相手（NPCもPCも）。 */
export const aimedAt = (adj) => [adj?.attack?.target, adj?.check?.opponent?.npc, ['attack', 'hold'].includes(adj?.spell?.form) ? adj.spell.target : null, adj?.power?.target, ...(adj?.power?.targets ?? [])].filter(Boolean);
/** その裁定が手を出している相手のPC。 */
export const pcTargets = (s, adj) => [...new Set(aimedAt(adj).filter((id) => isPc(s, id)))];

export const blankResult = (kind) => ({ kind, rolls: [], hpChanges: [], mpChanges: [], defeated: [], npcActions: [], allyActions: [], revealed: [], moved: null,
  outcome: null, notes: [], urgeFailed: null, events: [], hazards: [], pcDown: null, downs: [],
  power: null, boost: null, mainRoll: null, opposedRoll: null, rewound: null, reroll: null, before: null });

/** 行動せずに手番を終える（様子を見る・飛ばす）。巡の最後の人なら敵の手番まで進める。 */
export function passTurn(rules, s, id, rng = defaultRng) {
  const res = blankResult('pass');
  delete s.touched;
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
  s.left = { ...(s.left ?? {}), [id]: s.logCount ?? 0 };
  // そのときまでのあらすじと、会った人の様子（別れたあとのことを、本人の記録に入れないため）
  const npcs = Object.fromEntries(Object.entries(s.npcs).map(([k, { attitude, status, tamed, tamer, unseen }]) => [k, { attitude, status, tamed, tamer, ...(unseen ? { unseen } : {}) }]));
  s.leftWith = { ...(s.leftWith ?? {}), [id]: { summary: s.summary, upTo: s.summaryUpTo, npcs, ...(s.met ? { met: [...s.met] } : {}) } };
  const left = partyOf(s);
  if (!left.length) return res;
  if (s.status === 'ended') return res;
  setActor(s, left[0].id);
  if (s.clash && clashIn(s).length < 2) delete s.clash;
  if (!left.some((x) => standing(x.pc))) s.status = 'down';
  else if (s.status === 'active' && !waitingFor(rules, s).length) endRound(rules, s, res, rng, hasHostile(s));
  return res;
}

/** その場所を離れない相手（シナリオの stays）か。書かれていなければ、倒すと道が開く・何かが起きると決まっていて、まだ倒していない相手を、そう扱う。 */
export function neededFoe(s, id) {
  const sc = s.scenario;
  if (npcDef(s, id)?.stays) return true;
  const flags = (sc.events ?? []).filter((e) => e.trigger?.type === 'npcDefeated' && e.trigger.npc === id && !s.firedEvents.includes(e.id))
    .flatMap((e) => (e.effects ?? []).map((x) => x.setFlag)).filter((f) => f && !s.flags[f]);
  if (!flags.length) return false;
  const used = JSON.stringify([sc.endings, sc.events, sc.npcs.map((n) => n.follow), sc.locations.map((l) => l.exits)]);
  return flags.some((f) => used.includes(`"flag":"${f}"`));
}

/** 倒れたPCを起こす。敵は去る。その場所を離れない相手だけは、はじめの態度に戻って残る。ids を省くと倒れている全員。 */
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
  for (const n of presentNpcs(s)) {
    if (n.rt.attitude !== 'hostile') continue;
    if (neededFoe(s, n.id)) n.rt.attitude = n.def.attitude && n.def.attitude !== 'hostile' ? n.def.attitude : 'unfriendly';
    else n.rt.status = 'gone';
  }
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
export const npcsAt = (s, where) => Object.entries(s.npcs)
  .filter(([, rt]) => rt.location === where && rt.status === 'active')
  .map(([id, rt]) => ({ id, def: npcDef(s, id), rt }));
export const presentNpcs = (s) => npcsAt(s, s.location);

/**
 * いま一行について歩いているNPCか。助けた子どもや道案内はシナリオの follow（条件）がそろっている間、話の中で仲間になった相手は follows の印がある間、ついてくる。
 * 敵や冷淡になった相手は、ついてこない。
 */
export function follows(s, def) {
  const rt = s.npcs[def.id];
  if (['hostile', 'unfriendly'].includes(rt?.attitude)) return false;
  return rt?.follows ?? (!!def.follow && evalCond(def.follow, s.flags));
}

/** 見つけないうちに事情が変わって、当てはまらなくなった手がかりは、もう出てこない。 */
export const findable = (s, c) => !c.past || s.revealedClues.includes(c.id);
/** いま見つけられる手がかり。この場所のもののほか、いまここにいる人が知っている話（手がかりの npc）も入る。人がよそへ移っても、本人から聞けるように。 */
export const cluesHere = (s) => {
  const here = new Set(presentNpcs(s).map((n) => n.id));
  return [...(currentLocation(s).clues ?? []), ...s.scenario.locations.filter((l) => l.id !== s.location).flatMap((l) => (l.clues ?? []).filter((c) => here.has(c.npc)))].filter((c) => findable(s, c));
};

/** 始まりの場所で、調べれば判定なしで分かったこと。PCの体や持ち物のことが多いので、分からないまま離れても、あとで気づける。 */
export const cluesCarried = (s) => (s.location === s.scenario.start?.locationId ? [] : (s.scenario.locations.find((l) => l.id === s.scenario.start?.locationId)?.clues ?? []).filter((c) => !c.discover && !c.npc && !c.past && !s.revealedClues.includes(c.id)));

/** よその人が知っている手がかり。話せる人がいれば、その口からも聞ける（見張りが、村長代理の知っている昔話をする）。 */
export const cluesToldOf = (s) => (presentNpcs(s).some((n) => n.def.kind === 'npc') ? s.scenario.locations.flatMap((l) => l.clues ?? []).filter((c) => c.npc && findable(s, c)) : []);

/** 出口と、今通れるかどうか。 */
export function exitsOf(s) {
  return (currentLocation(s).exits ?? []).map((x) => ({ ...x, open: evalCond(x.condition, s.flags) }));
}

/** PCの戦闘に関わる値。 */
export function pcCombat(rules, pc) {
  const d = derivedValues(rules, pc);
  const held = activeGear(rules, pc).filter((x) => WEARABLE.includes(x.def.kind));
  const equipped = held.map((x) => x.def);
  // はめる武器（籠手）は、ほかに武器を持っていないときに使う
  const weapons = equipped.filter((e) => e.kind === 'weapon').sort((a, b) => Number(!!a.worn) - Number(!!b.worn));
  const weapon = weapons[0] ?? rules.equipment.get('unarmed');
  const shield = shieldReady(rules, pc) ? equipped.find((e) => e.kind === 'shield') : null;
  const armor = equipped.filter((e) => e.kind === 'armor');
  const dr = armor.filter((a) => a.location !== 'head').reduce((m, a) => Math.max(m, a.dr), 0) + d.dr;
  const drHead = armor.filter((a) => a.location === 'head').reduce((m, a) => Math.max(m, a.dr), 0) + d.dr;
  const dodgePenalty = [...armor, ...(shield ? [shield] : [])].reduce((s2, a) => s2 + (a.dodgePenalty ?? 0) + strainOf(a, d.st), 0);
  const dodge = d.dodge + dodgePenalty + (shield?.dodgeBonus ?? 0);
  const weaponSkill = weaponValue(rules, pc, weapon, d);
  // 受けは、手にしている近接武器のうち、いちばん受けやすいもので行う。投げる物しか持っていなければ、空いた手（格闘）で受ける
  const parries = (weapons.every((w) => w.skill === 'throwing') ? [...weapons, rules.equipment.get('unarmed')] : weapons).filter((w) => !w.ranged).map((w) => [w, weaponValue(rules, pc, w, d)]).filter(([, v]) => v !== null)
    .map(([w, v]) => Math.floor(v / 2) + 3 + d.parry + chosenParry(rules, pc, w.skill) + (w.parry ?? 0));
  const inHands = held.filter((x) => x.def.kind === 'weapon' && !x.def.ranged && handsOf(x.def) === 1).reduce((n, x) => n + (shield ? 1 : (x.entry.qty ?? 1) - (x.entry.away ?? 0)), 0);
  const twin = inHands > 1 ? ownedEffect(rules, pc, 'twin').reduce((n, x) => n + x.eff.parry, 0) : 0;
  const parry = parries.length ? Math.max(...parries) + twin : null;
  const shieldSkill = shield ? withGear(rules, pc, 'shield', skillValue(rules, pc, 'shield', d)) : null;
  const block = shieldSkill === null ? null : Math.floor(shieldSkill / 2) + 3 + (shield.blockBonus ?? 0) + d.block + strainOf(shield, d.st);
  return { derived: d, weapons, weapon, weaponSkill, dodge, parry, block, dr, drHead };
}

/** 技能値に、持ち物の修正を足したもの。使えない技能なら null のまま。 */
const withGear = (rules, pc, id, value) => (value === null ? null : value + gearBonus(rules, pc, id).value);

/** 武器で攻撃する・受けるときの技能値。力が足りなければ、足りない1ごとに−1。thrown は、近接武器を投げるとき。 */
export function weaponValue(rules, pc, w, d = derivedValues(rules, pc), thrown = false) {
  const id = thrown ? w.throwSkill : w.skill;
  const v = withGear(rules, pc, id, skillValue(rules, pc, id, d));
  // 投げるときも、その武器そのものの当てやすさ（魔法の武器・名工の武器の+1）は効く
  const own = thrown ? overAuto(rules, pc, id, Math.max(0, ...(w.bonus ?? []).filter((b) => b.skill === w.skill).map((b) => b.value))) : 0;
  return v === null ? null : v + own + strainOf(w, d.st);
}

/** 冒険中の判定に使う値：技能値（か能力値）に、持ち物の修正を足したもの。使えない技能なら null。 */
export function playValue(rules, pc, id) {
  return baseValue(rules, pc, id);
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

/** 状況依存の特徴と、場面によって効く持ち物の一覧（AIに渡す用）。持ち物には gear（品のid）が付く。 */
export function situationalTraits(rules, pc) {
  return [...ownedWithEffect(rules, pc, 'situational').map(({ key, def, entry, eff }) => ({ id: key, name: def.name, value: effectAmount(eff, entry, def), applies: eff.applies, ...(eff.against ? { against: eff.against } : {}), ...(eff.pc ? { versusPc: eff.pc.value } : {}) })), ...gearSituations(rules, pc)];
}
export function urgeTraits(rules, pc) {
  return ownedWithEffect(rules, pc, 'urge').map(({ key, def, entry, eff }) => ({ id: key, name: def.name, check: eff.check, modifier: effectAmount(eff, entry, def), when: eff.when, ...(eff.onFail ? { onFail: eff.onFail } : {}) }));
}

/** 判定に使える技能か能力値か。使えなければ理由を返す。 */
function usableSkill(rules, pc, id) {
  if (ATTR_IDS.includes(id)) return { ok: true };
  const def = skillDef(rules, pc, id);
  if (!def) return { ok: false, why: `技能 "${id}" は存在しない` };
  if (skillValue(rules, pc, id) === null) return { ok: false, why: `${def.name}は習得していないので使えない` };
  return { ok: true };
}

/** その欠点の衝動を、前の行動で試したばかりか。 */
export const urgedLately = (s, pc, id) => !!pc.state.urged?.[id] && (s.turns ?? 0) - pc.state.urged[id] < (isParty(s) ? s.members.length : 1);

/**
 * AIの裁定を検証・正規化する。problems があれば差し戻す（1回まで）。
 * 範囲外の修正値は切り詰め、持っていない特徴は捨てる（problems には入れない）。
 */
export function sanitizeAdjudication(rules, s, raw, { rolled = false, tally: made0, lenient } = {}) {
  if (s.clash || !raw || typeof raw !== 'object') return inspect(rules, s, raw, rolled);
  // 用意のない場所や人が出てくるなら、足したあとの状態で点検する
  const { made, raw: fixed, problems } = improvise(s, raw, { rolled, canGo: (id) => exitsOf(s).some((x) => x.to === id && x.open), tally: made0, lenient });
  if (problems.length) return { adj: null, problems };
  const view = made ? install(structuredClone(s), made) : s;
  const out = inspect(rules, view, named(view, fixed), rolled);
  if (made && out.adj) out.adj.made = made;
  return out;
}

function inspect(rules, s, raw, rolled) {
  const problems = [];
  const pc = s.pc;
  const j = rules.core.judging;
  const kind = KINDS.includes(raw?.kind) ? raw.kind : null;
  if (!kind) return { adj: null, problems: [`kind "${raw?.kind}" は使えない`] };
  const adj = { kind, summary: String(raw.summary ?? '').slice(0, 120) };
  const clampMod = (m) => Math.max(j.situationalModifierMin, Math.min(j.situationalModifierMax, Math.round(Number(m) || 0)));
  const sit = new Map(situationalTraits(rules, pc).map((t) => [t.id, t]));
  const urges = new Map(urgeTraits(rules, pc).map((t) => [t.id, t]));
  // id のほか、名前で返ってきたものも受ける
  const known = (map, x) => { const q = String(x?.trait ?? x?.id ?? x).replace(/[「」]/g, ''); return map.has(q) ? q : [...map.values()].find((t) => t.name === q)?.id; };
  const pick = (map, list) => [...new Set((Array.isArray(list) ? list : list ? [list] : []).map((x) => known(map, x)).filter(Boolean))];
  // 衝動を試すのは1回に1つ。前の行動で同じ欠点を試したばかりなら、続けては試さない（同じ場面で、何度も手が止まらないように）
  adj.urges = pick(urges, raw.urges).filter((id) => !urgedLately(s, pc, id)).slice(0, 1);
  adj.visibility = raw.visibility === 'actor' ? 'actor' : 'all';
  // 当てはまる特徴と持ち物。持ち物は、いちばん良い1つだけが効く（不利になるものは全部）
  const applied = (list, from = sit) => {
    const got = pick(from, list);
    const best = got.filter((id) => from.get(id).gear && from.get(id).value > 0).sort((a, b) => from.get(b).value - from.get(a).value)[0];
    return got.filter((id) => !from.get(id).gear || from.get(id).value < 0 || id === best);
  };
  // 添える指定（守り・狙い・持ち替え・手当て・呪いを解く）は、外側に書かれていても、種類ごとの欄の中に書かれていても受ける
  const inner = raw[{ contest: 'check', use_item: 'item' }[kind] ?? kind];
  const said = (key) => raw[key] ?? (inner && typeof inner === 'object' ? inner[key] : undefined);
  const danger = hasHostile(s) || !!s.clash;
  const present = new Map(presentNpcs(s).map((n) => [n.id, n]));
  const mates = isParty(s) ? new Map(partyOf(s).map((x) => [x.id, x.pc])) : new Map();
  const foes = clashFoes(s);
  const here = (id) => present.has(id) || foes.has(id);
  const notHere = (id) => (!mates.has(id) ? 'はこの場にいない'
    : s.clash ? 'には、いま手を出せない（自分自身か、倒れているか、身を引いている）'
      : pvpHere(s) ? 'は倒れているので、手を出せない' : 'はPCなので選べない。この場所では、PC同士で争えない');
  // 争ってよい場所で相手のPCに手を出そうとした：対決を始めてから、封をして出してもらう
  if (!s.clash && pvpHere(s)) {
    const aim = { attack: raw.attack?.target, contest: raw.check?.opponent?.npc, spell: ['attack', 'hold'].includes(raw.spell?.form) ? raw.spell?.target : null, power: raw.power?.target }[kind];
    if (mates.has(aim) && aim !== s.actor && standing(mates.get(aim)) && !(kind === 'power' && offersPact(rules, pc, raw.power?.id))) return { adj: { ...adj, kind: 'clash', target: aim }, problems: [] };
  }
  if (s.clash) adj.visibility = 'all';
  const other = kind === 'no_roll' && isParty(s) && !s.clash && raw.onPc ? partyOf(s).find((x) => x.pc !== pc && standing(x.pc) && [x.id, x.pc.name].includes(raw.onPc)) : null; // 倒れている相手に、返事をする番は来ない
  if (other) Object.assign(adj, { onPc: other.id, visibility: 'all' }); // ほかのPCの物を取ろうとするなど。どうなるかは、相手の番で決まるので、相手にも見える
  if (raw.breaksPact && pcPacts(s).length) adj.breaksPact = true;
  if (!s.clash && ROLLED.includes(kind)) {
    const cost = typeof raw.anyway === 'string' ? raw.anyway.replace(/【GMのみ】/g, '').trim().slice(0, 60) : ''; // 失敗しても先へは進み、代わりにこれを失う
    if (cost && ['check', 'contest'].includes(kind)) adj.anyway = cost;
    // 捕まっている人が抜け出す・仲間を助け出す判定
    const want = [raw.frees ?? []].flat();
    const who = partyOf(s).filter((x) => x.pc.state.held && want.some((q) => (q === true ? x.pc === pc : [x.id, x.pc.name].includes(q)))).map((x) => x.id);
    if (who.length) adj.frees = who;
  }
  const spent = pick(new Map(gmUses(rules, pc).filter((x) => x.left > 0).map((x) => [x.id, x])), raw.used);
  if (spent.length) adj.used = spent;
  if (raw.satisfies === true && ownedEffect(rules, pc, 'craving').length) adj.satisfies = true;
  /** 薬や手当てを向ける相手。{ who: PCのid（本人なら self） } か { npc } か { why } */
  const careFor = (x) => {
    const q = String(x ?? 'self');
    if (mates.has(q)) return { who: q };
    if (['self', 'pc', 'me', '自分', '本人', pc.name, s.actor].includes(q)) return { who: 'self' };
    const mate = [...mates].find(([, m]) => m.name === q);
    if (mate) return { who: mate[0] };
    const npc = present.has(q) ? q : [...present.values()].find((n) => n.def.name === q)?.id;
    if (npc) return { npc };
    const fallen = s.scenario.npcs.find((n) => [n.id, n.name].includes(q) && s.npcs[n.id]?.status === 'defeated' && s.npcs[n.id].location === s.location);
    return { why: fallen ? `「${fallen.name}」は倒れていて、数値では治せない（no_roll か、相手を書かない check にして、描写で扱う）` : `「${q}」はこの場にいない` };
  };

  if (kind === 'check' || kind === 'contest') {
    const c = raw.check ?? {};
    const u = usableSkill(rules, pc, String(c.skill));
    if (!u.ok) problems.push(u.why);
    adj.check = {
      skill: String(c.skill),
      modifier: clampMod(c.modifier),
      modifierReason: String(c.modifierReason ?? '').slice(0, 120),
      appliedTraits: applied(c.appliedTraits),
      clue: null,
    };
    const care = kind === 'check' && said('patient') ? rules.core.treatment?.[adj.check.skill] : null;
    if (care) {
      const { who, npc, why } = careFor(said('patient'));
      const to = who ? (who === 'self' ? pc : mates.get(who)) : null;
      const cared = to ? to.state.cared : s.npcs[npc]?.cared;
      if (why) problems.push(`手当てする相手${why}`);
      else if (danger) problems.push('戦いの最中は、落ち着いて手当てできない');
      else if (to?.state.conditions?.includes('dead')) problems.push(`${to.name}は、もう息をしていない`);
      else if (cared?.[adj.check.skill]) problems.push(`${care.once === 'night' ? '医術での治療は、一晩休むまで、もう効かない' : 'いまの傷の手当ては、もう済んでいる'}`);
      else adj.check.patient = who ?? npc;
    }
    if (c.clue && [...cluesHere(s), ...cluesToldOf(s)].some((x) => x.id === c.clue) && (!s.revealedClues.includes(c.clue) || (ownersOf(s, c.clue).length && !ownersOf(s, c.clue).includes(s.actor)))) adj.check.clue = String(c.clue);
    const stake = Math.min(stakeMax(pc), Math.round(Number(c.stake)) || 0);
    if (stake > 0 && !s.clash) adj.check.stake = stake;
    if (kind === 'contest') {
      const opp = c.opponent ?? {};
      if (!here(opp.npc)) problems.push(`対抗する相手 "${opp.npc}" ${notHere(opp.npc)}`);
      adj.check.opponent = { npc: String(opp.npc), skill: String(opp.skill ?? 'will') };
      if (present.get(opp.npc)?.rt.attitude === 'hostile' && NPC_AIMS.includes(c.aim)) adj.check.aim = c.aim;
      if (foes.has(opp.npc)) {
        const his = applied(opp.appliedTraits, new Map(situationalTraits(rules, foes.get(opp.npc)).filter((t) => !t.expend).map((t) => [t.id, t]))); // 使い切りの品は、本人が使うと決めたときだけ減らす
        if (his.length) adj.check.opponent.appliedTraits = his;
        sanitizeAim(rules, c, foes.get(opp.npc), adj.check);
        if (c.appraise && ownedEffect(rules, pc, 'appraise').length) adj.check.appraise = true;
      }
    }
  } else if (kind === 'attack') {
    const a = raw.attack ?? {};
    if (!here(a.target)) problems.push(`攻撃対象 "${a.target}" ${notHere(a.target)}`);
    const prof = pcCombat(rules, pc);
    const want = findGear(rules, a.weapon);
    const own = want?.kind === 'weapon' ? rowOf(pc, want.id) : null;
    if (s.clash && want?.kind === 'weapon' && want.id !== 'unarmed' && !own) problems.push(`${want.name}は、もう手元にない`);
    const weapon = own || want?.id === 'unarmed' ? want : prof.weapon;
    const entry = own ?? rowOf(pc, weapon.id);
    const thrown = !!a.thrown && !!weapon.throwSkill;
    if (skillValue(rules, pc, thrown ? weapon.throwSkill : weapon.skill) === null) problems.push(`${weapon.name}を扱う技能（${skillDef(rules, pc, weapon.skill)?.name}）を持っていない`);
    if (entry && (entry.away ?? 0) >= (entry.qty ?? 1)) problems.push(`投げた${weapon.name}は、まだ手元にない（拾うか、ほかの武器を使う）`);
    if (weapon.reload && (pc.state.loading?.[weapon.id] ?? 0) > s.round) problems.push(`${weapon.name}は、まだ装填が終わっていない（今回は装填するか、ほかの武器を使う）`);
    const draw = !!entry && !entry.equipped && !thrown && !weapon.expend;
    const stuck = draw ? wear(rules, { equipment: structuredClone(pc.equipment) }, weapon.id) : null;
    if (stuck) problems.push(stuck);
    const locs = rules.core.combat.hitLocations.map((h) => h.id);
    adj.attack = {
      target: String(a.target),
      weapon: weapon.id,
      ...(thrown ? { thrown } : {}),
      ...(draw ? { draw, slow: danger && !(pc.skills?.fast_draw > 0) } : {}),
      appliedTraits: applied(a.appliedTraits),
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
    if (sc.perSession && usesLeft(pc, `scale:${scale}`, { uses: sc.perSession }) === 0) problems.push(`${sc.name}の魔法は、1つの冒険で${sc.perSession}回しか使えない`);
    let form = ['attack', 'heal', 'hold', 'support', 'other'].includes(sp.form) ? sp.form : 'other';
    if (form === 'other' && foes.has(sp.target)) form = 'hold'; // 対決の相手に向けた魔法は、必ず抵抗と承認を通す
    const cure = ['heal', 'support'].includes(form) ? careFor(sp.target || 'self') : {};
    if (cure.why) problems.push(`魔法をかける相手${cure.why}`);
    if (cure.npc && form === 'support') form = 'other'; // NPCを助ける魔法は、数値を足さずに描写で扱う
    if (['attack', 'hold'].includes(form) && !here(sp.target)) problems.push(`魔法の対象 "${sp.target}" ${notHere(sp.target)}`);
    adj.spell = {
      school, scale, form, area: !!sp.area,
      appliedTraits: applied(sp.appliedTraits),
      target: ['heal', 'support'].includes(form) ? cure.who ?? cure.npc ?? 'self' : String(sp.target ?? ''),
      resist: ['dodge', 'will', 'ht', 'none'].includes(sp.resist) ? sp.resist : form === 'hold' ? 'will' : 'dodge',
      ...(form === 'support' ? { boost: rules.core.magic.supportStats.includes(sp.boost) ? sp.boost : 'roll' } : {}),
      modifier: clampMod(sp.modifier),
      modifierReason: String(sp.modifierReason ?? '').slice(0, 120),
    };
    if (adj.spell.resist === 'none' && (form === 'hold' || foes.has(adj.spell.target))) adj.spell.resist = form === 'hold' ? 'will' : 'dodge'; // 縛る魔法と、相手がPCの魔法には、必ず抵抗できる
  } else if (kind === 'move') {
    if (s.clash) problems.push('対決の最中は、一行で場所を移れない。この争いから離れるなら、contest に "aim":"escape" を付ける');
    const ex = exitsOf(s).find((x) => x.to === raw.move?.to);
    if (!ex) problems.push(`出口 "${raw.move?.to}" はここにない（to には「1回の移動で行ける所」のidを書く。道のつながっていない所なら、判定のある段のあとに via を添える。用意のない所なら "new" と place）`);
    else if (!ex.open) problems.push(`出口「${ex.label}」はまだ通れない`);
    const bound = partyOf(s).filter((x) => x.pc.state.held);
    const own = bound.some((x) => x.pc === pc || s.loosed); // loosed は、手前の段で自由になるはずの人（段の下書きだけに付く）
    if (bound.length) problems.push(`${bound.length > 1 ? `${bound.map((x) => x.pc.name || '名前なし').join('と')}が捕まっている` : `${own ? '' : `${bound[0].pc.name || '名前なし'}が、`}${bound[0].pc.state.held}`}ので、動けない。先に、${own ? '抜け出す' : '助け出す'}判定のある段を置き、その段に "frees":${s.loosed || bound.length > 1 ? JSON.stringify([...(s.loosed ?? []), ...bound.map((x) => x.id)]) : own ? 'true' : `"${bound[0].id}"`} を付ける`);
    const folk = (list) => [...new Set([list ?? []].flat().map((q) => personOf(s, q)?.id))].filter((id) => present.has(id) && (present.get(id).rt.attitude !== 'hostile' || present.get(id).rt.caught)).slice(0, 6); // 敵は、動きを止めたばかりなら、縛って連れて行ける
    const [along, behind] = [folk(raw.move?.with), folk(raw.move?.without)];
    adj.move = { to: String(raw.move?.to), ...(along.length ? { with: along } : {}), ...(behind.length ? { without: behind } : {}) };
  } else if (kind === 'rest') {
    adj.rest = { kind: raw.rest?.kind === 'night' ? 'night' : 'short' };
    if (s.clash) problems.push('対決の最中は休めない');
  } else if (kind === 'use_item') {
    const def = findGear(rules, raw.item?.id);
    const id = def?.id ?? String(raw.item?.id);
    const has = (pc.equipment ?? []).find((e) => e.id === id && (e.qty ?? 1) > 0);
    const { who, npc, why } = careFor(raw.item?.target);
    if (!has) problems.push(`「${def?.name ?? id}」を持っていない`);
    else if (!def?.effect) problems.push((def?.bonus ?? []).some((b) => b.when) ? `${def.name}は、合う判定に添えて使う品（kind を check などにして、appliedTraits に ${id} を入れる）` : `${def?.name ?? s.scenario.items?.find((x) => x.id === id)?.name ?? id}を使っても、数値の上では何も起きない（no_roll などで扱う）`);
    else if (def.uses && usesLeft(pc, `gear:${id}`, def) === 0) problems.push(`${def.name}は、この冒険ではもう使えない`);
    else if (why) problems.push(`${def.name}を使う相手${why}`);
    adj.item = { id, ...(who && who !== 'self' ? { target: who } : npc ? { npc } : {}) };
  } else if (kind === 'trade') {
    adj.trade = sanitizeTrade(rules, s, raw.trade ?? {}, problems);
    if (danger) problems.push('敵がいる間は、売り買いできない');
  } else if (kind === 'power') {
    adj.power = sanitizePower(rules, s, raw.power ?? {}, clampMod, problems);
  } else if (kind === 'ooc') {
    adj.question = String(raw.question ?? '').slice(0, 300);
  } else if (kind === 'refuse') {
    adj.reason = String(raw.reason ?? '').slice(0, 300);
  }
  // うまくいけば変わるフラグ。もう立っているものは入れない。出来事で変わるはずのものは、用意と違うやり方（how）が書いてあり、判定に成功したときだけ、1つまで
  const sets = [];
  const arrive = new Set((s.scenario.events ?? []).filter((ev) => ev.trigger?.type === 'enterLocation').flatMap((ev) => (ev.effects ?? []).map((e) => e.setFlag).filter(Boolean))); // 着いたこと自体を表すものは、実際に着いたときだけ
  for (const x of s.clash || ['ooc', 'refuse', 'rest'].includes(kind) ? [] : [raw.sets].flat()) {
    const id = x?.setFlag ?? x?.flag ?? x;
    const f = (s.scenario.flags ?? []).find((y) => y.id === id && (y.type ?? 'boolean') === 'boolean');
    if (!f || s.flags[id] || sets.includes(id)) continue;
    const how = String(x?.how ?? raw.ways?.[id] ?? '').slice(0, 120);
    if (f.eventOnly && (adj.ways || !how || arrive.has(id) || !(rolled || ROLLED.includes(kind)))) continue;
    if (f.eventOnly) adj.ways = { [id]: how };
    sets.push(id);
  }
  if (sets.length) adj.sets = sets;
  if (kind === 'no_roll' && ['defend', 'aim'].includes(said('stance'))) adj.stance = said('stance');
  if (kind === 'no_roll' && said('equip')) adj.equip = sanitizeEquip(rules, pc, said('equip'), danger, problems);
  const lift = said('lift');
  if (lift) {
    const q = String(lift.trait ?? lift.id ?? lift);
    const all = partyOf(s).flatMap((x) => cursesOf(rules, x.pc).map((c) => ({ ...c, who: x.id, pc: x.pc, named: [c.entry.id, c.item.id, c.item.name].includes(q) })));
    const fit = all.filter((x) => x.named).sort((a, b) => Number(b.who === lift.who) - Number(a.who === lift.who) || Number(b.pc === pc) - Number(a.pc === pc))[0] ?? (all.length === 1 ? all[0] : null);
    if (!fit) problems.push(all.length ? `解こうとしている呪い "${q}" が分からない（lift に書けるのは ${all.map((x) => x.entry.id).join('、')}）` : '呪われた品を持つ者は、ここにいない（lift は書かない）');
    else if (!['check', 'spell'].includes(kind)) problems.push('呪いを解こうとする行動は、判定（check）か魔法（spell）で扱う');
    else if (danger) problems.push('戦いの最中は、呪いを解こうとしても集中できない');
    else if (fit.pc.state.liftTried) problems.push('呪いを解く試みは、一晩休むまで、もう一度はできない');
    else adj.lift = { trait: fit.entry.id, ...(fit.pc !== pc ? { who: fit.who } : {}) };
  }
  if (BOOSTABLE.includes(kind) && raw.power?.id) {
    const p = powersOf(rules, pc).find((x) => x.id === raw.power.id);
    if (!p) problems.push(`転生技能 "${raw.power.id}" は持っていないか、自分の意思で使うものではない`);
    else if (p.eff.mode !== 'boost') problems.push(`「${p.name}」は kind を power にして使う`);
    else if (s.clash && !pcUsesLeft(pc, p.id, p.eff)) problems.push(`「${p.name}」は、PC同士の戦いではもう使えない`);
    else {
      const extra = adj.spell ? rules.core.magic.scales.find((x) => x.id === adj.spell.scale).mp : 0;
      const why = whyNot(pc, p, extra, s.world);
      if (why) problems.push(why); else adj.power = { id: p.id };
    }
  }
  return { adj, problems };
}

/** 売り買いの検証。値段はデータのとおりで、GMが動かせるのは値切り・足もとを見られた分（0.8〜1.5倍）だけ。売値は半額。 */
function sanitizeTrade(rules, s, raw, problems) {
  const { pc } = s;
  const rate = Math.max(0.8, Math.min(1.5, Number(raw.rate) || 1));
  /** 同じ品の行は1つにまとめる（分けて書かれた分だけ、持っていない品まで売れてしまうため）。 */
  const lines = (list, check) => {
    const sums = new Map();
    for (const x of (Array.isArray(list) ? list : []).slice(0, 12)) {
      const q = typeof x === 'object' && x ? x.id ?? x.name : x;
      const def = findGear(rules, q);
      if (!def || !isGoods({ ...def, foreign: false })) { problems.push(`「${def?.name ?? String(q ?? '').slice(0, 30)}」は、店で売り買いできる品ではない`); continue; }
      sums.set(def, Math.min(50, (sums.get(def) ?? 0) + Math.max(1, Math.round(Number(x?.qty) || 1))));
    }
    return [...sums].map(([def, qty]) => check(def, qty)).filter(Boolean);
  };
  const buy = lines(raw.buy, (def, qty) => {
    if (!isGoods(def)) { problems.push(`「${def.name}」は、この世界の店では売っていない`); return null; }
    return { id: def.id, qty, price: Math.ceil(Math.round(def.price * rate * 1000) / 1000) }; // 小数の誤差で1枚高くならないように丸めてから切り上げる
  });
  const sell = lines(raw.sell, (def, qty) => {
    const have = inHand(pc, def.id, true);
    if (have < qty) { problems.push(have ? `${def.name}は${have}つしか持っていない` : `売れる${def.name}を持っていない`); return null; }
    return { id: def.id, qty, price: sellPrice(def) };
  });
  const sum = (l) => l.reduce((n, x) => n + x.price * x.qty, 0);
  if (!buy.length && !sell.length && !problems.length) problems.push('何を売り買いするのか分からない');
  if (sum(buy) > (pc.money ?? 0) + sum(sell)) problems.push(`お金が足りない（代金 ${coins(s.world, sum(buy))}、手持ち ${coins(s.world, (pc.money ?? 0) + sum(sell))}）`);
  return { buy, sell, rate, reason: String(raw.rateReason ?? '').slice(0, 120) };
}

/** 身に着ける・外す・拾うの検証。 */
function sanitizeEquip(rules, pc, raw, danger, problems) {
  const trial = { equipment: structuredClone(pc.equipment ?? []) };
  const ids = (list) => [...new Set((Array.isArray(list) ? list : [list]).filter(Boolean).map((q) => findGear(rules, q)?.id))].filter((id) => trial.equipment.some((e) => e.id === id) && WEARABLE.includes(rules.equipment.get(id).kind));
  const out = { on: ids(raw.on), off: ids(raw.off) };
  for (const [list, act] of [[out.off, takeOff], [out.on, wear]]) {
    for (const id of list) {
      const def = rules.equipment.get(id);
      const why = danger && def.kind === 'armor' && def.location !== 'head' ? '戦いの最中に、鎧は着替えられない' : act(rules, trial, id);
      if (why) problems.push(why);
    }
  }
  return out;
}

const AIMS = ['none', 'hinder', 'stop', 'take', 'escape'];
/** NPCとの対抗判定で狙えること：ひるませる・動きを止める・注意を自分に向けさせる。 */
export const NPC_AIMS = ['hinder', 'stop', 'draw'];
/** PCとの対抗判定で、勝ったら何が起きるか。奪えるのは、相手が持っていて、身に着けていない物かお金だけ。 */
function sanitizeAim(rules, raw, foe, out) {
  out.aim = AIMS.includes(raw.aim) ? raw.aim : 'none';
  if (out.aim !== 'take') return;
  const t = raw.take ?? {};
  const item = (foe.equipment ?? []).find((e) => e.id === t.item && !e.equipped && (e.qty ?? 1) > 0 && !rules.equipment.get(e.id)?.signature);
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
  const why = whyNot(pc, p, 0, s.world);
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
    const def = findGear(rules, raw.item);
    if (isGoods(def) && def.price <= create.maxPrice) out.item = def.id;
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

/** 判定を1つ振る。show は、画面がサイコロの札を読みやすく出すための控えで、解決にもAIへの文にも使わない（rollBy・rollOf）。 */
function roll(rules, label, effective, rng, show = null) {
  const r = check(effective, rules.core.check, rng);
  return { label, effective, dice: r.dice, total: r.total, margin: r.margin, success: r.success, critical: r.critical, ...(show ? { show: shown(show, effective) } : {}) };
}

/** 控えの目標値の内訳から、0の修正を除く。足しても目標値に合わなければ、内訳ごと出さない。 */
function shown({ base, mods = [], ...show }, effective) {
  const list = mods.filter((m) => m?.v);
  return list.length && base + list.reduce((n, m) => n + m.v, 0) === effective ? { ...show, base, mods: list } : show;
}
/** PCが振った判定の控え。tag は判定の種類、what は札に出す名前、base と mods [{ n: 訳, v: 値 }] は目標値の内訳。 */
const rollBy = (s, pc, tag, what, base = null, mods = []) => ({ side: 'pc', ...(isParty(s) ? { by: pc.name || '名前なし' } : {}), tag, what, base, mods });
/** 習っていない技能を、元になる能力だけで試しているなら、控えに付ける印。武器マスターなどで腕前が決まっている分と、借りた技能には付けない。 */
const untaught = (rules, pc, id) => {
  const def = skillDef(rules, pc, id);
  const floor = () => ownedEffect(rules, pc, 'skillFloor').some(({ eff }) => eff.tags.some((t) => def.tags?.includes(t)));
  return def && !(pc.skills?.[id] > 0) && pc.state.borrowed?.skill !== id && !floor() ? { raw: true } : {};
};
/** PCでない者が振った判定の控え。値の内訳は、遊ぶ人が知らないことなので持たせない。 */
const rollOf = (s, id, tag, what) => ({ side: s.npcs[id].tamed ? 'pet' : s.npcs[id].attitude === 'hostile' ? 'foe' : 'npc', by: npcDef(s, id).name, tag, what });

/** 当てはまる特徴と持ち物の修正 [{ n: 名前, v: 値 }]。持ち物は、その技能に自動で付いている分を超えたところだけ足す（いちばん良い1つだけが効く）。 */
function traitMods(rules, pc, ids, skill, versusPc = false) {
  const sit = new Map(situationalTraits(rules, pc).map((t) => [t.id, t]));
  return ids.map((id) => sit.get(id)).filter(Boolean)
    .map((t) => ({ n: t.name, v: t.gear ? overAuto(rules, pc, skill, t.value) : (versusPc ? t.versusPc : null) ?? t.value }));
}
const total = (mods) => mods.reduce((n, m) => n + m.v, 0);
/** 当てはまる特徴と持ち物の修正の合計。 */
const traitBonus = (...args) => total(traitMods(...args));

/**
 * この行動で動いた品とお金を控える（s.touched）。直後の描写がもう一度同じ増減を提案しても、二重には効かせないため。
 * by は、お金の動いた訳（bet 賭けや元手、sell 売った、buy 買った、gain そのほかの受け取り、lose そのほかの支払い）。
 * 描写の効果を適用し終えたら消える（applyNarrationEffects）。
 */
function touch(s, pc, { item = null, by = null }) {
  const k = pcId(s, pc) ?? 'pc';
  const was = s.touched?.[k] ?? { items: [], cash: [] };
  s.touched = { ...(s.touched ?? {}), [k]: { items: item ? [...new Set([...was.items, item])] : was.items, cash: by ? [...new Set([...was.cash, by])] : was.cash } };
}

/** 投げた武器を拾い、結果に書く。 */
function gather(rules, s, pc, res) {
  for (const id of pickUp(rules, pc)) {
    touch(s, pc, { item: id });
    res.notes.push(`${subject(s, pc)}投げた${rules.equipment.get(id).name}を拾った`);
  }
}

/** 上限が下がっていれば、HPとMPをそろえる（持ち替え・失くした品・解けた呪いのあと）。 */
function trim(rules, s) {
  for (const { pc } of partyOf(s)) {
    const d = derivedValues(rules, pc);
    Object.assign(pc.state, { hp: Math.min(pc.state.hp, d.hp), mp: Math.min(pc.state.mp, d.mp) });
  }
}

/** 使った品の知らせ。 */
const usedLine = (pc, def) => { const left = inHand(pc, def.id); return `${def.name}を使った${left ? `（残り${left}）` : '（なくなった）'}`; };

function baseValue(rules, pc, id) {
  if (ATTR_IDS.includes(id)) return derivedValues(rules, pc)[id];
  return withGear(rules, pc, id, skillValue(rules, pc, id));
}

/** NPCを相手にした人づきあいの判定に足す、反応の修正（容姿・カリスマ・名声・悪名など）。 */
function reactionTo(rules, pc, id) {
  return skillDef(rules, pc, id)?.charm ? derivedValues(rules, pc).reaction : 0;
}

const signed = (n) => (n > 0 ? `+${n}` : `−${Math.abs(n)}`);
const fighting = (s) => hasHostile(s) || !!s.clash;

/** 判定の名前に添える、持ち物の修正（「登攀判定（ロープ+1）」）。 */
function gearNote(rules, pc, id) {
  const { parts } = gearBonus(rules, pc, id);
  return parts.length ? `（${parts.map((p) => `${p.name}${signed(p.value)}`).join('、')}）` : '';
}

/** 使い切りの品を使ったら、1つ減らす。ほかの品で足りていて、添えても数値が上がらなかったときは減らさない。 */
function useUp(rules, s, ids, skill, res) {
  const { pc } = s;
  const sit = new Map(gearSituations(rules, pc).map((t) => [t.id, t]));
  for (const id of ids) {
    const t = sit.get(id);
    if (!t?.expend) continue;
    if (t.value > 0 && !overAuto(rules, pc, skill, t.value)) { res.notes.push(`${t.name}は、ほかの品で足りたので使わなかった`); continue; }
    spend(pc, t.gear);
    touch(s, pc, { item: t.gear });
    res.notes.push(usedLine(pc, rules.equipment.get(t.gear)));
  }
}

function npcValue(rules, s, npcId, what) {
  const def = npcDef(s, npcId);
  if (def.statblock) {
    const sb = def.statblock;
    if (what in (sb.skills ?? {})) return sb.skills[what];
    if (['will', 'per', 'dodge'].includes(what)) return sb[what] + (what === 'dodge' && s.npcs[npcId]?.crippled ? rules.core.combat.crippled.dodge : 0);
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

function damagePc(rules, s, pc, raw, location, res, { ignoreDr = false, pierce = 0, glancing = false } = {}) {
  const prof = pcCombat(rules, pc);
  const dr = ignoreDr ? 0 : Math.max(0, (location === 'head' ? prof.drHead : prof.dr) - pierce);
  const mult = glancing ? 1 : rules.core.combat.hitLocations.find((h) => h.id === location)?.damageMultiplier ?? 1;
  const dmg = Math.max(0, Math.floor(Math.max(0, raw - dr) * mult));
  pc.state.hp -= dmg;
  if (dmg) freshWound(rules, pc.state);
  res.hpChanges.push({ ...hpOf(s, pc), delta: -dmg, raw, dr });
  return dmg;
}

/** 新しい傷を負ったら、応急手当をまた受けられる。body は PCの state か、NPCの状態。 */
function freshWound(rules, body) {
  for (const [id, t] of Object.entries(rules.core.treatment ?? {})) if (t.once === 'wound' && body.cared?.[id]) body.cared = { ...body.cared, [id]: false };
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
    const r = roll(rules, `${whose(s, pc)}死亡判定（体力）`, ht + checkBonus(rules, pc, 'survive'), rng, rollBy(s, pc, 'survive', '命をつなぐ（体力）', ht, [{ n: '特徴', v: checkBonus(rules, pc, 'survive') }]));
    res.rolls.push(r);
    if (!r.success) { fall('dead'); return; }
  }
  const r = roll(rules, `${whose(s, pc)}意識判定（体力）`, ht + checkBonus(rules, pc, 'awake'), rng, rollBy(s, pc, 'awake', '気を保つ（体力）', ht, [{ n: '特徴', v: checkBonus(rules, pc, 'awake') }]));
  res.rolls.push(r);
  if (!r.success) fall('unconscious');
}

function damageNpc(rules, s, npcId, raw, location, res, { ignoreDr = false, pierce = 0 } = {}) {
  const def = npcDef(s, npcId);
  const rt = s.npcs[npcId];
  const dr = ignoreDr ? 0 : Math.max(0, (def.statblock?.dr ?? 0) - pierce);
  const mult = rules.core.combat.hitLocations.find((h) => h.id === location)?.damageMultiplier ?? 1;
  const dmg = Math.max(0, Math.floor(Math.max(0, raw - dr) * mult));
  rt.hp -= dmg;
  if (dmg) freshWound(rules, rt);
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
  if (pc.state.stance?.open) {
    res.notes.push(`${subject(s, pc)}全力で攻めた直後で、防げなかった`);
    return { success: false, margin: 0 };
  }
  const prof = pcCombat(rules, pc);
  const options = [['回避', prof.dodge]];
  if (!ranged && !dodgeOnly && prof.parry !== null) options.push(['受け', prof.parry]);
  if (!dodgeOnly && prof.block !== null) options.push(['盾防御', prof.block]);
  const [label, value] = options.sort((a, b) => b[1] - a[1])[0];
  const stance = pc.state.stance?.defense ?? 0;
  const tag = { 回避: 'dodge', 受け: 'parry', 盾防御: 'block' }[label];
  let r = roll(rules, `${whose(s, pc)}防御（${label}）`, value + stance + modifier, rng, rollBy(s, pc, tag, label, value, [{ n: '守りの構え', v: stance }, { n: '力', v: modifier }]));
  res.rolls.push(r);
  if (!r.success) {
    const re = ownedEffect(rules, pc, 'reroll').find((x) => x.eff.scope === 'defense' && usesLeft(pc, x.def.id, x.eff) > 0);
    if (re) {
      markUsed(pc, re.def.id);
      const again = roll(rules, `${subject(s, pc)}${re.def.name}で防御を振り直し`, r.effective, rng, rollBy(s, pc, tag, `${re.def.name}で振り直し`));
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

/** PCがPCを傷つける。 */
function woundPc(rules, s, id, raw, location, res, rng, opts) {
  const pc = s.pcs[id];
  const dmg = damagePc(rules, s, pc, raw, location, res, opts);
  ache(rules, s, pc, dmg, res, rng);
  if (location === 'limb' && dmg > derivedValues(rules, pc).hp / 3 && pc.state.hp > 0) {
    addMark(pc, { name: '傷めた手足', until: 'night', mods: { roll: rules.core.combat.crippled.roll } });
    res.notes.push(`${subject(s, pc)}手足を傷めた（一晩たつまで、行動の判定に${signed(rules.core.combat.crippled.roll)}）`);
  }
  pcConsciousness(rules, s, pc, res, rng, s.actor);
  return dmg;
}

/**
 * 傷の痛みと、大けがの朦朧。どちらも次の行動の判定が不利になる（重ならず、重いほうだけ）。朦朧としたら true。
 * 痛みは受けたダメージ分（最大−3）、朦朧は体力の判定に失敗したとき−4。
 */
function ache(rules, s, pc, dmg, res, rng) {
  if (!dmg || pc.state.hp <= 0) return false;
  const c = rules.core.combat;
  const { hp: max, ht } = derivedValues(rules, pc);
  let value = -Math.max(0, Math.min(dmg, c.painPenaltyMax) - checkBonus(rules, pc, 'pain'));
  let dazed = false;
  if (dmg > max * c.majorWoundRatio) {
    const r = roll(rules, `${whose(s, pc)}重傷の朦朧判定（体力）`, ht + checkBonus(rules, pc, 'stun'), rng, rollBy(s, pc, 'stun', '大けがに耐える（体力）', ht, [{ n: '特徴', v: checkBonus(rules, pc, 'stun') }]));
    res.rolls.push(r);
    if (!r.success) { value = c.stunPenalty; dazed = true; }
  }
  const was = (pc.state.marks ?? []).filter((m) => ['傷の痛み', '大けがの朦朧'].includes(m.name));
  if (!value || Math.min(0, ...was.map((m) => m.mods.roll)) < value) return dazed;
  pc.state.marks = (pc.state.marks ?? []).filter((m) => !was.includes(m));
  addMark(pc, { name: dazed ? '大けがの朦朧' : '傷の痛み', until: 'next', mods: { roll: value } });
  return dazed;
}

/** NPCを傷つける。痛み・朦朧・傷めた手足は、相手の次の攻撃に効く。 */
function woundNpc(rules, s, id, raw, location, res, rng, opts) {
  const dmg = damageNpc(rules, s, id, raw, location, res, opts);
  const def = npcDef(s, id);
  const rt = s.npcs[id];
  if (!dmg || rt.status !== 'active' || !def.statblock?.attacks?.length) return dmg;
  const c = rules.core.combat;
  const max = npcMaxHp(rules, def);
  rt.pain = Math.max(rt.pain ?? 0, Math.min(dmg, c.painPenaltyMax));
  if (dmg > max * c.majorWoundRatio) {
    const r = roll(rules, `${def.name}の朦朧判定（体力）`, npcValue(rules, s, id, 'ht'), rng, rollOf(s, id, 'stun', '大けがに耐える'));
    res.rolls.push(r);
    if (!r.success) { rt.stunned = Math.max(rt.stunned ?? 0, 1); res.notes.push(`${def.name}は大けがで朦朧としている`); }
  }
  if (location === 'limb' && dmg > max / 3 && !rt.crippled) { rt.crippled = true; res.notes.push(`${def.name}は手足を傷め、動きが鈍った`); }
  return dmg;
}

/** 相手のPCの、次の行動の判定を不利にする。 */
function hinder(s, id, name, value, res) {
  addMark(s.pcs[id], { name, until: 'next', mods: { roll: value } });
  res.notes.push(`${s.pcs[id].name}は、次の行動の判定に${signed(value)}（${name}）`);
}

/** 分身や影、止まった時の中にいるPCには、攻撃が届かないことがある。届かなければその訳を返す。 */
function misled(rules, s, id, { res, rng }) {
  const st = s.pcs[id].state.stance;
  if (!st?.guard) return null;
  if (!st.see) return `${s.pcs[id].name}は${st.guard}のうちにあって、手が届かなかった`;
  const a = roll(rules, `${whose(s, s.pc)}見分け（${ATTR_LABEL(rules, s.pc, st.see.skill)}）`, baseValue(rules, s.pc, st.see.skill), rng, rollBy(s, s.pc, 'see', `見分け（${ATTR_LABEL(rules, s.pc, st.see.skill)}）`));
  res.rolls.push(a);
  if (!st.see.against) return a.success ? null : `${s.pcs[id].name}の${st.guard}を見破れなかった`;
  const b = roll(rules, `${s.pcs[id].name}の${st.guard}（${ATTR_LABEL(rules, s.pc, st.see.against)}）`, pcValue(rules, s.pcs[id], st.see.against), rng, rollBy(s, s.pcs[id], 'oppose', `${st.guard}（${ATTR_LABEL(rules, s.pc, st.see.against)}）`));
  res.rolls.push(b);
  const seen = a.success && (!b.success || a.margin > b.margin);
  b.show.won = !seen;
  return seen ? null : `${s.pcs[id].name}の${st.guard}を見破れなかった`;
}

/** 配下にした魔物の手番。敵対する相手を1体ずつ攻撃する。 */
function allyTurns(rules, s, res, rng) {
  for (const { id, def, rt } of presentNpcs(s).filter((n) => n.rt.tamed)) {
    const atk = def.statblock?.attacks?.[0];
    const foe = presentNpcs(s).find((n) => n.rt.attitude === 'hostile' && !n.rt.tamed);
    if (!atk || !foe) continue;
    const a = roll(rules, `配下の${def.name}の${atk.name}`, atk.skill, rng, rollOf(s, id, 'attack', atk.name));
    res.rolls.push(a);
    let hit = a.success;
    if (hit && a.critical !== 'success') {
      const d = roll(rules, `${foe.def.name}の回避`, npcValue(rules, s, foe.id, 'dodge'), rng, rollOf(s, foe.id, 'dodge', '回避'));
      res.rolls.push(d);
      hit = !d.success;
    }
    const dmg = hit ? woundNpc(rules, s, foe.id, Math.max(1, rollDice(atk.damage, rng).total), 'torso', res, rng) : 0;
    res.allyActions.push({ npc: id, attack: atk.name, target: foe.id, hit, damage: dmg });
    rt.attitude = 'friendly';
  }
}

/** 敵が狙うPC。最後に自分を攻撃した者を半分の確率で狙い、そうでなければ等しい確率で選ぶ。1人なら乱数を使わない。 */
function pickTarget(rt, targets, rng) {
  if (targets.length === 1) return targets[0];
  const drawn = targets.find((x) => x.id === rt.drawn); // 挑発された相手には、必ず向かっていく
  if (drawn) return drawn;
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
    delete rt.caught;
    const atk = def.statblock?.attacks?.[0];
    const targets = up().filter((x) => !x.pc.state.stance?.guard);
    if (!atk || !targets.length) continue;
    const { id: tid, pc } = pickTarget(rt, targets, rng);
    delete rt.drawn;
    const a = roll(rules, `${def.name}の${atk.name}${isParty(s) ? `（${pc.name}へ）` : ''}`, atk.skill - (rt.pain ?? 0) + (rt.crippled ? rules.core.combat.crippled.attack : 0), rng, rollOf(s, id, 'attack', `${atk.name}${isParty(s) ? `（${pc.name}へ）` : ''}`));
    delete rt.pain;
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
        // 命中の出目の1つ目が5なら、頭に当たる（1割あまり）。ダメージは増えないが、鎧ではなく兜の防護点で受ける
        const head = a.dice[0] === 5;
        const dmg = damagePc(rules, s, pc, Math.max(1, dmgRoll.total), head ? 'head' : 'torso', res, { glancing: true });
        if (head) act.head = true;
        act.hit = true;
        act.damage = dmg;
        act.damageRoll = dmgRoll.rolls;
        if (ache(rules, s, pc, dmg, res, rng)) act.stunned = true;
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
    if (!hasHostile(s) && !s.clash) gather(rules, s, pc, res);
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
 * since は、ひと続きの行動の2段目から後（steps.mjs）で渡す { before: 最初の段の前の控え }。卓では、手番は最初の段で数え終わっている。
 * hold は、卓でひと続きの行動の途中のとき。巡の終わりを保留し、全部の段が済んでから endTurn で行う。
 */
export function resolveAction(rules, s, adj, rng = defaultRng, reroll = null, since = null, hold = false) {
  const pc = s.pc;
  if (!s.clash && !since) delete s.touched; // 前の行動の控えが残っていれば捨てる（ひと続きの行動と対決では、全部が終わってからまとめて描写する）
  const res = { ...blankResult(adj.kind), reroll, before: since ? since.before : snapshotForRewind(rules, s) };
  if (!isParty(s)) s.round += 1; // 複数人の卓では、ひと巡を1回と数える（endRound）
  delete pc.state.stance;
  const marksBefore = [...(pc.state.marks ?? [])];
  if (adj.made) install(s, adj.made); // この行動に合わせて作り足した場所や人
  const inFight = hasHostile(s) || !!s.clash;
  meet(s);

  // 振り直しても、先に済ませた衝動と契約の判定はそのまま。記録にも残す
  if (reroll?.first?.length) res.rolls.push(...reroll.first);
  if (reroll) for (const id of adj.urges ?? []) pc.state.urged = { ...(pc.state.urged ?? {}), [id]: s.turns ?? 0 };
  // 欠点の衝動：失敗すると、その行動はとれない
  for (const id of reroll ? [] : adj.urges ?? []) {
    const u = urgeTraits(rules, pc).find((t) => t.id === id);
    const r = roll(rules, `${whose(s, pc)}${u.name}の衝動（${ATTR_NAME[u.check]}）`, baseValue(rules, pc, u.check) + u.modifier + checkBonus(rules, pc, 'urge'), rng,
      rollBy(s, pc, 'urge', `「${u.name}」の衝動（${ATTR_NAME[u.check]}）`, baseValue(rules, pc, u.check), [{ n: u.name, v: u.modifier }, { n: '特徴', v: checkBonus(rules, pc, 'urge') }]));
    res.rolls.push(r);
    pc.state.urged = { ...(pc.state.urged ?? {}), [id]: s.turns ?? 0 };
    if (!r.success) { Object.assign(res, { urgeFailed: id, urgeName: u.name, urgeThen: u.onFail ?? null, outcome: 'urge' }); break; }
  }
  // PC同士で交わした破れない契約に背くには、意志−6の判定に勝たなければならない
  if (adj.breaksPact && !res.urgeFailed && !reroll) {
    const r = roll(rules, `${whose(s, pc)}契約に背く意志`, derivedValues(rules, pc).will - 6, rng, rollBy(s, pc, 'pact', '契約に背く（意志）', derivedValues(rules, pc).will, [{ n: '破れない契約', v: -6 }]));
    res.rolls.push(r);
    if (!r.success) { res.urgeFailed = 'pact'; res.outcome = 'urge'; }
  }
  if (res.rolls.length) res.first = res.rolls.length;

  // 自分の行動の判定。転生技能の後押しと反動を足し、振り直しならその結果と比べて良い方を採る。base と mods は、技能値とそこに足す修正、skill は使う技能
  const mainRoll = (what, base, mods, tag, name, skill = null) => {
    const label = `${whose(s, pc)}${what}`;
    const eff = base + total(mods) + rollMod(pc) + (res.boost?.eff.bonus ?? 0);
    const show = { ...rollBy(s, pc, tag, name, base, [...mods, ...(pc.state.marks ?? []).map((m) => ({ n: m.name, v: m.mods.roll ?? 0 })), { n: res.boost?.name, v: res.boost?.eff.bonus ?? 0 }]), ...untaught(rules, pc, skill) };
    let r;
    if (reroll?.force) r = { ...reroll.best, success: true, critical: null, margin: 0, forced: true };
    else {
      r = roll(rules, label, eff, rng, show);
      if (reroll) { const again = r; res.rolls.push(reroll.best); r = betterRoll(reroll.best, again); res.rolls.push({ ...again, label: `${label}（振り直し）`, show: { ...again.show, what: `${name}（振り直し）` } }); }
    }
    if (!reroll || reroll.force) res.rolls.push(r);
    res.mainRoll = r;
    return r;
  };
  // 相手の抵抗・対抗の判定。振り直しでは、相手の出目は前のものを使う
  const opposedRoll = (label, effective, show) => {
    const r = reroll?.opposed ?? roll(rules, label, effective, rng, show);
    res.rolls.push(r);
    res.opposedRoll = r;
    return r;
  };
  const ctx = { res, rng, mainRoll, opposedRoll };

  if (!res.urgeFailed) {
    for (const id of reroll?.ids ?? []) markUsed(pc, id);
    for (const id of adj.used ?? []) markUsed(pc, `gm:${id}`);
    if (adj.satisfies) for (const name of satisfy(rules, pc)) res.notes.push(`${subject(s, pc)}落ち着きを取り戻した（「${name}」の不利が消えた）`);
    if (adj.power && adj.kind !== 'power') {
      const p = powersOf(rules, pc).find((x) => x.id === adj.power.id);
      pay(pc, p, res, s.world);
      if (p.eff.money) touch(s, pc, { by: 'lose' });
      res.boost = p;
      res.power = { id: p.id, name: p.name };
      if (p.eff.guard || p.eff.defense) pc.state.stance = { guard: p.eff.guard ? p.name : null, defense: p.eff.defense ?? 0, ...(s.clash && p.eff.pc?.see ? { see: p.eff.pc.see } : {}) };
      if (s.clash && p.eff.pc?.uses) markUsed(pc, `${p.id}:pc`);
    }
    resolveKind(rules, s, adj, ctx);
    if (adj.lift) tryLift(rules, s, adj.lift, res);
    if (adj.frees && ['success', 'hit'].includes(res.outcome)) release(s, adj.frees);
    if (adj.sets && ['success', 'hit'].includes(res.outcome)) { // うまくいけば成り立つ、と裁定で決めてあったこと
      res.sets = adj.sets;
      if (adj.ways) res.ways = Object.keys(adj.ways);
      for (const id of adj.sets) s.flags[id] = true;
    }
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
    if (!since && !s.acted.includes(s.actor)) s.acted.push(s.actor);
    for (const x of [...res.hpChanges, ...res.mpChanges]) if (x.who === 'pc') x.pid ??= s.actor;
  }
  if (!isParty(s) || (!hold && s.status === 'active' && !waitingFor(rules, s).length)) endRound(rules, s, res, rng, inFight);
  tickMarks(pc, marksBefore);
  s.lastOutcome = res.outcome ?? null;
  trim(rules, s);
  meet(s);
  forebode(rules, s, res, rng, adj.visibility === 'actor');
  rewindIfDown(rules, s, res);
  return res;
}

/** 保留しておいた巡の終わり（敵の手番など）を、ひと続きの行動が全部済んだところで行う。まだ番の残っている人がいれば null。inFight は、行動の前に戦いの最中だったか。 */
export function endTurn(rules, s, before, inFight, rng = defaultRng) {
  if (s.status !== 'active' || waitingFor(rules, s).length) return null;
  const res = { ...blankResult('turn'), before };
  endRound(rules, s, res, rng, inFight);
  trim(rules, s);
  rewindIfDown(rules, s, res);
  return res;
}

/** この冒険で同じ場所に居合わせたNPCを控える（冒険の記録の「関わった人」に使う）。 */
export function meet(s) {
  if (!s.met) return; // 控えを始める前の版で始めた冒険は、記録の文だけで数える
  s.met = [...s.met, ...presentNpcs(s).map((n) => n.id).filter((id) => !s.met.includes(id))];
}

/** 入ったとたんに襲われる・傷つく出来事が、その場所に残っているか。 */
const ambushAt = (s, id) => (s.scenario.events ?? []).some((ev) => ev.trigger?.type === 'enterLocation' && ev.trigger.location === id && !s.firedEvents.includes(ev.id)
  && (ev.effects ?? []).some((e) => 'damage' in e || (e.npcAttitude && e.value === 'hostile') || (e.spawnNpc && npcDef(s, e.spawnNpc)?.attitude === 'hostile')));

/**
 * 虫の知らせ（危険感知）：行ける先に、まだ起きていない危険や待ち構える敵があれば、知覚の判定をひそかに振り、成功したら知らせる。1つの場所につき1回。
 * ほかの人のひそかな行動（secret）の結果には、本人が読めないので書かない（次の行動まで待つ）。
 */
function forebode(rules, s, res, rng, secret) {
  if (s.status !== 'active' || s.clash) return;
  const seer = partyOf(s).filter((x) => standing(x.pc)).find((x) => ownedEffect(rules, x.pc, 'sense').length);
  if (!seer || (secret && isParty(s) && seer.id !== s.actor)) return;
  for (const x of exitsOf(s).filter((e) => e.open && !s.sensed?.includes(e.to))) {
    const loc = s.scenario.locations.find((l) => l.id === x.to);
    const lurking = Object.values(s.npcs).some((n) => n.location === x.to && n.status === 'active' && n.attitude === 'hostile');
    if (!lurking && !ambushAt(s, x.to) && !(loc?.hazards ?? []).some((hz) => !s.triggeredHazards.includes(hz.id))) continue;
    s.sensed = [...(s.sensed ?? []), x.to];
    if (roll(rules, '虫の知らせ', baseValue(rules, seer.pc, 'per'), rng).success) res.notes.push(`${subject(s, seer.pc)}虫の知らせを受けた：「${x.label}」の先に、危ないものが待っている`);
  }
}

/** 振り直すときに resolveAction へ渡す情報を作る。choice は rerollChoices の1つ。 */
export function rerollFrom(res, choice) {
  return { ids: [...(res.reroll?.ids ?? []), choice.id], names: [...(res.reroll?.names ?? []), choice.name], best: res.mainRoll, opposed: res.opposedRoll, force: choice.force, first: res.rolls.slice(0, res.first ?? 0) };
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
  Object.assign(res, { moved: null, defeated: [], revealed: [] });
}

/** 転生技能の反動。ok は行動の判定に成功したか。 */
function applyBacklash(rules, s, p, ok, { res, rng }) {
  const b = p.eff.backlash;
  if (!b || (b.onFail && ok)) return;
  if (b.check) {
    const r = roll(rules, `${whose(s, s.pc)}${p.name}の反動（${ATTR_NAME[b.check]}）`, baseValue(rules, s.pc, b.check), rng, rollBy(s, s.pc, 'backlash', `「${p.name}」の反動（${ATTR_NAME[b.check]}）`));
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

/** 対抗・抵抗で、振った側が上回ったかを控えて返す（出目は成功でも、成功度で負けることがあるため）。 */
/** 対抗判定で、行動した側が勝ったか。どちらも成功なら成功度の大きいほう、どちらも失敗ならしくじりの小さいほうの勝ち。並んだら受ける側の勝ちで、致命的失敗では勝てない。 */
const outdoes = (r, r2) => (r.success !== r2.success ? r.success : r.critical !== 'failure' && ((!r2.success && r2.critical === 'failure') || r.margin > r2.margin));

function beat(r, won) {
  if (r.show) r.show = { ...r.show, won };
  return won;
}

/** PCの抵抗。複数あれば、いちばん高いもので抵抗する。必ず成功する力でも、PCには抵抗の余地がある。 */
function pcResists(rules, s, id, what, r, { opposedRoll, res }, kinds = []) {
  if (r?.critical === 'success') return false;
  const pc = s.pcs[id];
  const [how, value] = [what].flat().map((w) => [w, pcValue(rules, pc, w) + (w === 'dodge' ? 0 : resistBonus(rules, pc, kinds.filter((k) => k !== 'mind' || w === 'will')))]).sort((a, b) => b[1] - a[1])[0];
  const d = opposedRoll(`${pc.name}の抵抗（${ATTR_LABEL(rules, pc, how)}）`, value + (res.boost?.eff.pc?.defense ?? 0), rollBy(s, pc, how === 'dodge' ? 'dodge' : 'resist', how === 'dodge' ? '回避' : `抵抗（${ATTR_LABEL(rules, pc, how)}）`));
  return beat(d, how === 'dodge' ? d.success : d.success && (!r || d.margin >= r.margin));
}

/** 相手の抵抗。敏捷な回避は成功すれば防げ、意志や体力は成功度で上回れば防げる。 */
function resists(rules, s, npcId, what, r, ctx, kinds = ['mind']) {
  if (isPc(s, npcId)) return pcResists(rules, s, npcId, what, r, ctx, kinds);
  const { opposedRoll, res } = ctx;
  if (what === 'none' || r?.forced || r?.critical === 'success' || res.boost?.eff.sure) return false;
  const master = s.clash && s.npcs[npcId].tamed && s.npcs[npcId].tamer !== s.actor ? s.pcs[s.npcs[npcId].tamer] : null; // ほかのPCの配下は、主人の意志で抵抗する
  const d = opposedRoll(`${npcDef(s, npcId).name}の抵抗（${master ? `主人の${ATTR_NAME.will}` : what === 'dodge' ? '回避' : ATTR_NAME[what]}）`, master ? derivedValues(rules, master).will : npcValue(rules, s, npcId, what),
    rollOf(s, npcId, what === 'dodge' ? 'dodge' : 'resist', master ? '抵抗（主人の意志）' : what === 'dodge' ? '回避' : `抵抗（${ATTR_NAME[what]}）`));
  return beat(d, what === 'dodge' ? d.success : d.success && (!r || d.margin >= r.margin));
}

/** 呪いを解く試み。成功すれば欠点が消え、品はただの物になる。失敗したら、一晩休むまでやり直せない。 */
function tryLift(rules, s, lift, res) {
  const to = lift.who ? s.pcs[lift.who] : s.pc;
  to.state.liftTried = true;
  if (res.outcome !== 'success') return;
  const entry = (to.traits ?? []).find((t) => t.id === lift.trait);
  const got = entry && liftCurse(rules, to, lift.trait, traitCost(rules.traits.get(lift.trait), entry));
  if (got) res.notes.push(`${got.name}の呪いが解けた。${got.after ? `あとには、ただの${got.after}が残った` : '品はもう手元にない'}`);
}

/** 相手を攻撃した。敵対し、誰にやられたかを覚える。 */
function provoke(s, npcId) {
  if (isPc(s, npcId)) return;
  s.npcs[npcId].attitude = 'hostile';
  if (isParty(s)) s.npcs[npcId].grudge = s.actor;
}

/** 賭け金や元手の決着。勝てば同じだけもうかり（大きく勝てば倍）、負ければなくなる。 */
function settleStake(s, want, r, res) {
  const stake = Math.min(want, s.pc.money ?? 0); // 同じ行動の中で先に払った分は、もう張れない
  if (stake <= 0) return;
  const won = res.outcome === 'success';
  const n = won ? stake * (r.success && (r.critical === 'success' || r.margin >= 5) ? 2 : 1) : -stake;
  s.pc.money = Math.max(0, (s.pc.money ?? 0) + n);
  touch(s, s.pc, { by: 'bet' });
  res.notes.push(won ? `${coins(s.world, stake)}を元手に、${coins(s.world, n)}もうけた` : `元手の${coins(s.world, stake)}を失った`);
}
/** どちらも失敗した対抗判定で、行動した側が通ったときの知らせ。 */
export const BOTH_MISSED = 'どちらもうまくいかなかったが、相手のしくじりのほうが大きかった';

function resolveKind(rules, s, adj, ctx) {
  const { res, rng, mainRoll, opposedRoll } = ctx;
  const pc = s.pc;
  if (adj.kind === 'no_roll') {
    res.outcome = 'success';
    if (adj.stance === 'defend') {
      pc.state.stance = { ...(pc.state.stance ?? {}), defense: (pc.state.stance?.defense ?? 0) + rules.core.combat.allOutDefense };
      res.notes.push(`守りに徹した（防御${signed(rules.core.combat.allOutDefense)}）`);
    } else if (adj.stance === 'aim') {
      const now = (pc.state.marks ?? []).find((m) => m.mods.aim)?.mods.aim ?? 0;
      const aim = Math.min(rules.core.combat.aimMax, now + rules.core.combat.aimPerTurn);
      addMark(pc, { name: '狙い', until: 'next', mods: { aim } });
      res.notes.push(`狙いをつけた（次の射撃の命中${signed(aim)}）`);
    }
    for (const id of adj.equip?.off ?? []) if (!takeOff(rules, pc, id)) res.notes.push(`${rules.equipment.get(id).name}${rules.equipment.get(id).ride ? 'から降りた' : 'を外した'}`);
    for (const id of adj.equip?.on ?? []) {
      const e = pc.equipment.find((x) => x.id === id && x.away) ?? rowOf(pc, id); // 投げた物があれば、それを拾う
      const picked = !!e?.away;
      if (e) { delete e.away; delete e.held; }
      if (picked) touch(s, pc, { item: id });
      const def = rules.equipment.get(id);
      if (!wear(rules, pc, id, e)) res.notes.push(`${def.name}${def.ride ? 'に乗りこんだ' : picked ? 'を拾った' : def.kind === 'weapon' ? 'を手に取った' : 'を身に着けた'}`);
    }
  } else if (adj.kind === 'check' || adj.kind === 'contest') {
    const c = adj.check;
    const foe = adj.kind === 'contest' && isPc(s, c.opponent.npc) ? c.opponent.npc : null;
    const charm = foe ? 0 : reactionTo(rules, pc, c.skill);
    const r = mainRoll(`${ATTR_LABEL(rules, pc, c.skill)}判定${gearNote(rules, pc, c.skill)}${charm ? `（印象${signed(charm)}）` : ''}`, baseValue(rules, pc, c.skill),
      [{ v: c.modifier }, { n: '印象', v: charm }, ...traitMods(rules, pc, c.appliedTraits, c.skill, !!foe), { n: '呪いを解く', v: adj.lift ? LIFT_PENALTY : 0 }], 'act', `${ATTR_LABEL(rules, pc, c.skill)}${gearNote(rules, pc, c.skill)}`, c.skill);
    useUp(rules, s, c.appliedTraits, c.skill, res);
    showSkill(s, c.skill);
    if (foe) {
      const scare = ['intimidation', 'interrogation'].includes(c.skill) ? ['fear'] : [];
      const his = new Map(situationalTraits(rules, s.pcs[foe]).map((t) => [t.id, t]));
      const own = (c.opponent.appliedTraits ?? []).filter((id) => !his.get(id)?.against?.some((k) => scare.includes(k))); // 恐怖への強さ弱さは、下で自動に足す
      const r2 = opposedRoll(`${s.pcs[foe].name}の${ATTR_LABEL(rules, s.pcs[foe], c.opponent.skill)}`, pcValue(rules, s.pcs[foe], c.opponent.skill) + resistBonus(rules, s.pcs[foe], scare) + traitBonus(rules, s.pcs[foe], own, c.opponent.skill, true) + (res.boost?.eff.pc?.defense ?? 0),
        rollBy(s, s.pcs[foe], 'oppose', ATTR_LABEL(rules, s.pcs[foe], c.opponent.skill)));
      res.outcome = beat(r2, !outdoes(r, r2)) ? 'failure' : 'success';
      if (res.outcome === 'success') winContest(rules, s, foe, c, res);
    } else if (adj.kind === 'contest' && !(r.success && (r.forced || res.boost?.eff.sure))) {
      const o = c.opponent;
      const r2 = opposedRoll(`${npcDef(s, o.npc).name}の${ATTR_LABEL(rules, pc, o.skill)}`, npcValue(rules, s, o.npc, o.skill), rollOf(s, o.npc, 'oppose', ATTR_LABEL(rules, pc, o.skill)));
      res.outcome = beat(r2, !outdoes(r, r2)) ? 'failure' : 'success';
    } else {
      res.outcome = r.success ? 'success' : 'failure';
    }
    const aim = c.aim ?? GRIP[c.skill]; // 組みつく・突き飛ばすなどは、ねらいが書いていなくても、相手の手が止まる
    if (!foe && adj.kind === 'contest' && aim && res.outcome === 'success' && s.npcs[c.opponent.npc].attitude === 'hostile') bestNpc(rules, s, c.opponent.npc, aim, r.critical === 'success' || r.margin - (res.opposedRoll?.success ? res.opposedRoll.margin : 0) >= 5, res);
    if (!r.success && res.outcome === 'success') res.notes.push(BOTH_MISSED);
    if (c.stake) settleStake(s, c.stake, r, res);
    const meal = rules.core.recovery.meal;
    if (res.outcome === 'success' && c.skill === meal?.skill && !c.stake && !fighting(s)) { // 売るために作った分は、自分たちの食事にはならない
      for (const x of partyOf(s)) x.pc.state.meal = meal.hp;
      res.notes.push(`温かい食事ができた（次に一晩休むとき、HPの回復${signed(meal.hp)}）`);
    }
    if (res.outcome === 'success' && c.clue) {
      if (!s.revealedClues.includes(c.clue)) s.revealedClues.push(c.clue);
      res.revealed.push(c.clue);
      const clue = s.scenario.locations.flatMap((l) => l.clues ?? []).find((x) => x.id === c.clue);
      if (clue?.setsFlag) s.flags[clue.setsFlag] = true;
    }
    if (c.patient) {
      const npc = s.npcs[c.patient];
      const to = npc ?? (c.patient === 'self' ? pc : s.pcs[c.patient]).state;
      const care = rules.core.treatment[c.skill];
      to.cared = { ...(to.cared ?? {}), [c.skill]: true };
      const n = res.outcome === 'success' ? Math.max(1, rollDice(care.dice, rng).total) : 0;
      if (n && npc) healNpc(rules, s, c.patient, n, res); else if (n) healPc(rules, s, c.patient === 'self' ? pc : s.pcs[c.patient], n, res);
    }
  } else if (adj.kind === 'attack') {
    const a = adj.attack;
    const prof = pcCombat(rules, pc);
    const w = rules.equipment.get(a.weapon);
    const hl = rules.core.combat.hitLocations.find((h) => h.id === a.location);
    const foe = isPc(s, a.target) ? a.target : null;
    if (a.draw && !wear(rules, pc, w.id)) res.notes.push(`${w.name}に持ち替えた${a.slow ? `（命中${signed(DRAW_PENALTY)}）` : ''}`);
    const r = mainRoll(`${w.name}${a.thrown ? 'を投げて' : 'で'}攻撃（${hl.name}）`, weaponValue(rules, pc, w, prof.derived, a.thrown),
      [{ v: a.modifier }, { n: `${hl.name}を狙う`, v: hl.modifier }, { n: '持ち替え', v: a.slow ? DRAW_PENALTY : 0 }, ...traitMods(rules, pc, a.appliedTraits ?? [], a.thrown ? w.throwSkill : w.skill, !!foe),
        { n: '捨て身', v: a.maneuver === 'all_out_hit' ? rules.core.combat.allOutAttackHit : 0 }, { n: '狙い', v: w.ranged || a.thrown ? (pc.state.marks ?? []).reduce((n, m) => n + (m.mods.aim ?? 0), 0) : 0 }], 'attack', `${w.name}${a.thrown ? 'を投げる' : 'で攻撃'}${a.location === 'torso' ? '' : `（${hl.name}）`}`, a.thrown ? w.throwSkill : w.skill);
    if (a.maneuver.startsWith('all_out')) pc.state.stance = { ...(pc.state.stance ?? {}), open: true };
    provoke(s, a.target);
    showSkill(s, a.thrown ? w.throwSkill : w.skill);
    useUp(rules, s, a.appliedTraits ?? [], a.thrown ? w.throwSkill : w.skill, res);
    const ranged = !!w.ranged || !!a.thrown;
    if (r.success) {
      let defended = false;
      if (foe) {
        const why = misled(rules, s, foe, ctx);
        if (why) { res.notes.push(why); defended = true; }
        if (!defended && r.critical !== 'success') defended = pcDefend(rules, s, s.pcs[foe], ranged, res, rng, { modifier: res.boost?.eff.pc?.defense ?? 0 }).success;
        const ev = defended ? null : autoEvade(rules, s.pcs[foe], true);
        if (ev) { res.notes.push(`${s.pcs[foe].name}の「${ev}」が自動でかわした`); defended = true; }
      } else if (r.critical !== 'success' && !r.forced && !res.boost?.eff.sure) {
        defended = opposedRoll(`${npcDef(s, a.target).name}の回避`, npcValue(rules, s, a.target, 'dodge'), rollOf(s, a.target, 'dodge', '回避')).success;
      }
      if (defended) res.outcome = 'defended';
      else {
        const dr = rollDice(w.damage, rng);
        const bonus = (!w.ranged ? prof.derived.str_bonus : w.skill === 'throwing' && !w.expend ? traitStrength(rules, pc) : 0) + (a.maneuver === 'all_out_damage' ? rules.core.combat.allOutAttackDamage : 0);
        const dmg = foe ? woundPc(rules, s, foe, Math.max(1, dr.total + bonus), a.location, res, rng, { pierce: w.pierce }) : woundNpc(rules, s, a.target, Math.max(1, dr.total + bonus), a.location, res, rng, { pierce: w.pierce });
        res.outcome = 'hit';
        res.damageRoll = { rolls: dr.rolls, bonus: dr.mod + bonus, damage: dmg };
      }
    } else {
      res.outcome = r.critical === 'failure' ? 'fumble' : 'miss';
    }
    afterShot(rules, s, w, a, res);
  } else if (adj.kind === 'spell') {
    const sp = adj.spell;
    const sc = rules.core.magic.scales.find((x) => x.id === sp.scale);
    const r = mainRoll(`${skillDef(rules, pc, sp.school).name}（${sc.name}）`, baseValue(rules, pc, sp.school),
      [{ n: `規模は${sc.name}`, v: sc.modifier }, { n: '範囲に広げる', v: sp.area ? rules.core.magic.areaModifier : 0 }, { v: sp.modifier }, ...traitMods(rules, pc, sp.appliedTraits ?? [], sp.school), { n: '呪いを解く', v: adj.lift ? LIFT_PENALTY : 0 }],
      'act', `${skillDef(rules, pc, sp.school).name}（${sc.name}）`);
    useUp(rules, s, sp.appliedTraits ?? [], sp.school, res);
    const cost = r.success ? sc.mp : Math.ceil(sc.mp * rules.core.magic.failureMpRatio);
    pc.state.mp -= cost;
    res.mpChanges.push({ who: 'pc', delta: -cost });
    if (sc.perSession) markUsed(pc, `scale:${sc.id}`);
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
      if (s.npcs[sp.target]) healNpc(rules, s, sp.target, rollDice(sc.heal, rng).total, res);
      else healPc(rules, s, recipient(s, sp.target), rollDice(sc.heal, rng).total, res);
      res.outcome = 'success';
    } else if (sp.form === 'support') {
      const to = recipient(s, sp.target);
      addMark(to, { name: `${skillDef(rules, pc, sp.school).name}の助け`, until: 'rounds', rounds: rules.core.magic.supportRounds, mods: { [sp.boost]: sc.support } });
      res.notes.push(`${subject(s, to)}${markLine(to.state.marks.at(-1))}`);
      res.outcome = 'success';
    } else if (sp.form === 'attack' || sp.form === 'hold') {
      // 範囲に効かせたら、その場の敵すべてが対象になる
      const all = [sp.target, ...(sp.area ? presentNpcs(s).filter((n) => ['hostile', 'unfriendly'].includes(n.rt.attitude) && !n.rt.tamed).map((n) => n.id) : [])].filter((id, i, l) => l.indexOf(id) === i);
      const dr = sp.form === 'attack' ? rollDice(sc.damage, rng) : null;
      const own = (label, effective, show) => { const x = roll(rules, label, effective, rng, show); res.rolls.push(x); return x; };
      for (const id of all) provoke(s, id);
      let first = null;
      for (const [i, id] of all.entries()) {
        const foe = isPc(s, id);
        const why = foe ? misled(rules, s, id, ctx) : null;
        if (why) { res.notes.push(why); continue; }
        if (resists(rules, s, id, sp.resist, r, i ? { ...ctx, opposedRoll: own } : ctx, ['magic', 'mind', ...(sp.form === 'hold' && sp.resist === 'ht' ? ['numb'] : [])])) continue;
        first ??= id;
        if (dr) {
          const dmg = foe ? woundPc(rules, s, id, dr.total, 'torso', res, rng) : woundNpc(rules, s, id, dr.total, 'torso', res, rng);
          res.damageRoll ??= { rolls: dr.rolls, bonus: 0, damage: dmg };
        } else if (foe) hinder(s, id, '封じられた動き', -2 - Math.ceil(sc.hold / 2), res);
        else {
          s.npcs[id].stunned = Math.max(s.npcs[id].stunned ?? 0, sc.hold);
          res.notes.push(`${npcDef(s, id).name}は動きを封じられた（${sc.hold}回分）`);
        }
      }
      res.outcome = first === null ? 'resisted' : dr ? 'hit' : 'success';
    } else {
      res.outcome = 'success';
    }
  } else if (adj.kind === 'move') {
    // 敵のいる場所から離れるなら、投げた武器は拾えない（ゆかりの品だけは、離れない）
    const chased = hasHostile(s);
    for (const { pc: x } of partyOf(s)) {
      for (const e of x.equipment.filter((y) => chased && y.away && !rules.equipment.get(y.id)?.signature)) {
        e.qty = (e.qty ?? 1) - e.away; // 同じ品の作り物を持っていても、減るのは置いてきたほう
        delete e.away;
        delete e.held;
        touch(s, x, { item: e.id });
        res.notes.push(`${subject(s, x)}投げた${rules.equipment.get(e.id).name}を置いてきた`);
      }
      x.equipment = x.equipment.filter((e) => (e.qty ?? 1) > 0);
      gather(rules, s, x, res);
      renewGmUses(rules, x, ['scene']);
    }
    const from = currentLocation(s).name;
    const left = (adj.move.without ?? []).filter((id) => s.npcs[id].tamed || follows(s, npcDef(s, id)));
    const tied = (adj.move.with ?? []).filter((id) => s.npcs[id].caught && s.npcs[id].attitude === 'hostile' && s.npcs[id].status === 'active');
    arrive(s, adj.move);
    if (tied.length) res.notes.push(`${tied.map((id) => npcDef(s, id).name).join('と')}を、捕まえたまま連れて行った`);
    if (left.length) res.notes.push(`${left.map((id) => npcDef(s, id).name).join('と')}とは、${from}で別れた`);
    res.moved = adj.move.to;
    res.outcome = 'success';
    enterLocation(rules, s, res, rng);
  } else if (adj.kind === 'rest') {
    const hostile = presentNpcs(s).some((n) => n.rt.attitude === 'hostile');
    if (hostile) { res.outcome = 'failure'; res.notes.push('敵がいるので休めない'); }
    else {
      const night = adj.rest.kind === 'night';
      for (const x of partyOf(s)) restPc(rules, s, x.pc, night, res, rng);
      res.outcome = 'success';
      if (night) {
        for (const rt of Object.values(s.npcs)) delete rt.cared;
        nextMorning(s);
      }
    }
  } else if (adj.kind === 'use_item') {
    const def = rules.equipment.get(adj.item.id);
    if (def.uses) { markUsed(pc, `gear:${def.id}`); res.notes.push(`${def.name}を使った（あと${usesLeft(pc, `gear:${def.id}`, def)}回）`); }
    else { spend(pc, def.id); res.notes.push(usedLine(pc, def)); }
    touch(s, pc, { item: def.id });
    res.outcome = 'success';
    if (adj.item.npc) { // NPCに使った。HPのほかの効き目は、描写で扱う
      if (def.effect.heal) healNpc(rules, s, adj.item.npc, rollDice(def.effect.heal, rng).total, res);
      else res.notes.push(`使った相手は${npcDef(s, adj.item.npc).name}`);
      return;
    }
    const to = recipient(s, adj.item.target);
    if (def.effect?.heal) healPc(rules, s, to, rollDice(def.effect.heal, rng).total, res);
    if (def.effect?.mp) {
      const g = Math.max(0, Math.min(rollDice(def.effect.mp, rng).total, derivedValues(rules, to).mp - to.state.mp));
      to.state.mp += g;
      res.mpChanges.push({ ...hpOf(s, to), delta: g });
    }
    // 毒や麻痺は治せるが、死んだ者は生き返らない
    if (def.effect?.cure) to.state.conditions = to.state.conditions.filter((c) => c === 'dead' || (def.effect.cure !== 'all' && c !== def.effect.cure));
    const buff = def.effect?.buff;
    if (buff) {
      addMark(to, { name: buff.name ?? def.name, until: buff.until ?? 'rounds', rounds: buff.rounds, mods: buff.mods });
      res.notes.push(`${subject(s, to)}${markLine(to.state.marks.at(-1))}`);
    }
  } else if (adj.kind === 'trade') {
    const row = (x, qty) => `${rules.equipment.get(x.id).name}${qty > 1 ? `${qty}つ` : ''}`;
    for (const x of adj.trade.sell) {
      const n = spend(pc, x.id, x.qty, true);
      pc.state.sold = { ...(pc.state.sold ?? {}), [x.id]: (pc.state.sold?.[x.id] ?? 0) + n };
      pc.money = (pc.money ?? 0) + x.price * n;
      touch(s, pc, { item: x.id, by: 'sell' });
      if (n) res.notes.push(`${row(x, n)}を売った（${coins(s.world, x.price * n)}）`);
    }
    for (const x of adj.trade.buy) {
      pc.money = (pc.money ?? 0) - x.price * x.qty;
      const worn = gain(rules, pc, x.id, x.qty);
      touch(s, pc, { item: x.id, by: 'buy' });
      res.notes.push(`${row(x, x.qty)}を買った（${coins(s.world, x.price * x.qty)}${worn ? `。${wornText(rules.equipment.get(x.id))}` : ''}）`);
    }
    res.outcome = 'success';
  } else if (adj.kind === 'power') {
    resolvePower(rules, s, adj.power, ctx);
  }
}

/** 一部だけ使った品の説明。手に入れたときの文は残し、いまの残りを書き足す。 */
const lessNow = (text, rest) => `${text.replace(/（いま残っているのは「[^」]*」）$/, '')}（いま残っているのは「${rest}」）`;
/** 買った・もらった品を、そのまま身に着けたときの言い方。 */
export const wornText = (def) => (def?.ride ? 'そのまま乗りこんだ' : def?.kind === 'weapon' && !def.worn ? 'そのまま手に持った' : def?.kind === 'shield' ? 'そのまま構えた' : 'そのまま身に着けた');

/** 特徴（怪力など）で増える近接ダメージ。投げナイフのように、筋力の分がもともと入っていない投げ物に足す。 */
const traitStrength = (rules, pc) => { const d = derivedValues(rules, pc); return Math.max(0, d.str_bonus - Math.floor((d.st - 10) / 2)); };

/** ねらいが書いていないときの、勝ったら起きること。 */
export const GRIP = { brawling: 'stop', grappling: 'stop', st: 'stop', dirty_tricks: 'hinder', intimidation: 'hinder' };

/** NPCとの対抗判定に勝ったとき、起きること。大きく上回れば、ひるませるつもりでも動きが止まる。 */
function bestNpc(rules, s, id, aim, big, res) {
  const { name } = npcDef(s, id);
  const rt = s.npcs[id];
  if (aim === 'draw' && isParty(s)) {
    Object.assign(rt, { drawn: s.actor, grudge: s.actor });
    res.notes.push(`${name}の注意は${s.pc.name}に向いた（次は必ず${s.pc.name}を狙う）`);
    return;
  }
  if (aim === 'stop' || big) {
    rt.stunned = Math.max(rt.stunned ?? 0, 1);
    rt.caught = true; // 次に自分から動くまでは、縛って連れて行ける
    res.notes.push(`${name}の動きを止めた（次の手番は何もできない）`);
  } else {
    rt.pain = Math.max(rt.pain ?? 0, 2);
    res.notes.push(`${name}をひるませた（次の攻撃に−2）`);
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
    const id = c.take.item;
    const free = id && pc.equipment.some((e) => e.id === id && !e.equipped);
    const v = Math.min(pc.money ?? 0, c.take.money ?? 0);
    if (free && handOver(rules, pc, s.pc, id, false)) {
      for (const x of [pc, s.pc]) touch(s, x, { item: id });
      res.notes.push(`${s.pc.name}は${pc.name}から${rules.equipment.get(id)?.name ?? id}を奪った`);
    } else if (v > 0) {
      pc.money -= v;
      s.pc.money = (s.pc.money ?? 0) + v;
      touch(s, pc, { by: 'lose' });
      touch(s, s.pc, { by: 'gain' });
      res.notes.push(`${s.pc.name}は${pc.name}から${coins(s.world, v)}を奪った`);
    } else { // 先に使われた・手放された・手に取られた
      res.notes.push(`奪おうとした${id ? rules.equipment.get(id)?.name ?? id : 'お金'}は、もう取れるところになかった`);
      hinder(s, foe, '崩れた体勢', -2, res);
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

/** NPCの傷を治す。 */
function healNpc(rules, s, id, amount, res) {
  const rt = s.npcs[id];
  const g = Math.max(0, Math.min(amount, npcMaxHp(rules, npcDef(s, id)) - rt.hp));
  rt.hp += g;
  if (g) res.hpChanges.push({ who: id, delta: g }); else res.notes.push(`${npcDef(s, id).name}のHPは、もともと減っていない`);
}

/** 休む。一晩なら、一晩で消えるもの（反動・真似た技能・作った物）も片づける。 */
function restPc(rules, s, pc, night, res, rng) {
  if (pc.state.conditions.includes('dead')) return;
  if (night) {
    delete pc.state.liftTried;
    delete pc.state.cared;
    const gone = passNight(rules, pc);
    if (gone.length) res.notes.push(`${whose(s, pc)}一晩たって消えたもの: ${gone.join('、')}`);
    for (const { eff, def } of ownedEffect(rules, pc, 'income')) {
      pc.money = (pc.money ?? 0) + (eff.night ?? 0);
      res.notes.push(`${subject(s, pc)}${def.name}で${coins(s.world, eff.night ?? 0)}が増えた`); // 控えには入れない（同じ晩の宿代が、二重とみなされて引かれなくなるため）
    }
    renewGmUses(rules, pc, ['day']);
    crave(rules, pc);
  }
  const d = derivedValues(rules, pc);
  const regen = ownedEffect(rules, pc, 'regen').map((x) => x.eff);
  const mult = Math.max(1, ...regen.map((e) => e.restMultiplier ?? 1));
  const hpWant = !night ? 0 : regen.some((e) => e.nightFull) ? d.hp : Math.floor(d.ht / 3) * mult + (pc.state.meal ?? 0);
  if (night) delete pc.state.meal;
  // 悪夢・不眠：よく眠れなかった夜は、戻る量が半分になる
  const poor = new Set();
  for (const { def, eff } of night ? ownedEffect(rules, pc, 'restless') : []) {
    const r = roll(rules, `${whose(s, pc)}${def.name}（${ATTR_NAME[eff.check]}）`, d[eff.check], rng, rollBy(s, pc, 'sleep', `${def.name}（${ATTR_NAME[eff.check]}）`));
    res.rolls.push(r);
    if (!r.success) { poor.add(eff.lose); res.notes.push(`${subject(s, pc)}${def.name}のせいで、よく眠れなかった`); }
  }
  const hpGain = Math.max(0, Math.min(poor.has('hp') ? Math.floor(hpWant / 2) : hpWant, d.hp - pc.state.hp));
  const mpGain = Math.max(0, night ? (poor.has('mp') ? Math.floor((d.mp - pc.state.mp) / 2) : d.mp - pc.state.mp) : Math.min(Math.floor(d.iq / 4), d.mp - pc.state.mp));
  pc.state.hp += hpGain;
  pc.state.mp += mpGain;
  if (hpGain) res.hpChanges.push({ ...hpOf(s, pc), delta: hpGain });
  if (mpGain) res.mpChanges.push({ ...hpOf(s, pc), delta: mpGain });
}

/** 捕まっていた人を自由にする。 */
export function release(s, ids) {
  for (const x of partyOf(s)) if (ids.includes(x.id)) delete x.pc.state.held;
}

/** 場所を移る。配下にした魔物、ついて歩いている人、今回だけ一緒に行く人（along）も移る。behind は、ここに置いていく人。つながれていたのも、これで終わり。 */
export function moveTo(s, id, along = [], behind = []) {
  for (const { id: who, def, rt } of presentNpcs(s)) {
    if (behind.includes(who)) { stay(s, who); continue; }
    if (!((rt.tamed && rt.follows !== false) || (!rt.tamed && follows(s, def)) || along.includes(who))) continue;
    rejoin(s, who); // 待たせていた人を、連れて出た
    rt.location = id;
    if (rt.caught && rt.attitude === 'hostile') { rt.attitude = 'unfriendly'; rt.stunned = 0; } // 縛られて連れて行かれた敵は、もう襲ってこない
  }
  for (const { pc } of partyOf(s)) delete pc.state.held;
  s.location = id;
  seePlace(s, id);
  delete s.fled;
}

/** 行動として移る。着いた所に出口が1つもなければ（前の形のシナリオの、着くと終わるはずだった場所）、来た道を戻れるようにする。 */
export function arrive(s, move) {
  const from = currentLocation(s);
  moveTo(s, move.to, move.with, move.without);
  const here = currentLocation(s);
  if (here && from && here !== from && !here.exits?.length) here.exits = [{ to: from.id, label: `${from.name}へ戻る`, made: true }];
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
  pay(pc, p, res, s.world);
  if (eff.money) touch(s, pc, { by: 'lose' });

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
    const base = ATTR_IDS.includes(eff.skill) ? d[eff.skill] : Math.max(playValue(rules, pc, eff.skill) ?? -Infinity, d.iq - 2);
    showSkill(s, eff.skill);
    const healthy = eff.healthyPenalty && s.npcs[use.target] && s.npcs[use.target].hp * 2 > npcMaxHp(rules, npcDef(s, use.target)) ? eff.healthyPenalty : 0;
    r = mainRoll(`${p.name}（${ATTR_LABEL(rules, pc, eff.skill)}）`, base, [{ n: p.name, v: eff.modifier ?? 0 }, { n: '相手に余力がある', v: healthy }, { v: use.modifier }], 'act', `${p.name}（${ATTR_LABEL(rules, pc, eff.skill)}）`);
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
      if (resists(rules, s, id, how.resist, r, ctx, ['mind', ...(how.resist === 'ht' && vs.onSuccess.some((x) => x.kind === 'stun') ? ['numb'] : [])])) continue;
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
      else woundNpc(rules, s, target, rollDice(e.dice, rng).total, 'torso', res, rng, { ignoreDr: true });
    } else if (e.kind === 'cow') {
      if (npcMaxHp(rules, def) <= e.maxHp) { defeatNpc(s, target, res); res.notes.push(`${def.name}は気を失った`); }
      else { rt.stunned = (rt.stunned ?? 0) + e.rounds; res.notes.push(`${def.name}は気圧されて動けない`); }
    } else if (e.kind === 'damage') {
      const n = Math.max(1, rollDice(e.dice, rng).total);
      if (foe) woundPc(rules, s, target, n, 'torso', res, rng, { ignoreDr: e.ignoreDr });
      else woundNpc(rules, s, target, n, 'torso', res, rng);
    } else if (e.kind === 'hinder') {
      if (standing(foe)) hinder(s, target, e.name, e.value, res);
    } else if (e.kind === 'confess') {
      res.notes.push(`${foe.name}は、いま考えていることを1つ、正直に答える（相談の欄で本人が書く）`);
    } else if (e.kind === 'stun') {
      if (rt.status === 'active') { rt.stunned = (rt.stunned ?? 0) + e.rounds; res.notes.push(`${def.name}は動きを封じられた（${e.rounds}回分）`); }
    } else if (e.kind === 'create') {
      const item = use.item ? rules.equipment.get(use.item) : null;
      if (item) {
        gain(rules, pc, item.id, 1, !hasHostile(s), true);
        if (item.kind === 'weapon' && !isExpendable(item) || item.kind === 'shield') wear(rules, pc, item.id);
        touch(s, pc, { item: item.id });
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
      seePlace(s, use.to); // いない間に変わった様子も、ここで目に入る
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
      touch(s, pc, { by: 'gain' });
      res.notes.push(`${coins(s.world, e.value)}分の金を作り出した`);
    } else if (e.kind === 'gacha' || e.kind === 'give') {
      const items = e.items.filter((x) => rules.equipment.get(x) && !rules.equipment.get(x).foreign); // その世界にない品は出ない
      if (!items.length) continue;
      const id = items[Math.floor(rng() * items.length)];
      gain(rules, pc, id, 1, !hasHostile(s));
      touch(s, pc, { item: id });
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
    const base = baseValue(rules, s.pc, id) ?? (derivedValues(rules, s.pc)[skillDef(rules, s.pc, id)?.attr] ?? 10) - 5;
    const mods = [{ n: '場所', v: hz.check?.modifier ?? 0 }, ...checkParts(rules, s.pc, 'hazard'), ...resistParts(rules, s.pc, hz.kinds)];
    const r = roll(rules, `${hz.text}（${whose(s, s.pc)}${ATTR_LABEL(rules, s.pc, id)}）`, base + total(mods), rng, { ...rollBy(s, s.pc, 'hazard', `${hz.text}（${ATTR_LABEL(rules, s.pc, id)}）`, base, mods), ...untaught(rules, s.pc, id) });
    res.rolls.push(r);
    res.hazards.push({ id: hz.id, text: hz.text, success: r.success, by: id });
    if (!r.success) applyScenarioEffects(rules, s, hz.onFail ?? [], res, rng, hz.kinds);
  }
}

/** 鍵や札のような、話の中に1つしかない品を、もう誰かが持っているか。先に受け取っていた物を、出来事でもう1つ渡さないために使う。 */
function heldAlready(rules, s, id) {
  const def = [...(s.scenario.ruleExtensions?.equipment ?? []), ...(s.scenario.items ?? [])].find((i) => i.id === id);
  return !!def && (def.kind ?? 'gear') === 'gear' && !def.effect && !def.uses && !def.expend && partyOf(s).some((x) => inHand(x.pc, id) > 0);
}

/** シナリオに書かれた効果（出来事・危険）を適用する。AIの提案ではないので検証は最小限。 */
function applyScenarioEffects(rules, s, effects, res, rng, kinds = []) {
  for (const e of effects) {
    if ('setFlag' in e) s.flags[e.setFlag] = e.value ?? true;
    if ('moveParty' in e) { moveTo(s, e.moveParty); res.moved = e.moveParty; }
    if ('giveItem' in e && heldAlready(rules, s, e.giveItem)) (res.already ??= []).push(rules.equipment.get(e.giveItem)?.name ?? e.giveItem);
    else if ('giveItem' in e) { gain(rules, s.pc, e.giveItem, 1, !hasHostile(s)); touch(s, s.pc, { item: e.giveItem }); }
    if ('takeItem' in e) { spend(s.pc, e.takeItem); touch(s, s.pc, { item: e.takeItem }); }
    if ('spawnNpc' in e) {
      const def = npcDef(s, e.spawnNpc);
      const old = s.npcs[e.spawnNpc];
      const at = e.at ?? s.location;
      if (old?.dead) (res.lost ??= []).push(def.name);
      else if (old?.status === 'active' && (old.tamed || follows(s, def))) { // PCが連れにした人は、連れのまま動かす
        if (old.location !== at && old.location === s.location) { (res.parted ??= []).push(def.name); delete old.follows; } // 離ればなれになった。また一緒に行くには、会いなおす
        old.location = at;
      } else s.npcs[e.spawnNpc] = { hp: npcMaxHp(rules, def), attitude: def.attitude ?? 'neutral', location: at, status: 'active' };
    }
    if ('npcAttitude' in e && s.npcs[e.npcAttitude]) s.npcs[e.npcAttitude].attitude = e.value;
    if ('npcLeaves' in e && s.npcs[e.npcLeaves]?.status === 'active') {
      const rt = s.npcs[e.npcLeaves];
      if (rt.tamed || (rt.follows && follows(s, npcDef(s, e.npcLeaves)))) (res.kept ??= []).push(npcDef(s, e.npcLeaves).name); // PCが連れにした相手を、用意の出来事が取り上げない
      else rt.status = 'gone';
    }
    if ('damage' in e) {
      // to が party なら全員、そうでなければ行動した（先頭の）PCだけ
      for (const { pc } of e.to === 'party' ? partyOf(s).filter((x) => standing(x.pc)) : [{ pc: s.pc }]) {
        const full = Math.max(0, rollDice(e.damage, rng).total - (e.armor ? pcCombat(rules, pc).dr : 0));
        const soft = softens(rules, pc, [...kinds, ...(e.kinds ?? [])]);
        const dmg = soft ? Math.floor(full / 2) : full;
        if (soft && full) res.notes.push(`${subject(s, pc)}身をひねって降り、落ちた傷を半分に抑えた`);
        pc.state.hp -= dmg;
        if (dmg) freshWound(rules, pc.state);
        res.hpChanges.push({ ...hpOf(s, pc), delta: -dmg });
        pcConsciousness(rules, s, pc, res, rng);
      }
    }
    if ('money' in e) { s.pc.money = Math.max(0, (s.pc.money ?? 0) + e.money); touch(s, s.pc, { by: e.money < 0 ? 'lose' : 'gain' }); }
  }
}

/** 攻撃に使った武器の後始末：使い切りは減り、投げた物は拾うまで使えず、弩は装填が要る。 */
function afterShot(rules, s, w, a, res) {
  const { pc } = s;
  if (w.expend) {
    spend(pc, w.id);
    touch(s, pc, { item: w.id });
    res.notes.push(usedLine(pc, w));
  } else if (a.thrown && w.cursed) {
    res.notes.push(`投げた${w.name}は、いつのまにか手の中に戻っている`);
  } else if (a.thrown) {
    const e = rowOf(pc, w.id);
    if (e) {
      e.away = (e.away ?? 0) + 1;
      if (e.away >= (e.qty ?? 1)) { if (e.equipped) e.held = true; e.equipped = false; } // 拾えたら、また手に持つ
      touch(s, pc, { item: w.id });
    }
    res.notes.push(`${w.name}は手を離れた（拾えば、また使える）`);
  }
  // 1人用では、この行動の分はもう数えてある
  if (w.reload) pc.state.loading = { ...(pc.state.loading ?? {}), [w.id]: s.round + w.reload - (isParty(s) ? 0 : 1) };
}

/**
 * 出来事を処理する。行動の解決と、AIの描写の効果の適用の両方の後に呼ぶ。
 * PCの目の前で起きた分の gmText を返す（AIに描写させる）。離れた所で起きた分は s.offstage に控えるだけで、PCへは知らせない（あとでそこへ行ったときに、跡として出す）。
 * 冒険の終わりは、ここでは決めない（GMが申し出るか、遊ぶ人が決める。improv.mjs の takeOffer・endHere）。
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
      else if (t.type === 'round') hit = (isParty(s) ? s.round : s.turns ?? s.round) >= (t.round ?? Infinity); // 1人用では、続けてした行動もまとめて1回と数える
      // 用意と別のやり方で変わったフラグは、その出来事も起きたことにする（あとでもう一度起きないように）
      const way = !hit && t.type !== 'enterLocation' ? res.ways?.find((id) => (ev.effects ?? []).some((e) => e.setFlag === id && e.value !== false)) : null;
      if (way) {
        hit = true;
        res.ways = res.ways.filter((id) => id !== way);
        const foe = t.type === 'npcDefeated' ? s.npcs[t.npc] : null;
        if (foe?.status === 'active' && !foe.tamed && !foe.follows) foe.status = 'gone'; // 倒さずに済ませた相手も、もう道をふさいではいない
      }
      const beside = t.with ? s.npcs[t.with] ?? {} : null; // その人のそばで起きる場面
      const missing = hit && !way && !!beside && beside.status !== 'active'; // その人が、もういない
      const away = hit && !way && ((t.at && s.location !== t.at) || (beside && !missing && beside.location !== s.location)); // その場にいなければ、PCの知らない所で起きたことになる
      if (!hit) continue;
      s.firedEvents.push(ev.id);
      for (const k of ['already', 'kept', 'lost', 'parted']) delete res[k];
      applyScenarioEffects(rules, s, (ev.effects ?? []).filter((e) => !(away || missing) || !['giveItem', 'takeItem', 'damage', 'money', 'moveParty'].some((k) => k in e)), res, rng);
      const at = s.scenario.locations.find((l) => l.id === (beside && !missing && beside.location !== s.location ? beside.location : t.at ?? beside?.location));
      if (ev.gmText && away) s.offstage = [...(s.offstage ?? []), { at: at?.id ?? null, place: at?.name ?? '離れた所', text: ev.gmText, when: clockOf(s) }].slice(-8);
      else if (ev.gmText) texts.push(`${ev.gmText}${res.already ? `（「${res.already.join('」「')}」は、もう受け取っている。渡す場面はくり返さない）` : ''}${res.kept ? `（${res.kept.join('と')}は、もうPCについて来ているので、去らない）` : ''}${res.lost ? `（${res.lost.join('と')}は、もう死んでいる。この場面には出てこない）` : ''}${res.parted ? `（${res.parted.join('と')}は、さっきまでPCと一緒にいた。離ればなれになる所を書く）` : ''}${way ? '（PCが別のやり方で同じことをした。場面の中身は、PCのしたことに合わせて変える）' : ''}${missing ? `（${npcDef(s, t.with)?.name}は、${beside.dead ? 'もう死んでいる' : beside.status === 'defeated' ? '倒れている' : 'もういない'}。その人の出てくるところは除き、残りだけを、いまの状態に合わせて書く。渡すはずの物は、渡っていない）` : ''}`);
      for (const k of ['already', 'kept', 'lost', 'parted']) delete res[k];
      res.events.push(ev.id);
      fired = true;
    }
  }
  rewindIfDown(rules, s, res);
  return texts;
}

// ---------- AIの描写が提案する効果 ----------

/**
 * 描写の言うお金（v 枚、why は何のお金か）が、システムのもう動かした分のことか。礼金や入場料のような、別のお金なら false。
 * cash はこの行動でお金の動いた訳（touch の by）、names はこの行動で動いた品の名前。
 */
function settledFor(v, why, cash, names) {
  if (!why) return true;
  const what = why.replace(/((の|した)?(お?代金?|値段|価格|購入費?|仕入れ(?!先)|支払い?))+$/, ''); // 「剣の代金」の「剣」
  const goods = names.map((n) => n.replace(/[（(].*$/, '').trim()).some((n) => n && (why.includes(n) || (what && n.includes(what))));
  const bill = goods || /^((購入した|買った|仕入れた)?(商品|品物|品|物)|買い物.*)?$/.test(what); // 「代金」「商品代」「買い物」
  return cash.some((by) => ({
    bet: /賭(?!場の(入|席|場所))|勝|負け|敗|配当|賞金|もうけ|儲|元手|掛け金|張った|売り?上|稼ぎ|利益|損|仕入れ(?!先)/.test(why) || bill,
    sell: v > 0 && (bill || /売|買い?取|下取|代金/.test(why)),
    buy: v < 0 && bill,
    gain: v > 0, // 用意の出来事や力で受け取った分は、呼び方が違っても同じお金とみなす
    lose: v < 0,
  })[by]);
}

/** 「2日目の朝」のような、いまの時刻。 */
export const clockOf = (s) => `${(s.day ?? 1) > 1 ? `${s.day}日目の` : ''}${s.time || '不明'}`;

/** ai-gm.md 5章の表に従って、AIの提案した効果を検証して適用する。saw は、通った場所のうち、いまの様子まで見てきた所のid（途中で夜を明かしたなら、そのあとに通った所だけ。寝ている間のことは、見ていない）。passed は、この行動で通った場所のid（そこで見つけた手がかりと、そこにいる人の変化も受け付ける）。secret は卓で仲間に隠れてした行動か、earned は判定に成功した行動か（お金を多めに受け取れる）。 */
export function applyNarrationEffects(rules, s, effects, passed = [], { secret = false, earned = false, saw = passed, beaten = [] } = {}) {
  const applied = [];
  const dropped = [];
  const found = [...s.scenario.locations.filter((l) => l.id === s.location || passed.includes(l.id)).flatMap((l) => l.clues ?? []).filter((c) => findable(s, c)), ...cluesHere(s), ...cluesToldOf(s), ...cluesCarried(s)];
  const flagDefs = new Map((s.scenario.flags ?? []).map((f) => [f.id, f]));
  const present = new Map([...passed.flatMap((id) => npcsAt(s, id)), ...presentNpcs(s)].map((n) => [n.id, n]));
  const sight = new Set([...presentNpcs(s), ...saw.flatMap((id) => npcsAt(s, id))].map((n) => n.id)); // PCの目の前で去った・倒れたと言える人
  const moneyLeft = moneyRoom(s.pc, earned);
  moneyLeft.back = Math.max(BACK_MAX, moneyLeft.in);
  let prize = earned ? 1 : 0; // 判定に勝って手に入れた、値の張る品は、1回に1つ
  /** 受け取るPC。to がなければ行動した本人。ゆかりの品と、取り上げられていた品は、to がなくても元の持ち主へ返す。 */
  const owner = (e) => {
    if (isParty(s) && (s.pcs[e.to] || !e.giveItem)) return recipient(s, e.to);
    const id = goods(e.giveItem);
    const mine = (pc) => lostTrait(rules, pc, id) || pc.state.taken?.[id] > 0;
    return mine(s.pc) ? s.pc : partyOf(s).find((x) => mine(x.pc))?.pc ?? s.pc;
  };
  const taker = (e) => recipient(s, e.to);
  const to = (e, pc = taker(e)) => (isParty(s) && pc !== s.pc ? { to: pcId(s, pc) } : {});
  /** 品のid。名前で書かれていても受ける。 */
  const goods = (q) => findGear(rules, q)?.id ?? (s.scenario.items ?? []).find((i) => i.id === q || i.name === q)?.id ?? q;
  const moved = (pc) => { const t = s.touched?.[pcId(s, pc) ?? 'pc']; return { items: [], cash: t?.money ? ['bet', 'sell', 'buy'] : [], ...t }; }; // money は、前の版の控え
  const turn = {};
  const late = (e) => Number(!!e && typeof e === 'object' && (('npcFollows' in e && e.value !== false) || 'npcNow' in e)); // 態度が変わってから、ついてくる。移ってから、そこでの様子を書く
  for (const x of Array.isArray(effects) ? [...effects].sort((a, b) => late(a) - late(b)) : []) {
    const drop = (why) => dropped.push({ effect: x, why });
    if (x == null || typeof x !== 'object') { drop('形式が不正'); continue; }
    const stock = 'newItem' in x ? findGear(rules, x.newItem?.name ?? x.newItem) : null; // 決まった品の名前なら、その品を渡す
    const e = stock && !stock.made ? { giveItem: stock.id, to: x.to, bought: true } : x;
    if (IMPROV_KEYS.some((k) => k in e)) {
      if (s.clash) { drop('対決の最中は使えない'); continue; }
      const r = applyImprov(rules, s, e, turn, { to: taker(e), calm: !hasHostile(s), busy: hasHostile(s), secret, passed: saw });
      if (r.why) drop(r.why); else applied.push({ ...r.applied, ...(r.applied.giveItem || 'held' in r.applied ? to(e) : {}) });
      if (r.applied?.npcComes) for (const n of presentNpcs(s)) { present.set(n.id, n); sight.add(n.id); }
      continue;
    }
    if ('setFlag' in e) {
      const f = flagDefs.get(e.setFlag);
      if (!f) { drop('未定義のフラグ'); continue; }
      if (f.eventOnly) { drop('出来事でしか変わらないフラグ'); continue; }
      s.flags[e.setFlag] = e.value ?? true;
      applied.push(e);
    } else if ('revealClue' in e) {
      if (!found.some((c) => c.id === e.revealClue)) { drop('この場所の手がかりではない'); continue; }
      if (!s.revealedClues.includes(e.revealClue)) {
        s.revealedClues.push(e.revealClue);
        const clue = found.find((c) => c.id === e.revealClue);
        if (clue.setsFlag) s.flags[clue.setsFlag] = true;
      }
      applied.push(e);
    } else if ('moveParty' in e) {
      drop('移動は描写ではなく行動として解決する');
    } else if ('giveItem' in e) {
      const id = goods(e.giveItem);
      let who = owner(e);
      const def = rules.equipment.get(id);
      const cheap = def?.price <= 20 && !def.foreign && (!def.summonOnly || (looksModern(s.world) && !def.effect)); // 前世の品も、現代の店なら売っている
      const inNpc = e.bought && cheap ? null : [...present.values()].find((n) => (n.def.inventory ?? []).includes(id)); // 店で買った品まで、その場の人の持ち物から取らない
      const thrown = who.equipment.find((x) => x.id === id && x.away);
      if (thrown) { // 投げた武器を拾った、投げ返された
        pickUp(rules, who, id);
        applied.push({ giveItem: id, back: true, ...to(e, who) });
        continue;
      }
      if (moved(who).items.includes(id)) { drop('この行動の結果に、もう入っている'); continue; }
      const scenarioItem = (s.scenario.items ?? []).some((i) => i.id === id) || (s.scenario.ruleExtensions?.equipment ?? []).some((i) => i.id === id);
      if (def?.signature) { // ゆかりの品は、失くした本人のところへ戻るときだけ
        who = [who, ...partyOf(s).map((x) => x.pc)].find((p) => lostTrait(rules, p, id)) ?? who;
        if (!regainRelic(rules, who, id)) { drop('ゆかりの品は、失くした本人にしか戻らない'); continue; }
        if (inNpc) inNpc.def.inventory = inNpc.def.inventory.filter((x) => x !== id);
        applied.push({ giveItem: id, back: true, ...to(e, who) });
        continue;
      }
      if (!rules.equipment.has(id) && !scenarioItem) { drop('未定義のアイテム'); continue; }
      // 別の人あてに書かれていても、取り上げられた品は元の持ち主へ戻す
      if (!inNpc && !cheap && !scenarioItem) who = [who, ...partyOf(s).map((x) => x.pc)].find((p) => p.state.taken?.[id] > 0) ?? who;
      const back = who.state.taken?.[id] > 0; // 取り上げられていた品が戻った
      if (!inNpc && !cheap && !scenarioItem && !back) {
        if (!prize || def.summonOnly || def.foreign || !(def.price > 0 && def.price <= PRIZE_MAX)) { drop('その場にない高価なアイテム'); continue; }
        prize = 0;
      }
      if (!inNpc && !back && heldAlready(rules, s, id)) { drop('もう持っている'); continue; }
      if (inNpc) inNpc.def.inventory = inNpc.def.inventory.filter((x) => x !== id);
      if (back) who.state.taken = { ...who.state.taken, [id]: who.state.taken[id] - 1 };
      const worn = gain(rules, who, id, 1, !hasHostile(s));
      applied.push({ giveItem: id, ...(back ? { back } : {}), ...(worn ? { worn } : {}), ...to(e, who) });
    } else if ('handItem' in e) {
      const from = (e.from && isParty(s) && partyOf(s).find((x) => [x.id, x.pc.name].includes(e.from))?.pc) || s.pc; // 倒れている仲間の荷物から取り出すとき
      if (!isParty(s) || taker(e) === from) { drop('渡す相手のPCがいない'); continue; }
      if (from !== s.pc && standing(from)) { drop('動ける仲間の物は、その人の番で決まる'); continue; }
      const id = goods(e.handItem);
      if (rules.equipment.get(id)?.signature) { drop('ゆかりの品は、人に渡せない'); continue; }
      if (!handOver(rules, from, taker(e), id, !hasHostile(s))) { drop('手元にない'); continue; }
      applied.push({ handItem: id, to: pcId(s, taker(e)), ...(from !== s.pc ? { from: pcId(s, from) } : {}) });
    } else if ('handMoney' in e) {
      const v = Math.min(s.pc.money ?? 0, Math.max(0, Math.round(Number(e.handMoney) || 0)));
      if (!isParty(s) || taker(e) === s.pc) { drop('渡す相手のPCがいない'); continue; }
      if (!v) { drop('渡せるお金がない'); continue; }
      s.pc.money -= v;
      taker(e).money = (taker(e).money ?? 0) + v;
      applied.push({ handMoney: v, to: e.to });
    } else if ('takeItem' in e) {
      const id = goods(e.takeItem);
      const def = rules.equipment.get(id);
      const used = e.used === true; // 食べた・使いきった・壊れた・人にやった。取り返せる品には数えない
      const memento = s.pc.equipment.some((x) => x.id === id) ? null : (s.pc.keepsakes ?? []).find((k) => k.name === e.takeItem || k.name === def?.name);
      if (memento) { // 前の冒険の思い出の品を、返した・渡した・失くした
        s.pc.keepsakes = s.pc.keepsakes.filter((k) => k !== memento);
        s.pc.state.parted = [...(s.pc.state.parted ?? []), { name: memento.name, scenarioId: memento.scenarioId }];
        applied.push({ takeItem: memento.name, memento: true });
        continue;
      }
      if (def?.cursed) { drop('呪われた品は、離れない'); continue; }
      if (moved(s.pc).items.includes(id)) { drop('この行動の結果に、もう入っている'); continue; }
      const rest = typeof e.rest === 'string' ? e.rest.trim().slice(0, 24) : '';
      if (rest && def?.made && s.pc.equipment.some((x) => x.id === id)) { // 話の中で手に入れた品を、一部だけ使った。品はそのまま、呼び名だけを変える
        const was = def.name;
        if (partyOf(s).some((x) => x.pc !== s.pc && x.pc.equipment.some((y) => y.id === id))) { // ほかのPCも同じ品を持っていれば、別の品に分ける
          const list = (s.scenario.ruleExtensions ??= {}).equipment ??= [];
          const mine = { ...def, id: nextId('item', list), name: rest, ...(def.description ? { description: lessNow(def.description, rest) } : {}) };
          list.push(mine);
          rules.equipment.set(mine.id, mine);
          s.pc.equipment.find((x) => x.id === id).id = mine.id;
          applied.push({ takeItem: mine.id, from: id, rest, was });
          continue;
        }
        for (const x of [def, ...(s.scenario.ruleExtensions?.equipment ?? []).filter((y) => y.id === id)]) Object.assign(x, { name: rest }, x.description ? { description: lessNow(x.description, rest) } : {});
        applied.push({ takeItem: id, rest, was });
        continue;
      }
      if (def?.signature) { // 失くすのは、行動がうまくいかなかったときだけ。うまくいったのに取り上げることはできない
        if (['success', 'hit'].includes(s.lastOutcome)) { drop('ゆかりの品は、行動に失敗したときにしか失わない'); continue; }
        if (!loseRelic(rules, s.pc, id)) { drop('持っていない'); continue; }
        trim(rules, s);
      } else {
        const fake = s.pc.equipment.some((x) => x.id === id && x.temp); // 作り物から先に減る。作り物は、返ってこない
        if (!spend(s.pc, id)) { drop('持っていない'); continue; }
        if (!fake && !used) s.pc.state.taken = { ...(s.pc.state.taken ?? {}), [id]: (s.pc.state.taken?.[id] ?? 0) + 1 };
      }
      applied.push({ takeItem: id, ...(used ? { used } : {}) });
    } else if ('npcAttitude' in e) {
      const id = present.has(e.npcAttitude) ? e.npcAttitude : personOf(s, e.npcAttitude)?.id;
      if (!present.has(id) && s.npcs[id]?.status !== 'active') { drop('この場にいないNPC'); continue; } // うわさが届いて、離れた所の人の態度が変わることもある
      if (!ATTITUDES.includes(e.value)) { drop('態度の値が不正'); continue; }
      s.npcs[id].attitude = e.value;
      applied.push({ ...e, npcAttitude: id, ...(present.has(id) ? {} : { afar: true }) });
    } else if ('npcLeaves' in e) {
      const id = present.has(e.npcLeaves) ? e.npcLeaves : personOf(s, e.npcLeaves)?.id;
      const rt = s.npcs[id];
      const at = e.to && !e.dead ? placeTo(s, { to: e.to }) : null; // 行き先が書いてあれば、そこへ移っただけ
      const went = !e.dead && typeof e.to === 'string' ? e.to.trim().slice(0, 30) : ''; // 作っていない場所の名前なら、控えに残すだけ
      const far = !sight.has(id) && !(e.dead && (beaten.includes(id) || (e.seen === true && earned && present.has(id)))); // 判定で負かした相手（beaten）と、離れる前に目の前で死んだと書かれた人は、そのあと夜を明かしていても、見ている
      if (!present.has(id) && !(went && ['active', 'gone'].includes(rt?.status))) { drop('この場にいないNPC'); continue; } // 離れた所にいる人も、居場所だけは動かせる
      if (far && e.dead) { drop('PCの見ていない所では、死なせられない（離れる前に、判定に成功して目の前で倒したなら "seen":true を足す）'); continue; }
      if (at && rt.status === 'active' && rt.location === at) {
        if (at !== s.location || !follows(s, npcDef(s, id))) { drop('もう、そこにいる'); continue; }
        stay(s, id); // 一緒に来た連れと、着いた所で別れる（家まで送り届けた、など）
        applied.push({ npcFollows: id, value: false });
        continue;
      }
      if (far && went && !at) { // 書きちがいで、人が消えてしまわないように
        if (npcDef(s, id).stays) { drop('その場所を離れない相手'); continue; }
        if (e.away !== true) { drop('その名前の場所は、まだない。「他の場所」にある所なら、そのidで書く。PCの行けない遠くへ行ったなら "away":true を足す'); continue; }
      }
      if (at === s.location) { // 一行のいる所へ来た
        bring(s, id, at);
        applied.push({ npcComes: id });
        for (const n of presentNpcs(s)) { present.set(n.id, n); sight.add(n.id); }
        continue;
      }
      if (at && rt.status === 'gone') { rt.status = 'active'; delete rt.left; delete rt.went; } // よそへ行っていた人が、戻った
      if (e.dead && !earned && neededFoe(s, id)) { drop('手ごわい相手は、判定に勝たなければ倒せない'); continue; }
      if (rt.follows || !bound(s, id)) delete rt.follows; // 話の中で連れになった人は、ここで別れる。シナリオに同行の条件がある人は、また会えばついてくる
      if (e.dead) Object.assign(rt, { status: 'defeated', dead: true, hp: 0 });
      else if (at) rt.location = at;
      else Object.assign(rt, { status: 'gone', left: clockOf(s), ...(went ? { went } : {}) });
      if (far) rt.unseen = true; else delete rt.unseen; // 一行の見ていない所で動いた
      applied.push({ npcLeaves: id, ...(e.dead ? { dead: true } : at ? { to: at } : {}), ...(far ? { afar: true } : {}) });
    } else if ('money' in e) {
      const why = typeof e.for === 'string' ? e.for.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
      const lane = e.money < 0 ? 'out' : e.back === true ? 'back' : 'in';
      const v = Math.max(-Math.min(moneyLeft.out, taker(e).money ?? 0), Math.min(moneyLeft[lane], Math.round(Number(e.money) || 0)));
      if (!v) { drop('金額が0か範囲外'); continue; }
      const cut = Math.abs(Math.round(Number(e.money))) - Math.abs(v); // 上限や所持金で切った分。本文の額とずれるので、次の番のGMに知らせる
      // 売り買いや賭けのお金はもう動いているので、その分は二重に数えない。何の代金か書いてある、別のお金だけを受け付ける
      const { cash, items } = moved(taker(e));
      if (cash.length && settledFor(v, why, cash, items.map((id) => rules.equipment.get(id)?.name ?? ''))) { drop('お金の動きは、この行動の結果に、もう入っている'); continue; }
      moneyLeft[lane] -= Math.abs(v);
      taker(e).money = (taker(e).money ?? 0) + v;
      applied.push({ money: v, ...(why ? { for: why } : {}), ...to(e) });
      if (cut > 0) drop(v < 0 ? `払ったのは${-v}枚だけ（${cut}枚は、所持金か1回の上限を超えた）。残りは、つけにするか、払えなかったことにする` : `受け取ったのは${v}枚だけ（1回の上限）。${lane === 'in' ? '残りは、相手の手持ちが足りなかったことにして、品か借りにする（続けて書き足さない）。預けた・貸した自分のお金だったなら、残りに "back":true を付けて書く' : '残りは、次の番に書く'}`);
    } else {
      drop('使えない効果');
    }
  }
  delete s.touched;
  return { applied, dropped };
}
