// 名前を変えたとき、ほかの文に残った前の名前を探し、新しい名前に置き換える。
import { pair } from './merge.mjs';

/** 名前ではない欄（内部の番号、ガチャの控え、前の話の題）。 */
const SKIP = new Set(['id', 'worldId', 'gacha', 'sequel']);
const KANA = /[ァ-ヶー]/;
const ALNUM = /[A-Za-z0-9]/;
const listOf = (v) => (Array.isArray(v) ? v : []);
const nameOf = (x) => String(x?.name ?? x?.term ?? '').trim();

/** 世界の中の、名前の付いたもの。 */
export const namedInWorld = (w) => ({
  title: [{ id: 'title', name: w?.title }], regions: listOf(w?.regions), factions: listOf(w?.factions), peoples: listOf(w?.peoples), glossary: listOf(w?.glossary), incidents: listOf(w?.incidents),
  inner: listOf(w?.incidents).flatMap((x) => [...listOf(x.factions), ...listOf(x.glossary)]), skills: listOf(w?.ruleExtensions?.skills), equipment: listOf(w?.ruleExtensions?.equipment),
});
/** シナリオの中の、名前の付いたもの。 */
export const namedInStory = (s) => ({ locations: listOf(s?.locations), npcs: listOf(s?.npcs), equipment: listOf(s?.ruleExtensions?.equipment) });

/** 前と後で名前の変わったもの [[前の名前, 新しい名前]]。1文字の名前は、ふつうの言葉と見分けられないので数えない。 */
export function renamed(before, after) {
  return Object.keys(before).flatMap((k) => [...pair(before[k], after[k])].map(([i, j]) => [nameOf(before[k][i]), nameOf(after[k][j])])).filter(([a, b], n, all) => a.length > 1 && b && a !== b && all.findIndex(([x]) => x === a) === n);
}

/**
 * 前の名前を新しい名前に変えた文を返す関数を作る。keep は、いまある名前の列。
 * 前の名前を含むほかの名前（「雨音の筏」と「雨音の筏前」）と、カタカナや英字の続きの一部（「スカイ」の中の「カイ」）には触らない。
 */
export function renamer(pairs, keep) {
  const to = new Map(pairs);
  const guard = keep.filter((n) => !to.has(n) && pairs.some(([a]) => n.includes(a)));
  const re = new RegExp([...to.keys(), ...guard].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const joined = (a, b) => [KANA, ALNUM].some((r) => r.test(a ?? '') && r.test(b ?? ''));
  return (text) => text.replace(re, (m, at, all) => (!to.has(m) || joined(all[at - 1], m[0]) || joined(m.at(-1), all[at + m.length]) ? m : to.get(m)));
}

/** 中の文をぜんぶ書き換えた写しを返す。1つも変わらなければ、もとのものをそのまま返す。 */
export function rewrite(value, change) {
  if (typeof value === 'string') return /^[\w.-]*$/.test(value) ? value : change(value); // 英数字だけの文は、内部の番号
  if (!value || typeof value !== 'object') return value;
  let touched = false;
  const next = (k, v) => { const x = SKIP.has(k) ? v : rewrite(v, change); if (x !== v) touched = true; return x; };
  const out = Array.isArray(value) ? value.map((v) => next('', v)) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, next(k, v)]));
  return touched ? out : value;
}
export const allNames = (named) => Object.values(named).flat().map(nameOf).filter(Boolean);
