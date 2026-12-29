// 転生技能のうち、回数・代償・自動の働きを持つものの帳簿。
// 使った回数、残っている反動（印）、借りた技能は pc.state に置き、ここの関数だけが書き換える。
// AIは「どの技能を使ったか」を答えるだけで、残り回数も代償もここで確かめる。ブラウザ・Node 両対応の純粋なES module。

import { activeGear, isExpendable, coins } from './gear.mjs';

/** キャラクターが持つ特徴・転生技能のうち、指定の種類の効果を持つもの。 */
export function ownedEffect(rules, pc, type) {
  const out = [];
  for (const e of [...(pc.traits ?? []), ...(pc.reincarnation ?? [])]) {
    const def = rules.traits.get(e.id) ?? rules.reincarnation.get(e.id);
    for (const eff of def?.effects ?? []) if (eff.type === type) out.push({ def, entry: e, eff });
  }
  return out;
}

/** コードが振る判定（重傷の朦朧・意識・死亡・危険・衝動）への、特徴による修正の合計。 */
export const checkBonus = (rules, pc, target) => total(checkParts(rules, pc, target));

/** 上と同じ修正を、効いた特徴ごとに分けたもの [{ n: 名前, v }]。判定の札に、何が効いたかを出すため。 */
export const checkParts = (rules, pc, target) => traitParts(rules, pc, 'check', (eff) => eff.target === target);

const traitParts = (rules, pc, type, hit) => ownedEffect(rules, pc, type).filter(({ eff }) => hit(eff))
  .map(({ def, entry, eff }) => ({ n: def.name, v: eff.value * (eff.perLevel ? entry.level ?? def.minLevel ?? 1 : 1) }));
const total = (parts) => parts.reduce((n, x) => n + x.v, 0);

/** 心身への働きかけや場所の危険に耐える判定への、特徴の修正。against（毒・魔法など）が1つでも重なる特徴を足す。 */
export const resistBonus = (rules, pc, kinds) => total(resistParts(rules, pc, kinds));

/** 上と同じ修正を、効いた特徴と品物ごとに分けたもの。品物は、いちばん効くもの1つだけ。 */
export function resistParts(rules, pc, kinds = []) {
  if (!kinds.length) return [];
  const hit = (x) => x.against?.some((k) => kinds.includes(k));
  const items = activeGear(rules, pc).filter(({ def }) => !isExpendable(def)).flatMap(({ def }) => (def.bonus ?? []).filter(hit).map((b) => ({ n: def.name, v: b.value }))).filter((x) => x.v > 0);
  const best = items.sort((x, y) => y.v - x.v)[0];
  return [...traitParts(rules, pc, 'situational', hit), ...(best ? [best] : [])];
}

/** 落下などの傷を軽くする特徴（身軽）を持つか。kinds は、その危険の種類。 */
export const softens = (rules, pc, kinds = []) => ownedEffect(rules, pc, 'soften').some(({ eff }) => eff.against.some((k) => kinds.includes(k)));

/** 1つの冒険での残り回数。回数の決まりがなければ null。 */
export function usesLeft(pc, id, eff) {
  if (!eff.uses) return null;
  return Math.max(0, eff.uses - (pc.state?.used?.[id] ?? 0));
}

export function markUsed(pc, id) {
  pc.state.used = { ...(pc.state.used ?? {}), [id]: (pc.state.used?.[id] ?? 0) + 1 };
}

/** 自分の意思で使う転生技能の一覧（AIに渡す用・画面用）。 */
export function powersOf(rules, pc) {
  return ownedEffect(rules, pc, 'power').map(({ def, eff }) => ({ id: def.id, name: def.name, def, eff, left: usesLeft(pc, def.id, eff) }));
}

// ---------- GMが使う、回数のある特徴 ----------
// 直感・神の加護・不運のように、効き目はGMの描写で出るが、回数に決まりがあるもの。裁定の used に id が来たら数える。

const PER = { scene: 'この場面', day: '今日', session: 'この冒険' };
/** 回数のある特徴の一覧 [{ id, name, what, left, span }]。 */
export function gmUses(rules, pc) {
  return ownedEffect(rules, pc, 'gmUse').map(({ def, eff }) => ({ id: def.id, name: def.name, what: eff.what, span: PER[eff.per], per: eff.per, left: Math.max(0, eff.uses - (pc.state?.used?.[`gm:${def.id}`] ?? 0)) }));
}
/** 場面が変わった・一晩たったときに、使った回数を戻す。 */
export function renewGmUses(rules, pc, spans) {
  for (const x of gmUses(rules, pc)) if (spans.includes(x.per) && pc.state.used?.[`gm:${x.id}`]) pc.state.used = { ...pc.state.used, [`gm:${x.id}`]: 0 };
}

/** 断っている物（依存症）。断って一晩たつごとに行動の判定が−1、最大で−3。使えば元に戻り、その晩は数えない。 */
const cravingName = (def, entry) => `${entry.detail || def.name}を断っている`;
export function crave(rules, pc) {
  if (pc.state.satisfied) { delete pc.state.satisfied; return; }
  for (const { def, entry, eff } of ownedEffect(rules, pc, 'craving')) {
    const name = cravingName(def, entry);
    const n = Math.min(eff.max, 1 - ((pc.state.marks ?? []).find((m) => m.name === name)?.mods.roll ?? 0));
    addMark(pc, { name, until: 'use', mods: { roll: -n } });
  }
}
/** 断っていた物を使った。消えた印の名前を返す。 */
export function satisfy(rules, pc) {
  const names = ownedEffect(rules, pc, 'craving').map(({ def, entry }) => cravingName(def, entry)).filter((n) => (pc.state.marks ?? []).some((m) => m.name === n));
  pc.state.marks = (pc.state.marks ?? []).filter((m) => !names.includes(m.name));
  pc.state.satisfied = true;
  return names;
}

/** 代償と回数を短い文にする。 */
export function costLine(eff, world) {
  return [eff.uses ? `1つの冒険で${eff.uses}回` : null, eff.mp ? `MP${eff.mp}` : null, eff.hp ? `HP${eff.hp}` : null, eff.money ? coins(world, eff.money) : null].filter(Boolean).join('・');
}

/** 使えない理由。使えるなら null。extraMp は同じ行動で使う魔法のMP。 */
export function whyNot(pc, p, extraMp = 0, world = null) {
  const { eff } = p;
  if (p.left === 0) return `「${p.name}」はこの冒険ではもう使えない`;
  if ((eff.mp ?? 0) + extraMp > pc.state.mp) return `「${p.name}」を使うMPが足りない（必要 ${(eff.mp ?? 0) + extraMp}、残り ${pc.state.mp}）`;
  if (eff.hp && pc.state.hp <= eff.hp) return `「${p.name}」の代償に体が耐えられない（HPが${eff.hp}より多く必要）`;
  if (eff.money && (pc.money ?? 0) < eff.money) return `「${p.name}」に使うお金が足りない（${coins(world, eff.money)}要る）`;
  return null;
}

/** 代償を払い、回数を数える。 */
export function pay(pc, p, res, world = null) {
  const { eff } = p;
  if (eff.uses) markUsed(pc, p.id);
  if (eff.mp) { pc.state.mp -= eff.mp; res.mpChanges.push({ who: 'pc', delta: -eff.mp }); }
  if (eff.hp) { pc.state.hp -= eff.hp; res.hpChanges.push({ who: 'pc', delta: -eff.hp, why: `${p.name}の代償` }); }
  if (eff.money) { pc.money -= eff.money; res.notes.push(`${coins(world, eff.money)}を払った`); }
}

// ---------- 印（反動や一時的な強化） ----------
// { name, until: 'next' | 'rounds' | 'night' | 'session' | 'use', left, mods: { roll, will, ... } }
// use は、断っている物を使うまで残る印（依存症）。
// roll は自分の行動の判定に、ほかは同じ名前の派生値に足す（engine/points.mjs が読む）。

export function addMark(pc, { name, until, rounds, mods }) {
  const left = until === 'next' ? 1 : until === 'rounds' ? rounds ?? 1 : null;
  pc.state.marks = [...(pc.state.marks ?? []).filter((m) => m.name !== name), { name, until, left, mods: mods ?? {} }];
}

/** 行動の判定に足す修正の合計。 */
export const rollMod = (pc) => (pc.state.marks ?? []).reduce((n, m) => n + (m.mods.roll ?? 0), 0);

/** 行動を1回終えた。行動の前からあった印だけを減らす。 */
export function tickMarks(pc, before) {
  pc.state.marks = (pc.state.marks ?? [])
    .map((m) => (before.includes(m) && m.left !== null ? { ...m, left: m.left - 1 } : m))
    .filter((m) => m.left === null || m.left > 0);
}

/** 一晩たった。一晩で消えるもの（印・借りた技能・作った物）を片づけ、消えた物の名前を返す。 */
export function passNight(rules, pc) {
  const gone = [...(pc.state.marks ?? []).filter((m) => m.until === 'night').map((m) => m.name)];
  pc.state.marks = (pc.state.marks ?? []).filter((m) => m.until !== 'night');
  if (pc.state.borrowed?.until === 'night') { gone.push(`真似た技能「${pc.state.borrowed.name}」`); pc.state.borrowed = null; }
  const temp = (pc.equipment ?? []).filter((e) => e.temp);
  if (temp.length) {
    gone.push(...temp.map((e) => rules.equipment.get(e.id)?.name ?? e.id));
    pc.equipment = pc.equipment.filter((e) => !e.temp);
  }
  return gone;
}

/** 印を1行の文にする。 */
export function markLine(m) {
  const NAME = { roll: '行動の判定', will: '意志', per: '知覚', str_bonus: '近接ダメージ', dodge: '回避', parry: '受け', block: '盾防御', dr: '防護点', reaction: '人づきあいの判定', aim: '次の射撃' };
  const mods = Object.entries(m.mods ?? {}).map(([k, v]) => `${NAME[k] ?? k}${v > 0 ? '+' : '−'}${Math.abs(v)}`).join('・');
  const span = m.until === 'night' ? '一晩たつまで' : m.until === 'session' ? 'この冒険が終わるまで' : m.until === 'use' ? '次に使うまで' : `あと${m.left}回の行動`;
  return `${m.name}（${[mods, span].filter(Boolean).join('、')}）`;
}

// ---------- 振り直し ----------

/** 失敗した行動の判定に使える振り直し（強運・幸運EX）。 */
export function rerollChoices(rules, pc, res) {
  const r = res.mainRoll;
  if (!r || !['failure', 'miss', 'fumble'].includes(res.outcome)) return [];
  return ownedEffect(rules, pc, 'reroll')
    .filter(({ eff }) => eff.scope !== 'defense' && !(eff.force && r.success))
    .map(({ def, eff }) => ({ id: def.id, name: def.name, force: !!eff.force, left: usesLeft(pc, def.id, eff), eff }))
    .filter((x) => x.left > 0);
}

/** 2つの出目のうち、良い方。 */
export function betterRoll(a, b) {
  if (a.success !== b.success) return a.success ? a : b;
  return b.margin > a.margin ? b : a;
}
