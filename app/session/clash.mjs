// PC同士の対決の進行。1段階ずつ進める（画面にも保存先にも触れない。ルールと封の仕組みは engine/pvp.mjs）。
// どの段階も「全員の返事が揃ったか」を clashNeeds で確かめ、手番ロックを持つ端末が stepClash で次へ進める。
// sealed は { 席: { no, hash, seedHash, text?, reroll?, hold?, salt?, vote?, choice?, seed? } }。各席の本人だけが書く。
import { setActor, sanitizeAdjudication, applyNarrationEffects, runEvents } from '../../engine/resolve.mjs';
import {
  sealersOf, checkSeal, checkSeed, mixSeeds, votersOf, allVoters, objectionsLeft, mergeRulings, resolveClash, settleClash,
} from '../../engine/pvp.mjs';
import { seededRng } from '../../engine/dice.mjs';
import { adjudicate } from './turn.mjs';
import { veil } from './outcome.mjs';
import { buildClashNarrationPrompt, splitNarration, parseEffects, resultLines } from './prompts.mjs';

export const STEP_LABEL = {
  seal: '封を締め切っています', open: 'GMが全員の行動を裁定しています', judge: '異議をまとめています', choose: '裁定を決めています', roll: '対決を解決しています',
};

const PVP_MODE = { off: 'なし', zones: 'シナリオが決めた場所でだけ', always: 'どこでも' };
export const modeName = (mode) => PVP_MODE[mode];
/** 参加者どうしで争えるかの決めごとを、ひとことで。 */
export const pvpLabel = (p) => `${PVP_MODE[p.mode]}${p.mode === 'off' ? '' : p.nonLethal ? '（倒されても気絶で止まる）' : '（倒されると死ぬこともある）'}`;
/** 変わる前の決めごと。倒されたときの扱いが同じなら、くり返さない。 */
export const wasLabel = (was, now) => (now.mode !== 'off' && was.nonLethal === now.nonLethal ? PVP_MODE[was.mode] : pvpLabel(was));

const present = (s, id) => !!s.pcs[id] && !s.pcs[id].away;
/** その人が、この回に出した封。 */
export const sealOf = (s, sealed, id) => { const d = sealed[s.seatOf[id]]; return d?.no === s.clash?.no ? d : null; };

/** いまの段階で、まだ返事を待っている人と、進めるのにAIが要るか。対決の最中でなければ null。 */
export function clashNeeds(rules, s, sealed) {
  const c = s.clash;
  if (!c) return null;
  const doc = (id) => sealOf(s, sealed, id);
  const lack = (ids, has) => ids.filter((id) => present(s, id) && !has(doc(id)));
  const kept = Object.keys(c.seals ?? {});
  const acts = c.acts ?? {};
  switch (c.phase) {
    case 'open': return { phase: c.phase, waiting: lack(kept, (d) => typeof d?.salt === 'string'), ai: true };
    case 'judge': {
      // 出した封を開かなかった人は、画面の前にいないとみなして、返事を待たない
      const voters = allVoters(s, acts).filter((id) => !(acts[id]?.missing && kept.includes(id)));
      return { phase: c.phase, waiting: lack(voters, (d) => d?.vote?.done), ai: voters.some((id) => Object.values(doc(id)?.vote?.objections ?? {}).includes('ask')) };
    }
    case 'choose': return { phase: c.phase, waiting: lack(Object.keys(acts).filter((id) => acts[id].options), (d) => Number.isInteger(d?.choice)), ai: false };
    case 'roll': return { phase: c.phase, waiting: lack(kept.filter((id) => !acts[id]?.missing), (d) => typeof d?.seed === 'string'), ai: true };
    default: return { phase: 'seal', waiting: lack(sealersOf(rules, s), (d) => !!d?.hash), ai: false };
  }
}

/** まだ解決していない、ふだんの行動文を片づける。片づけたものを { PCのid: 行動のid } で返す（対決の封の欄へ引き継ぐため）。 */
export function dropMoves(s, moves) {
  const out = {};
  for (const id of s.members) {
    const m = moves[s.seatOf[id]];
    if (!m?.text || m.id === s.done[id]) continue;
    s.done[id] = m.id;
    out[id] = m.id;
  }
  return out;
}

/** 対決の中で、1人の行動を裁定する。異議の再裁定も同じものを使うので、前の裁定のことは伝えない。 */
export function judgeClash({ rules, data, gm, s, log, pid, signal }) {
  const texts = Object.fromEntries(Object.entries(s.clash.acts).filter(([, a]) => a.text && !a.hold).map(([id, a]) => [id, a.text]));
  return adjudicate({ rules, data, gm, s: setActor(structuredClone(s), pid), log, text: s.clash.acts[pid].text, signal, clash: texts });
}

/**
 * 揃っていれば、段階を1つ進める。渡した s は書き換えてよいもの。{ s, entries } か、進めることがなければ null を返す。
 * force なら、返事のない人を待たない（封を開かない人は身を守っただけ、裁定に返事をしない人は承認したことになる）。
 */
export async function stepClash({ rules, s, sealed, force = false, ...x }) {
  const need = clashNeeds(rules, s, sealed);
  if (!need || (need.waiting.length && !force)) return null;
  return STEPS[need.phase]({ rules, s, sealed, c: s.clash, doc: (id) => sealOf(s, sealed, id), onProgress: () => {}, ...x });
}

/**
 * 1人の行動の結果のうち、画面の1行にする要点。hp は直前の全員のHP { PCのid: HP } で、この行動の分だけ動かす。
 *   outcome＝成否　main・foe＝争った2つの判定が rolls の何番目か（なければ −1）　hp＝HPの動き　downs＝倒れた人　notes＝そのほかに起きたこと　rewound＝時を戻して、なかったことにした
 */
function gistOf(res, hp) {
  if (!res) return null;
  const main = res.rolls.indexOf(res.mainRoll);
  const guards = res.rolls.map((r, i) => ({ r, i })).filter(({ r, i }) => i > main && /防御（|防御を/.test(r.label)); // 攻撃を防ぐ判定は、対抗判定とは別に置かれている
  const guard = (guards.find((x) => x.r.success) ?? guards.at(-1))?.i ?? -1;
  const moves = [];
  for (const h of res.rewound ? [] : res.hpChanges) {
    if (h.who !== 'pc' || !h.delta || !(h.pid in hp)) continue;
    moves.push({ pid: h.pid, from: hp[h.pid], to: hp[h.pid] + h.delta });
    hp[h.pid] += h.delta;
  }
  return {
    outcome: res.urgeFailed ? 'urge' : res.outcome, main, foe: res.opposedRoll ? res.rolls.indexOf(res.opposedRoll) : main < 0 ? -1 : guard,
    hp: moves, downs: res.downs.map((d) => ({ pid: d.pid, dead: d.how === 'dead' })), notes: [...res.notes], ...(res.rewound ? { rewound: true } : {}),
  };
}

const STEPS = {
  /** 出された封のハッシュを確定させる。ここから先は書き直せない。 */
  async seal({ rules, s, c, doc }) {
    c.seals = Object.fromEntries(sealersOf(rules, s).map((id) => [id, doc(id)]).filter(([, d]) => d?.hash).map(([id, d]) => [id, { hash: d.hash, seedHash: d.seedHash }]));
    if (!Object.keys(c.seals).length) return null;
    c.phase = 'open';
    return { s, entries: [] };
  },

  /** 開かれた本文を封と照らし合わせ、全員分をGMに裁定させる。 */
  async open({ rules, data, gm, sid, s, c, log, doc, signal }) {
    c.acts = {};
    for (const id of sealersOf(rules, s)) {
      const d = doc(id);
      const ok = c.seals[id] && typeof d?.salt === 'string' && d.text?.length <= 600 && await checkSeal(sid, c.no, id, c.seals[id], d);
      c.acts[id] = ok ? { text: d.text, reroll: d.reroll ?? [], hold: !!d.hold, salt: d.salt } : { missing: true };
    }
    await Promise.all(Object.entries(c.acts).filter(([, a]) => a.text?.trim() && !a.hold).map(async ([pid, a]) => {
      a.adj = await judgeClash({ rules, data, gm, s, log, pid, signal });
    }));
    c.phase = allVoters(s, c.acts).length ? 'judge' : 'roll';
    return { s, entries: [] };
  },

  /** 異議で出た裁定をまとめる。骨組みが食い違ったものは、行動した側に選ばせる。 */
  async judge({ rules, data, gm, s, c, log, doc, signal }) {
    const again = {};
    const asks = [];
    for (const by of allVoters(s, c.acts)) {
      const list = Object.entries(doc(by)?.vote?.objections ?? {}).filter(([pid]) => votersOf(s, pid, c.acts[pid]).includes(by)).slice(0, objectionsLeft(rules, s, by));
      for (const [pid, adj] of list) {
        s.objections = { ...(s.objections ?? {}), [by]: (s.objections?.[by] ?? 0) + 1 };
        if (adj === 'ask') asks.push([pid, by]); else (again[pid] ??= []).push({ by, adj });
      }
    }
    await Promise.all(asks.map(async ([pid, by]) => { const adj = await judgeClash({ rules, data, gm, s, log, pid, signal }); (again[pid] ??= []).push({ by, adj }); }));
    for (const [pid, list] of Object.entries(again)) {
      // 異議を出した端末の裁定も、同じ検証に通す
      const fit = list.map(({ by, adj }) => ({ by, ...sanitizeAdjudication(rules, setActor(structuredClone(s), pid), adj) })).filter((x) => x.adj && !x.problems.length).map(({ by, adj }) => ({ by, adj }));
      c.acts[pid] = mergeRulings(c.acts[pid], fit);
    }
    c.phase = Object.values(c.acts).some((a) => a.options) ? 'choose' : 'roll';
    return { s, entries: [] };
  },

  async choose({ s, c, doc }) {
    for (const [id, a] of Object.entries(c.acts)) {
      if (!a.options) continue;
      a.picked = a.options[doc(id)?.choice] ? doc(id).choice : 0;
      a.adj = a.options[a.picked];
      delete a.options;
    }
    c.phase = 'roll';
    return { s, entries: [] };
  },

  /** 全員の種から乱数を作り、速い順に解決し、ひと続きの場面として描写する。 */
  async roll({ rules, data, gm, sid, s, c, log, moves, doc, signal, onProgress }) {
    const seeds = {};
    for (const id of Object.keys(c.seals)) {
      const seed = doc(id)?.seed;
      if (!c.acts[id]?.missing && await checkSeed(sid, c.no, id, c.seals[id], seed)) seeds[id] = seed;
    }
    const mixed = Object.keys(seeds).length ? await mixSeeds(sid, c.no, seeds) : [...crypto.getRandomValues(new Uint32Array(8))];
    const rng = seededRng(mixed);
    const { no, turn, by, seals, acts } = c;
    const hp = Object.fromEntries(s.members.map((id) => [id, s.pcs[id].state.hp]));
    const { parts: raw, texts } = resolveClash(rules, s, acts, rng);
    const name = (id) => s.pcs[id].name || '名前なし';
    const gists = raw.map(({ res }) => gistOf(res, hp));
    const known = (narration = '') => veil(s, [...log, ...Object.values(acts).map((x) => ({ action: x.text ?? '', narration: '' })), { narration }]); // まだ名前の出ていない人は、名乗る前の呼び方で書く
    const told = raw.map(({ pid, adj, res, void: why, silent }, i) => {
      const { text = '', hold = false, missing = false, first, again, picked } = acts[pid] ?? {};
      return {
        pid, who: name(pid), text, adj, void: why, rolls: res?.rolls ?? [],
        resultText: res ? resultLines(rules, setActor(s, pid), adj ?? {}, res).join(' ／ ') : '', ...(gists[i] ? { gist: gists[i] } : {}),
        ...(hold ? { hold } : {}), ...(missing ? { missing } : {}), ...(silent ? { silent } : {}), ...(again ? { first, again } : {}), ...(picked === undefined ? {} : { picked }),
      };
    });
    const parts = known()(told);
    setActor(s, s.members.find((id) => present(s, id)) ?? s.members[0]);
    const gmTexts = [...(s.pendingGmTexts ?? []), ...texts];
    s.pendingGmTexts = [];
    delete s.untold; // 届かなかった前の描写は、もう頼み直せない（場面が先へ進むため）
    onProgress({ phase: 'GMが結果を描写しています…', parts, narration: '', state: s });

    let narration = '';
    let effects = [];
    try {
      const full = await gm.text(buildClashNarrationPrompt(rules, data, s, log, parts, gmTexts), {
        tier: 'default', signal, onText: ({ text: t }) => onProgress({ narration: splitNarration(t).narration }),
      });
      const sp = splitNarration(full);
      narration = sp.narration;
      effects = parseEffects(sp.effectsText);
    } catch (e) {
      narration = `（描写を用意できませんでした：${e.message}）${gmTexts.length ? '\nまわりで何か起きています。続きは次の場面で出ます。' : ''}`;
      s.pendingGmTexts = gmTexts;
    }
    // 誰が受け取るのかが決まっていない効果と、持ち物を動かす効果（奪い合いはエンジンが済ませている）は使わない
    const fits = (e) => e && typeof e === 'object' && !['handItem', 'handMoney', 'takeItem'].some((k) => k in e) && (!('giveItem' in e || 'money' in e) || s.pcs[e.to]);
    const eff = s.status === 'active' ? applyNarrationEffects(rules, s, effects.filter(fits)) : { applied: [], dropped: [] };
    for (const e of eff.applied) if (('giveItem' in e || 'money' in e) && !e.to) e.to = s.actor;
    const last = raw.filter((p) => p.res).at(-1)?.res;
    const later = last ? runEvents(rules, s, { ...last, moved: null, defeated: [], tamed: [], ending: null }, rng) : [];
    if (later.length) s.pendingGmTexts = [...s.pendingGmTexts, ...later];

    const ended = settleClash(s, raw);
    if (ended) dropMoves(s, moves);
    const entries = [{
      type: 'clash', no, turn, by, narration, parts: known(narration)(told), effects: eff, ended, location: s.location, mixed,
      seals: Object.fromEntries(Object.entries(seals).map(([id, x]) => [id, { ...x, ...(acts[id]?.salt ? { salt: acts[id].salt, reroll: acts[id].reroll, hold: acts[id].hold } : {}), ...(seeds[id] ? { seed: seeds[id] } : {}) }])),
    }];
    if (s.ending && !log.some((e) => e.type === 'ending')) entries.push({ type: 'ending', title: s.ending.title, narration: s.ending.text });
    return { s, entries };
  },
};
