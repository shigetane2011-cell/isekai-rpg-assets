// ひと続きの行動：「荷役庫へ行って、機械に鍵のことを頼む」のように、行動文が何段かに分かれるとき、1回の手番で順に解決するための部品。
// GMは続きの段を then に並べて返す。ここでは、行き先までの道をつなぎ、形とルールを確かめ、選び直しになる所で止める。
// サイコロ・危険・敵の手番は、段ごとに resolve.mjs がふだんどおり扱う。画面にも保存先にも触れない。
import {
  GRIP, sanitizeAdjudication, resolveAction, runEvents, blankResult, exitsOf, presentNpcs, cluesHere, cluesToldOf, follows, isParty, hasHostile, standing, arrive, partyOf, release,
} from './resolve.mjs';
import { evalCond } from './cond.mjs';
import { derivedValues } from './points.mjs';
import { gain } from './gear.mjs';
import { install, placeTo, tidyMove, ROLLED } from './improv.mjs';

/** 1回の手番で進める段の数（通り抜けるだけの場所は数えない）。複数人の卓では、ほかの人の出番を飛ばさないように短くする。 */
const MOST = { solo: 5, party: 2 };
/** 途中を通って1回で行ける、場所の数。 */
const FAR = 4;

/** 今の場所から、通れる出口だけをたどって行ける場所。近い順に [{ id, path: [通る場所のid…, 行き先のid] }]。 */
export function reachable(s, far = FAR) {
  const seen = new Set([s.location]);
  const out = [];
  let edge = [{ id: s.location, path: [] }];
  for (let i = 0; i < far && edge.length; i++) {
    const next = [];
    for (const at of edge) {
      for (const x of s.scenario.locations.find((l) => l.id === at.id)?.exits ?? []) {
        if (seen.has(x.to) || !evalCond(x.condition, s.flags) || !s.scenario.locations.some((l) => l.id === x.to)) continue;
        seen.add(x.to);
        next.push({ id: x.to, path: [...at.path, x.to] });
      }
    }
    out.push(...next);
    edge = next;
  }
  return out;
}

/** 行動の段の列。続きがなければ、その行動だけ。 */
export const stepsOf = (adj) => (adj ? [adj, ...(adj.then ?? [])] : []);

/** 段の呼び名。続きを止めたときに「〜」は、まだしていない、と書くのに使う。移動は、行き先の名前をまだ知らないことがあるので、出口の書き方を使う。 */
export function stepName(s, adj) {
  if (/[うくぐすつぬぶむる]$/.test(adj.summary ?? '') || adj.kind !== 'move') return adj.summary || '続きの行動';
  if (adj.made?.label ?? adj.made?.link?.label) return adj.made.label ?? adj.made.link.label;
  return exitsOf(s).find((x) => x.to === adj.move.to && (x.open || x.hidden === false))?.label ?? '続きの行動'; // まだ見つけていない道の名前は出さない
}

/** 「判定なし」と書いて行き先も添えてあれば、移動として扱う。そのままだと、本文では着いているのに、居場所だけが元のままになる。 */
function walking(s, r) {
  const raw = tidyMove(r);
  const go = raw?.kind === 'no_roll' && !raw.onPc && !raw.stance && !raw.equip && raw.move && typeof raw.move === 'object' && raw.move.to;
  return go && (placeTo(s, raw.move) ?? raw.move.to) !== s.location ? { ...raw, kind: 'move' } : raw;
}

/** 離れた場所への移動を、出口を1つずつ通る段に分ける。途中の段には hop の印を付ける。道がなければそのまま返し、点検に任せる。判定に成功した続きで、よける場所（avoid）が書いてあれば、分けずに、別の道で直に着く。 */
function hops(s, raw, rolled = false) {
  if (raw?.kind !== 'move' || s.clash) return [raw];
  const to = placeTo(s, raw.move) ?? String(raw.move?.to);
  if (exitsOf(s).some((x) => x.to === to && x.open)) return [{ ...raw, move: { ...raw.move, to } }];
  const way = reachable(s, Infinity).find((x) => x.id === to)?.path; // 来た道がつながっていれば、いくら遠くても帰れる
  if (!way || (rolled && raw.move.via && [raw.move.avoid ?? []].flat().some((q) => way.slice(0, -1).includes(placeTo(s, { to: q }))))) return [raw];
  const { power, urges, breaksPact, used, satisfies, cast, ...rest } = raw; // 添えた力や、欠点の衝動は、最初の一歩にだけはたらく。着いた先に出てくる人は、最後の一歩で
  return way.map((id, i) => ({ ...rest, ...(i ? {} : { power, urges, breaksPact, used, satisfies }), ...(i < way.length - 1 ? { summary: '', sets: undefined, hop: true } : { cast }), move: { to: id, ...(raw.move.with ? { with: raw.move.with } : {}), ...(raw.move.without && !i ? { without: raw.move.without } : {}) } }));
}

/** うまくいったものとして、段のあとの状態を下書きする（次の段の点検にだけ使う）。攻撃した相手は倒したものとする。spared なら、まだ立っているものとする。 */
function supposing(rules, s, adj, spared = false) {
  const v = structuredClone(s);
  const res = blankResult(adj.kind);
  if (adj.made) install(v, adj.made);
  if (adj.kind === 'move') { arrive(v, adj.move); res.moved = adj.move.to; }
  for (const f of adj.sets ?? []) v.flags[f] = true;
  if (adj.frees) { release(v, adj.frees); v.loosed = adj.frees; }
  for (const x of adj.trade?.buy ?? []) gain(rules, v.pc, x.id, x.qty, false);
  for (const id of foesOf(adj, 'strike')) if (v.npcs[id] && !spared) v.npcs[id].status = 'defeated'; // 倒せなければ、そこで止まる（whyStop）
  const foe = adj.check?.opponent?.npc;
  if (v.npcs[foe] && (adj.check.aim ?? GRIP[adj.check.skill]) === 'stop') v.npcs[foe].caught = true; // 動きを止めた敵は、続きの移動で連れて行ける
  if (adj.check?.clue) { const c = [...cluesHere(v), ...cluesToldOf(v)].find((x) => x.id === adj.check.clue); if (c?.setsFlag) v.flags[c.setsFlag] = true; }
  try { runEvents(rules, v, res, () => 0.5); } catch { /* 下書きなので、出来事が進められなくても、そのまま点検へ */ }
  return v;
}

/**
 * GMの裁定を、続きの段まで点検する。
 *   adj       点検の済んだ行動。続きがあれば adj.then に並ぶ。続けられない段があれば、その手前で { kind: 'cut', summary, why } を置いて終える
 *   problems  最初の段の問題（あれば、行動そのものが成り立たない）
 *   later     続きの段の問題（最初の段は成り立つので、直らなければ手前までを採る）
 * lenient は、差し戻した後の点検か（来られない人の分などは捨てて、行動だけを通す）。
 */
export function sanitizeSteps(rules, s, raw, { lenient = false } = {}) {
  const own = (r) => walking(s, { ...r, then: undefined, made: undefined, hop: undefined }); // made と hop は、ここで付ける印なので、GMの返事にあっても使わない
  const tally = {}; // 1回の行動で作り足した数は、続きの段まで通して数える
  const inspect = (v, r, rolled) => { const out = sanitizeAdjudication(rules, v, r, { rolled, tally, lenient }); if (r?.hop && out.adj) out.adj.hop = true; return out; };
  const then = Array.isArray(raw?.then) ? raw.then : raw?.then ? [raw.then] : [];
  const [head, ...way] = hops(s, raw && typeof raw === 'object' ? own(raw) : raw);
  const first = inspect(s, head, false);
  if (first.problems.length || s.clash || ['ooc', 'refuse', 'clash'].includes(first.adj.kind)) return { ...first, later: [] };
  const steps = [];
  /** 続けられない段を、訳を付けて置いておく。 */
  const cut = (r, why, stop) => steps.push({ kind: 'cut', summary: String(r?.summary ?? '').slice(0, 120), why, ...(stop ? { stop } : {}) });
  const later = [];
  const most = isParty(s) ? MOST.party : MOST.solo;
  let v = supposing(rules, s, first.adj);
  let alt = isParty(s) || !foesOf(first.adj, 'strike').length ? null : supposing(rules, s, first.adj, true); // 殴った相手に、続けて手を出すとき用
  let rolled = ROLLED.includes(first.adj.kind); // ここまでに、判定に成功していることが前提になっているか
  let tried = !!first.adj.urges?.length; // 欠点の衝動を試すのは、1回の行動で1つ
  const add = (r) => {
    if (r.kind === 'move' && v.pc.state.held && ![first.adj, ...steps].some((x) => x.frees)) { // 抜け出す判定のつもりで、印（frees）を書き忘れたもの
      const last = [first.adj, ...steps].at(-1);
      if (['check', 'contest'].includes(last.kind)) { last.frees = partyOf(v).filter((x) => x.pc === v.pc).map((x) => x.id); release(v, last.frees); v.loosed = last.frees; }
    }
    const asked = tried ? { ...r, urges: [] } : r;
    let { adj, problems } = inspect(v, asked, rolled);
    if (problems.length && alt) {
      const again = inspect(alt, asked, rolled);
      if (!again.problems.length) { ({ adj, problems } = again); v = alt; }
    }
    if (problems.length || !adj) {
      later.push(...problems);
      cut(r, problems[0] ?? '');
      return false;
    }
    steps.push(adj);
    tried ||= !!adj.urges.length;
    rolled ||= ROLLED.includes(adj.kind);
    if (adj.kind === 'clash') return false; // 対決は、全員が伏せて出す
    if (adj.kind === 'rest') rested = true;
    alt = isParty(s) || !foesOf(adj, 'strike').length ? null : supposing(rules, v, adj, true);
    v = supposing(rules, v, adj);
    return true;
  };
  let rested = first.adj.kind === 'rest';
  let ok = way.every(add);
  let n = 1;
  for (const r of then) {
    if (!ok) break;
    if (!r || typeof r !== 'object' || ['ooc', 'refuse'].includes(r.kind)) break;
    if (n >= most || (rested && isParty(s))) { cut(r, '', rested ? 'rest' : 'long'); break; } // 卓では、休んだら一区切り（ほかの人にも、したいことがあるため）
    if (rested) n = most - 1; // 1人なら、休んだあとに、目的の一歩だけは続けてよい
    ok = hops(v, own(r), rolled).every(add);
    n += 1;
  }
  const all = [first.adj, ...steps];
  if (all.some((x) => x.onPc)) for (const x of all) x.visibility = 'all'; // ほかのPCに手を出したら、続きをこっそりしても、相手には分かる
  return { adj: steps.length ? { ...first.adj, then: steps } : first.adj, problems: [], later };
}

/** 続きの段を残して止まった訳。画面と、GMへの説明で共通。 */
export const WHY_STOP = {
  failed: 'うまくいかなかった', danger: '敵がいる', pressed: '敵にはばまれた', hurt: '深い傷を負った', swept: '思わぬ所へ出た', event: '途中で事が起きた', watched: '見張っている者がいる', new: '初めての場所に着いた',
  closed: '今はまだできない', answer: '相手がどうするかで決まる', duel: 'PC同士の争いは、対決として始める', urge: '衝動に負けた', rest: '休んで、一区切りついた', long: 'ひとまず、ここまで', secret: 'みんなで移ると、していたことが知られる',
};

/** こちらを見張っている、敵とまでは言えない相手がいるか。 */
const wary = (s) => presentNpcs(s).some(({ def, rt }) => rt.attitude === 'unfriendly' && !rt.tamed && !follows(s, def));

/** 敵が、手を出してこなかった・出せないか。卓では敵は巡の最後に動くので、動きを封じられているかどうかで見る。 */
const idle = (s, res) => (isParty(s) ? presentNpcs(s).filter(({ rt }) => rt.attitude === 'hostile' && !rt.tamed).every(({ rt }) => rt.stunned > 0) : !res.npcActions.length);

/** その段で手を出す相手。strike なら、攻撃する相手だけ。 */
const foesOf = (adj, only) => [adj.attack?.target, adj.spell?.form === 'attack' && adj.spell.target, ...(only ? [] : [adj.check?.opponent?.npc, adj.spell?.target, adj.power?.target])].flat().filter(Boolean);

/** 敵にやられて、続けるどころではなくなったか：一度にHPの4分の1を失った、半分を切った、朦朧とした、捕まった。 */
function beaten(rules, was, s, res) {
  const lost = was.pc.state.hp - s.pc.state.hp;
  const full = derivedValues(rules, s.pc).hp;
  return (lost > 0 && (lost >= full / 4 || s.pc.state.hp < full / 2)) || res.npcActions.some((x) => x.stunned) || (!!s.pc.state.held && !was.pc.state.held);
}

/** 判定には失敗したが、決めてあったものを失って、先へ進めるか。致命的失敗では、そこで止まる。 */
export const paidFor = (adj, res) => !!adj.anyway && res.outcome === 'failure' && res.mainRoll?.critical !== 'failure';

/** 失うものと引きかえに進むとき。うまくいけば開くはずだった道は開いていないので、次の移動に、よけて通る道を足す。 */
export function squeeze(s, next) {
  const to = next.kind === 'move' && !next.made?.place && !next.made?.link ? s.scenario.locations.find((l) => l.id === next.move.to) : null;
  if (!to || exitsOf(s).find((x) => x.to === to.id)?.open) return next;
  return { ...next, made: { at: to.id, ...next.made, link: { to: to.id, label: `${to.name}へ` } } };
}

/**
 * 段が1つ終わったところで、続きの段 next へ進めない訳。進めるなら null。
 * was と s はこの段の前と後の状態、told はこの段で起きた出来事の文の数、seen はこれまでに行ったことのある場所のid、secret は卓で仲間に隠れてしている行動か、rolled はここまでに判定に成功しているか。
 */
export function whyStop(rules, was, s, adj, res, next, { told = 0, seen = new Set(), secret = false, rolled = false } = {}) {
  if (s.status !== 'active' || res.rewound || !standing(s.pc)) return 'over';
  if (res.urgeFailed) return 'urge';
  if (!['success', 'hit'].includes(res.outcome) && !paidFor(adj, res)) return 'failed';
  if (hasHostile(s) && !(next.kind === 'move' && adj.kind !== 'move' && idle(s, res))) { // 動きを封じるなどして手を出されなかったのなら、その隙に離れられる
    if (isParty(s)) return 'danger'; // 卓では、ほかの人の番もあるので1つずつ
    if (beaten(rules, was, s, res)) return 'pressed';
    // 敵のいる所に着いた・攻撃した敵がまだ立っているなら、選び直しになる。その敵に続けて手を出すつもりだったときは別
    if ((adj.kind === 'move' || foesOf(adj, 'strike').length) && !foesOf(next).some((id) => presentNpcs(s).some((x) => x.id === id && x.rt.attitude === 'hostile'))) return 'danger';
  }
  if (s.location !== (adj.kind === 'move' ? adj.move.to : was.location)) return 'swept';
  if (s.pc.state.hp < was.pc.state.hp && s.pc.state.hp < derivedValues(rules, s.pc).hp / 2) return 'hurt';
  if (adj.onPc) return 'answer';
  if (next.kind === 'clash') return 'duel';
  if (next.kind === 'cut') return next.stop ?? 'closed';
  if (isParty(s) && secret && next.kind === 'move') return 'secret';
  if (adj.kind === 'rest' && told) return 'event';
  if (adj.kind === 'move' && next.kind === 'move') { // 通り抜けるつもりの場所。初めての所で何かあれば、足を止める
    if (told) return 'event';
    if (!seen.has(s.location) && wary(s)) return 'watched';
    if (!seen.has(s.location) && isParty(s)) return 'new';
  }
  return sanitizeAdjudication(rules, s, next, { rolled }).problems.length ? 'closed' : null;
}

/** 続きの段を解決する。前の段と合わせて1回の行動なので、死に戻りは最初の段の前へ戻り、卓の手番も1回分しか使わない。before は最初の段の前の控え。 */
export const resolveNext = (rules, s, adj, rng, reroll, before) => resolveAction(rules, s, adj, rng, reroll, { before }, true);

/** 結果の中の、並べて足していける欄。 */
const LISTS = ['rolls', 'hpChanges', 'mpChanges', 'defeated', 'npcActions', 'allyActions', 'revealed', 'notes', 'events', 'hazards', 'downs', 'tamed'];
/** あとから起きたこと（巡の終わり・描写のあとの出来事）を、段の結果に足す。 */
export function addResult(res, more) {
  for (const k of LISTS) if (more[k]?.length) res[k] = [...(res[k] ?? []), ...more[k]];
  if (more.rewound) Object.assign(res, { rewound: more.rewound, rewinder: more.rewinder, moved: null, defeated: [], revealed: [] });
}

/** 段ごとの結果を1つにまとめる。段が1つなら、その結果をそのまま返す。 */
export function joinResults(done) {
  if (done.length === 1) return done[0].res;
  const last = done.at(-1).res;
  const all = (k) => done.flatMap((x) => x.res[k] ?? []);
  return { ...last, ...Object.fromEntries(LISTS.map((k) => [k, all(k)])), moved: done.map((x) => x.res.moved).filter(Boolean).at(-1) ?? null, before: done[0].res.before, steps: done };
}
