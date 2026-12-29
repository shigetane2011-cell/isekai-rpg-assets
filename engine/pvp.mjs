// PC同士の対決の進み方。画面にも保存先にもAIにも触れない、純粋なES module（ブラウザ・Node 両対応）。
//
// 対決の間、行動は次の段階を踏む。どの段階も s.clash に置き、手番ロックを持つ端末だけが進める。
//   seal    全員が行動に封をして出す（ハッシュだけを見せる）
//   open    ハッシュを確定させ、本文を開く。誰かの本文を見てから、自分の行動を変えることはできない
//   judge   GMの裁定を全員に見せる。関わる人は承認するか、異議を申し立てる
//   choose  異議の結果、技能が食い違ったとき、行動した側が2案から選ぶ
//   roll    裁定が決まってから乱数の種を開く。種も封をしてあるので、出目を見てから異議を言うことはできない
// すべて揃ったら resolveClash が、速い順に解決する。
import {
  partyOf, standing, waitingFor, setActor, clashIn, pcTargets, pvpHere, canAct, isPc,
  sanitizeAdjudication, resolveAction, passTurn, rerollFrom, runEvents, pcCombat, currentLocation,
} from './resolve.mjs';
import { rerollChoices } from './powers.mjs';
import { seededRng } from './dice.mjs';

export const PHASES = ['seal', 'open', 'judge', 'choose', 'roll'];

// ---------- 封と種 ----------

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
const secret = () => hex(crypto.getRandomValues(new Uint8Array(16)));
/** 封の中身。誰の・どの回の封かを混ぜるので、ほかの人の封を写しても通らない。 */
const sealText = (sid, no, pid, x) => JSON.stringify(['act', sid, no, pid, x.salt, x.text, x.reroll ?? [], !!x.hold]);
const seedText = (sid, no, pid, seed) => JSON.stringify(['seed', sid, no, pid, seed]);

/** 行動に封をする。open は手元に置き、hashes だけを見せる。hold は「何もせず身を守る」。 */
export async function makeSeal(sid, no, pid, { text = '', reroll = [], hold = false }) {
  const open = { text, reroll, hold, salt: secret(), seed: secret() };
  return { open, hashes: { hash: hex(await sha256(sealText(sid, no, pid, open))), seedHash: hex(await sha256(seedText(sid, no, pid, open.seed))) } };
}
export async function checkSeal(sid, no, pid, hashes, x) {
  return typeof x?.salt === 'string' && typeof x.text === 'string' && hex(await sha256(sealText(sid, no, pid, x))) === hashes?.hash;
}
export async function checkSeed(sid, no, pid, hashes, seed) {
  return typeof seed === 'string' && hex(await sha256(seedText(sid, no, pid, seed))) === hashes?.seedHash;
}
/** 全員の種を合わせて、1つの乱数の種（32bit整数8個）にする。 */
export async function mixSeeds(sid, no, seeds) {
  const b = await sha256(JSON.stringify(['mix', sid, no, Object.entries(seeds).sort(([a], [c]) => (a < c ? -1 : 1))]));
  return Array.from({ length: 8 }, (_, i) => ((b[i * 4] << 24) | (b[i * 4 + 1] << 16) | (b[i * 4 + 2] << 8) | b[i * 4 + 3]) >>> 0);
}

/** 記録に残った封と種が、本当に合っているかを後から確かめる。合わない人の id を返す。 */
export async function auditClash(sid, e) {
  const bad = [];
  for (const [pid, seal] of Object.entries(e.seals ?? {})) {
    const x = { text: e.parts?.find((p) => p.pid === pid)?.text, ...seal };
    if (x.salt && !(await checkSeal(sid, e.no, pid, x, x))) bad.push(pid);
    else if (x.seed && !(await checkSeed(sid, e.no, pid, x, x.seed))) bad.push(pid);
  }
  const seeds = Object.fromEntries(Object.entries(e.seals ?? {}).filter(([, x]) => x.seed).map(([pid, x]) => [pid, x.seed]));
  const mixed = await mixSeeds(sid, e.no, seeds);
  return { bad, seedOk: JSON.stringify(mixed) === JSON.stringify(e.mixed) };
}

// ---------- 始まりと終わり ----------

/** いま対決を始められない理由。始められるなら null。 */
export function whyNoClash(rules, s, id) {
  if (s.status !== 'active' || !standing(s.pcs[id])) return '今は始められない';
  if (s.clash) return 'もう対決の最中';
  if (!pvpHere(s)) return 'ここではPC同士で争えない';
  if (partyOf(s).filter((x) => standing(x.pc)).length < 2) return '相手がいない';
  if (s.fled?.[id] === s.location) return 'この場面では、もう相手に手を出せない（逃げ足の代償）';
  if (!canAct(rules, s, id)) return '自分の番になったら始められる';
  return null;
}

const nextRound = (s, clash) => { s.clashNo = (s.clashNo ?? 0) + 1; s.clash = { ...clash, no: s.clashNo, phase: 'seal' }; };

/** 対決を始める。この巡は最初からやり直しになり、全員が封をして行動を出す。 */
export function startClash(s, by) {
  s.acted = [];
  nextRound(s, { by, turn: 1, out: [] });
}

/** この回に封を出すPC。 */
export const sealersOf = (rules, s) => {
  const inIt = new Set(clashIn(s).map((x) => x.id));
  return waitingFor(rules, s).filter((id) => inIt.has(id));
};

/** ひと巡が終わった。続けるか、終わるか。終わったなら、その訳を返す。 */
export function settleClash(s, parts) {
  const fought = parts.some((p) => pcTargets(s, p.adj).length);
  const why = s.status === 'down' ? 'settled' : s.status !== 'active' ? 'over' : !pvpHere(s) ? 'moved' : clashIn(s).length < 2 ? 'settled' : !fought ? 'calm' : null;
  if (why) { delete s.clash; return why; }
  const { by, turn, out } = s.clash;
  nextRound(s, { by, turn: turn + 1, out });
  return null;
}

// ---------- 裁定と異議 ----------

/** 承認か異議を求める相手。PC同士が関わる裁定と「できない」とされた行動だけ、行動した本人と手を出された側に聞く。 */
export function votersOf(s, pid, ruling) {
  const adj = ruling?.adj;
  if (!adj) return [];
  const foes = pcTargets(s, adj);
  return foes.length || adj.kind === 'refuse' ? [pid, ...foes] : [];
}
export const allVoters = (s, rulings) => [...new Set(Object.entries(rulings).flatMap(([pid, r]) => votersOf(s, pid, r)))].filter((id) => s.pcs[id] && !s.pcs[id].away);

export const objectionsLeft = (rules, s, id) => Math.max(0, rules.core.pvp.objectionsPerSession - (s.objections?.[id] ?? 0));

const ruled = (adj) => adj.check ?? adj.attack ?? adj.spell ?? (adj.kind === 'power' ? adj.power : null);
/** 修正値・理由・当てはまる特徴を除いた、裁定の骨組み。これが違えば「技能が食い違った」とみなす。 */
function shapeOf(adj) {
  const { modifier: _m, modifierReason: _r, appliedTraits: _t, summary: _s, clue: _c, ...rest } = ruled(adj) ?? {};
  if (rest.opponent) rest.opponent = { npc: rest.opponent.npc, skill: rest.opponent.skill };
  return JSON.stringify([adj.kind, rest, adj.kind === 'power' ? null : adj.power?.id ?? null]);
}

/**
 * 最初の裁定と、異議で出た裁定をまとめる。骨組みが同じなら修正値を平均し（0の方向へ丸める）、違えば行動した側に選ばせる。
 * 平均するとき、当てはまる特徴は、多く挙げた裁定のほうを採る（見落とされた特徴が、異議を出しても効かないままにならないように）。
 * again は [{ by, adj }]。返り値は { adj } か { options: [adj, …] }。どちらも元の裁定を first / again に残す。
 */
export function mergeRulings(ruling, again) {
  if (!again.length) return ruling;
  const { adj: first } = ruling;
  const all = [first, ...again.map((x) => x.adj)];
  const kept = { ...ruling, first, again };
  const shapes = [...new Set(all.map(shapeOf))];
  const mean = (list) => {
    const mods = list.map((a) => ruled(a)?.modifier ?? 0);
    const m = Math.trunc(mods.reduce((x, y) => x + y, 0) / mods.length) || 0;
    const adj = structuredClone(list[0]);
    const r = ruled(adj);
    const most = (get) => list.map((a) => get(ruled(a))).filter((x) => x?.length).sort((x, y) => y.length - x.length)[0];
    const [mine, his] = [most((x) => x?.appliedTraits), most((x) => x?.opponent?.appliedTraits)];
    if (mine) r.appliedTraits = structuredClone(mine);
    if (his) r.opponent.appliedTraits = structuredClone(his);
    if (r && new Set(mods).size > 1) Object.assign(r, { modifier: m, modifierReason: `${mods.map((v) => (v > 0 ? `+${v}` : v)).join(' と ')} の平均${r.modifierReason ? `（${r.modifierReason}）` : ''}` });
    return adj;
  };
  if (shapes.length === 1) return { ...kept, adj: mean(all) };
  return { ...kept, options: shapes.map((k) => mean(all.filter((a) => shapeOf(a) === k))) };
}

// ---------- 解決 ----------

/** 争い以外の、まだ済んでいない行動。対抗判定の「止める」で防げる。 */
const stoppable = (s, adj) => !!adj && !['refuse', 'ooc', 'attack', 'power'].includes(adj.kind) && !(adj.kind === 'spell' && ['attack', 'hold'].includes(adj.spell.form)) && !pcTargets(s, adj).length;

/**
 * 決まった裁定を、速い順に解決する。s を書き換え、[{ pid, adj, res, void }] と、起きた出来事の文を返す。
 * acts は { PCのid: { text, reroll, hold, adj } }。封を開かなかった人・何もしない人は、身を守るだけになる。
 */
export function resolveClash(rules, s, acts, rng) {
  const order = sealersOf(rules, s);
  const parts = [];
  const texts = [];
  const round = s.round;
  s.acted = partyOf(s).map((x) => x.id).filter((id) => !order.includes(id));
  // 身を引いている人は、敵にも狙われない
  for (const id of s.clash.out) if (s.pcs[id]) s.pcs[id].state.stance = { guard: '身を引いたこと', defense: 0 };
  delete s.clash.stopped;
  delete s.touched;
  const running = () => s.status === 'active' && s.round === round && s.clash;
  const add = (part) => { parts.push(part); if (part.res) texts.push(...runEvents(rules, s, part.res, rng)); };
  // 動かなかった人は、守りに徹したことになる
  const hold = (id, why, adj = null) => {
    s.pcs[id].state.stance = { ...(s.pcs[id].state.stance ?? {}), defense: rules.core.combat.allOutDefense };
    add({ pid: id, adj, void: why, res: passTurn(rules, s, id, rng) });
  };

  for (const [i, id] of order.entries()) {
    if (!running()) break;
    if (!standing(s.pcs[id]) || s.pcs[id].away) { parts.push({ pid: id, adj: acts[id]?.adj ?? null, void: '動く前に倒れた', res: null }); continue; }
    const a = acts[id];
    setActor(s, id);
    if (!a?.adj || a.hold) { hold(id, a?.missing ? '封が開かれなかったので、身を守った' : null); continue; }
    if (['refuse', 'ooc'].includes(a.adj.kind)) { hold(id, a.adj.reason || a.adj.question || 'それはできなかった', a.adj); continue; }
    if (s.clash.stopped?.[id]) { hold(id, `${s.clash.stopped[id]}に止められた`, a.adj); continue; }
    // 先に動いた人の行動で、できなくなっていないか
    const { problems } = sanitizeAdjudication(rules, s, a.adj);
    if (problems.length) { hold(id, `できなくなった（${problems[0]}）`, a.adj); continue; }
    s.clash.stoppable = order.slice(i + 1).filter((x) => standing(s.pcs[x]) && stoppable(s, acts[x]?.adj) && !acts[x].hold);
    add({ pid: id, adj: a.adj, void: null, res: act(rules, s, a, rng) });
  }
  // 途中で起こされた人などが残っていれば、何もせずに巡を終える
  while (running() && waitingFor(rules, s).length) add({ pid: waitingFor(rules, s)[0], adj: null, void: null, silent: true, res: passTurn(rules, s, waitingFor(rules, s)[0], rng) });
  // 先の行動で巡が終わると、残りの人には番が回らない
  for (const id of order) if (!parts.some((p) => p.pid === id)) parts.push({ pid: id, adj: acts[id]?.adj ?? null, void: standing(s.pcs[id]) ? '動く前に、ことが決した' : '動く前に倒れた', res: null });
  if (s.clash) { delete s.clash.stoppable; delete s.clash.stopped; }
  return { parts, texts };
}

/** 1人の行動を解決する。失敗を振り直す力は、封をするときに「失敗したら使う」と書いてあれば使う。 */
function act(rules, s, a, rng) {
  const before = structuredClone(s);
  let res = resolveAction(rules, s, a.adj, rng);
  const versus = pcTargets(before, a.adj).length > 0;
  for (const id of a.reroll ?? []) {
    const o = rerollChoices(rules, before.pc, res).find((x) => x.id === id);
    if (!o) continue;
    const again = structuredClone(before);
    // PCに手を出す判定では、成功に変える力も振り直しになる
    const force = o.force && !(versus && o.eff.pc?.force === false);
    res = resolveAction(rules, again, a.adj, rng, rerollFrom(res, { ...o, force }));
    for (const k of Object.keys(s)) delete s[k];
    Object.assign(s, again);
  }
  return res;
}

/** 判定の前に見せる、目標値の見込み。振らない行動は null。 */
export function forecast(rules, s, pid, adj) {
  const v = setActor(structuredClone(s), pid);
  if (!v.clash) v.clash = { out: [] };
  let seen = null;
  const quiet = () => 0.5; // 目標値だけを知りたいので、出目は何でもよい
  try { seen = resolveAction(rules, v, { ...adj, urges: [], breaksPact: false }, quiet); } catch { return null; }
  const target = pcTargets(s, adj)[0];
  const foe = target ? pcCombat(rules, s.pcs[target]) : null;
  const guard = adj.kind === 'attack' && foe ? Math.max(foe.dodge, foe.block ?? 0, rules.equipment.get(adj.attack.weapon)?.ranged ? 0 : foe.parry ?? 0) : seen.opposedRoll?.effective ?? null;
  return seen.mainRoll ? { effective: seen.mainRoll.effective, against: target ? guard : null } : null;
}

// ---------- 契約 ----------

/** 持ちかけられた契約に答える。同意すれば、2人とも縛られる。 */
export function answerPact(s, offer, yes) {
  const o = (s.offers ?? []).find((x) => x.from === offer.from && x.to === offer.to && x.text === offer.text);
  if (!o) return false;
  s.offers = s.offers.filter((x) => x !== o);
  if (yes) s.pacts = [...(s.pacts ?? []), { npc: null, pid: o.from, with: o.to, text: o.text }];
  return true;
}

export const placeName = (s) => currentLocation(s)?.name ?? '';
export { isPc };
