// ひと続きの行動：「荷役庫へ行って、機械に鍵のことを頼む」のように、行動文が何段かに分かれるとき、1回の手番で順に解決するための部品。
// GMは続きの段を then に並べて返す。ここでは、行き先までの道をつなぎ、形とルールを確かめ、選び直しになる所で止める。
// サイコロ・危険・敵の手番は、段ごとに resolve.mjs がふだんどおり扱う。画面にも保存先にも触れない。
import {
  sanitizeAdjudication, resolveAction, runEvents, blankResult, exitsOf, presentNpcs, currentLocation, isParty, hasHostile, standing, moveTo, evalCond,
} from './resolve.mjs';
import { derivedValues } from './points.mjs';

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
  if (/[うくぐすつぬぶむる]$/.test(adj.summary ?? '')) return adj.summary;
  return (adj.kind === 'move' ? exitsOf(s).find((x) => x.to === adj.move.to)?.label : adj.summary) || '続きの行動';
}

/** 離れた場所への移動を、出口を1つずつ通る段に分ける。道がなければそのまま返し、点検に任せる。 */
function hops(s, raw) {
  if (raw?.kind !== 'move' || s.clash) return [raw];
  const to = String(raw.move?.to);
  if (exitsOf(s).some((x) => x.to === to && x.open)) return [raw];
  const way = reachable(s).find((x) => x.id === to)?.path;
  if (!way) return [raw];
  const { power, ...rest } = raw; // 添えた力は、最初の一歩にはたらく
  return way.map((id, i) => ({ ...rest, ...(i ? {} : power ? { power } : {}), ...(i < way.length - 1 ? { summary: '', sets: undefined } : {}), move: { to: id } }));
}

/** うまくいったものとして、段のあとの状態を下書きする（次の段の点検にだけ使う）。 */
function supposing(rules, s, adj) {
  const v = structuredClone(s);
  const res = blankResult(adj.kind);
  if (adj.kind === 'move') { moveTo(v, adj.move.to); res.moved = adj.move.to; }
  for (const f of adj.sets ?? []) v.flags[f] = true;
  if (adj.check?.clue) { const c = currentLocation(v).clues?.find((x) => x.id === adj.check.clue); if (c?.setsFlag) v.flags[c.setsFlag] = true; }
  try { runEvents(rules, v, res, () => 0.5); } catch { /* 下書きなので、出来事が進められなくても、そのまま点検へ */ }
  return v;
}

/**
 * GMの裁定を、続きの段まで点検する。
 *   adj       点検の済んだ行動。続きがあれば adj.then に並ぶ。続けられない段があれば、その手前で { kind: 'cut', summary, why } を置いて終える
 *   problems  最初の段の問題（あれば、行動そのものが成り立たない）
 *   later     続きの段の問題（最初の段は成り立つので、直らなければ手前までを採る）
 */
export function sanitizeSteps(rules, s, raw) {
  const then = Array.isArray(raw?.then) ? raw.then : raw?.then ? [raw.then] : [];
  const [head, ...way] = hops(s, raw && typeof raw === 'object' ? { ...raw, then: undefined } : raw);
  const first = sanitizeAdjudication(rules, s, head);
  if (first.problems.length || s.clash || ['ooc', 'refuse', 'clash', 'rest'].includes(first.adj.kind)) return { ...first, later: [] };
  const steps = [];
  const later = [];
  const most = isParty(s) ? MOST.party : MOST.solo;
  let v = supposing(rules, s, first.adj);
  const add = (r) => {
    const { adj, problems } = sanitizeAdjudication(rules, v, r);
    if (problems.length || !adj) {
      later.push(...problems);
      steps.push({ kind: 'cut', summary: String(r?.summary ?? '').slice(0, 120), why: problems[0] ?? '' });
      return false;
    }
    steps.push(adj);
    if (['clash', 'rest'].includes(adj.kind)) return false; // 対決は全員が伏せて出す。休んだら、そこで一区切り
    v = supposing(rules, v, adj);
    return true;
  };
  let ok = way.every(add);
  let n = 1;
  for (const r of then) {
    if (!ok || n >= most) break;
    if (!r || typeof r !== 'object' || ['ooc', 'refuse'].includes(r.kind)) break;
    ok = hops(v, { ...r, then: undefined }).every(add);
    n += 1;
  }
  return { adj: steps.length ? { ...first.adj, then: steps } : first.adj, problems: [], later };
}

/** 続きの段を残して止まった訳。画面と、GMへの説明で共通。 */
export const WHY_STOP = {
  failed: 'うまくいかなかった', danger: '敵がいる', hurt: '深い傷を負った', swept: '思わぬ所へ出た', event: '途中で事が起きた', watched: '見張っている者がいる', new: '初めての場所に着いた',
  closed: '今はまだできない', duel: 'PC同士の争いは、対決として始める', urge: '衝動に負けた',
};

/** こちらを見張っている、敵とまでは言えない相手がいるか。 */
const wary = (s) => presentNpcs(s).some(({ def, rt }) => rt.attitude === 'unfriendly' && !rt.tamed && !(def.follow && evalCond(def.follow, s.flags)));

/**
 * 段が1つ終わったところで、続きの段 next へ進めない訳。進めるなら null。
 * was と s はこの段の前と後の状態、told はこの段で起きた出来事の文の数、seen はこれまでに行ったことのある場所のid。
 */
export function whyStop(rules, was, s, adj, res, next, { told = 0, seen = new Set() } = {}) {
  if (s.ending || s.status !== 'active' || res.rewound || !standing(s.pc)) return 'over';
  if (res.urgeFailed) return 'urge';
  if (!['success', 'hit'].includes(res.outcome)) return 'failed';
  // 敵がいれば1つずつ。ただし、動きを封じるなどして手を出されなかったのなら、その隙に離れるところまでは続けられる
  if (hasHostile(s) && !(next.kind === 'move' && adj.kind !== 'move' && !res.npcActions.length)) return 'danger';
  if (s.location !== (adj.kind === 'move' ? adj.move.to : was.location)) return 'swept';
  if (s.pc.state.hp < was.pc.state.hp && s.pc.state.hp < derivedValues(rules, s.pc).hp / 2) return 'hurt';
  if (next.kind === 'clash') return 'duel';
  if (next.kind === 'cut') return 'closed';
  if (adj.kind === 'move' && next.kind === 'move') { // 通り抜けるつもりの場所。初めての所で何かあれば、足を止める
    if (told) return 'event';
    if (!seen.has(s.location) && wary(s)) return 'watched';
    if (!seen.has(s.location) && isParty(s)) return 'new';
  }
  return sanitizeAdjudication(rules, s, next).problems.length ? 'closed' : null;
}

/** 続きの段を解決する。前の段と合わせて1回の行動なので、死に戻りは最初の段の前へ戻り、卓の手番も1回分しか使わない。before は最初の段の前の控え。 */
export const resolveNext = (rules, s, adj, rng, reroll, before) => resolveAction(rules, s, adj, rng, reroll, { before });

/** 段ごとの結果を1つにまとめる。段が1つなら、その結果をそのまま返す。 */
export function joinResults(done) {
  if (done.length === 1) return done[0].res;
  const last = done.at(-1).res;
  const all = (k) => done.flatMap((x) => x.res[k] ?? []);
  const lists = ['rolls', 'hpChanges', 'mpChanges', 'defeated', 'npcActions', 'allyActions', 'revealed', 'notes', 'events', 'hazards', 'downs', 'tamed'];
  return { ...last, ...Object.fromEntries(lists.map((k) => [k, all(k)])), moved: done.map((x) => x.res.moved).filter(Boolean).at(-1) ?? null, before: done[0].res.before, steps: done };
}
