// 転生技能のうち、回数・代償・自動の働きを持つものの帳簿。
// 使った回数、残っている反動（印）、借りた技能は pc.state に置き、ここの関数だけが書き換える。
// AIは「どの技能を使ったか」を答えるだけで、残り回数も代償もここで確かめる。ブラウザ・Node 両対応の純粋なES module。

import { activeGear, isExpendable } from './gear.mjs';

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
export function checkBonus(rules, pc, target) {
  return ownedEffect(rules, pc, 'check').filter((x) => x.eff.target === target)
    .reduce((n, { def, entry, eff }) => n + eff.value * (eff.perLevel ? entry.level ?? def.minLevel ?? 1 : 1), 0);
}

/** 心身への働きかけや場所の危険に耐える判定への、特徴の修正。against（毒・魔法など）が1つでも重なる特徴を足す。 */
export function resistBonus(rules, pc, kinds = []) {
  if (!kinds.length) return 0;
  const hit = (x) => x.against?.some((k) => kinds.includes(k));
  const items = activeGear(rules, pc).filter(({ def }) => !isExpendable(def)).flatMap(({ def }) => def.bonus ?? []).filter(hit).map((b) => b.value);
  return ownedEffect(rules, pc, 'situational').filter(({ eff }) => hit(eff))
    .reduce((n, { def, entry, eff }) => n + eff.value * (eff.perLevel ? entry.level ?? def.minLevel ?? 1 : 1), 0) + Math.max(0, ...items);
}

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

/** 代償と回数を短い文にする。 */
export function costLine(eff) {
  return [eff.uses ? `1つの冒険で${eff.uses}回` : null, eff.mp ? `MP${eff.mp}` : null, eff.hp ? `HP${eff.hp}` : null, eff.money ? `銀貨${eff.money}枚` : null].filter(Boolean).join('・');
}

/** 使えない理由。使えるなら null。extraMp は同じ行動で使う魔法のMP。 */
export function whyNot(pc, p, extraMp = 0) {
  const { eff } = p;
  if (p.left === 0) return `「${p.name}」はこの冒険ではもう使えない`;
  if ((eff.mp ?? 0) + extraMp > pc.state.mp) return `「${p.name}」を使うMPが足りない（必要 ${(eff.mp ?? 0) + extraMp}、残り ${pc.state.mp}）`;
  if (eff.hp && pc.state.hp <= eff.hp) return `「${p.name}」の代償に体が耐えられない（HPが${eff.hp}より多く必要）`;
  if (eff.money && (pc.money ?? 0) < eff.money) return `「${p.name}」に使う銀貨が足りない（必要 ${eff.money}）`;
  return null;
}

/** 代償を払い、回数を数える。 */
export function pay(pc, p, res) {
  const { eff } = p;
  if (eff.uses) markUsed(pc, p.id);
  if (eff.mp) { pc.state.mp -= eff.mp; res.mpChanges.push({ who: 'pc', delta: -eff.mp }); }
  if (eff.hp) { pc.state.hp -= eff.hp; res.hpChanges.push({ who: 'pc', delta: -eff.hp, why: `${p.name}の代償` }); }
  if (eff.money) { pc.money -= eff.money; res.notes.push(`銀貨${eff.money}枚を払った`); }
}

// ---------- 印（反動や一時的な強化） ----------
// { name, until: 'next' | 'rounds' | 'night' | 'session', left, mods: { roll, will, ... } }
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
  const NAME = { roll: '行動の判定', will: '意志', per: '知覚', str_bonus: '近接ダメージ', dodge: '回避', parry: '受け', block: '盾防御', dr: '防護点', reaction: '反応', aim: '次の射撃' };
  const mods = Object.entries(m.mods ?? {}).map(([k, v]) => `${NAME[k] ?? k}${v > 0 ? '+' : ''}${v}`).join('・');
  const span = m.until === 'night' ? '一晩たつまで' : m.until === 'session' ? 'この冒険が終わるまで' : `あと${m.left}回の行動`;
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
