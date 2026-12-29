// 世界やシナリオだけの、技能と品物。世界とシナリオの両方の画面で使う。
import { h } from '../dom.mjs';
import { coins } from '../../engine/gear.mjs';
import { ATTR } from './prompts.mjs';

const HARD = { easy: 'やさしい', average: 'ふつう', hard: '難しい' };
const listOf = (v) => (Array.isArray(v) ? v : []);

/** 読む形の1行。 */
export const skillLine = (x) => ['技能', ATTR[x.attr] && `${ATTR[x.attr]}を使う`, HARD[x.difficulty]].filter(Boolean).join('・');
export const gearLine = (world, x) => `品物${x.price > 0 ? `・${coins(world, x.price)}` : ''}`;

/** 決まっていない値や知らない値も、選び直せるように見せる。 */
export const withNow = (options, now, unknown) => (options.some(([v]) => v === now) ? options : [[now ?? '', unknown], ...options]);

export const skillRow = (F, x, at) => [
  F.text(x, 'name', '技能の名前', at),
  h('div', { class: 'two-col' },
    F.choose(x, 'attr', 'もとになる能力値', at, withNow(Object.entries(ATTR), x.attr, '選んでください')),
    F.choose(x, 'difficulty', 'むずかしさ', at, withNow(Object.entries(HARD), x.difficulty, '選んでください'), (el) => { x.default = el.value !== 'hard'; return el.value; })), // 難しい技能は、習っていないと使えない
  F.area(x, 'description', '何ができるか', at),
];

/** rules は、この品が使えるルール。使う技能・効く技能の欄は、もとからそれを持っている品にだけ出す。 */
export function gearRow(F, x, at, { world, rules }) {
  const silver = coins(world, 1).startsWith('銀貨');
  const price = F.number(x, 'price', silver ? '値段（銀貨の枚数）' : '値段（銀貨で何枚分か）', at, { min: 0, max: 100000 });
  if (!silver) {
    const note = h('p', { class: 'hint' });
    const paint = () => { note.textContent = Number.isFinite(x.price) ? `この世界では ${coins(world, x.price)} と出ます。` : ''; };
    price.querySelector('input').addEventListener('input', paint);
    paint();
    price.append(note);
  }
  const all = [...rules.skills.values()];
  const pick = (obj, label, where, list = all) => F.choose(obj, 'skill', label, where, withNow(list.map((s) => [s.id, s.name]), obj.skill, rules.skills.get(obj.skill)?.name ?? '（この世界にない技能）'));
  const arms = all.filter((s) => s.tags?.some((t) => ['melee', 'ranged'].includes(t)));
  return [
    F.text(x, 'name', '品物の名前', at), F.area(x, 'notes', 'どんな品か', at),
    h('div', { class: 'two-col' }, price, x.skill === undefined ? null : pick(x, '使う技能', at, arms), listOf(x.bonus).map((b, k) => (b.skill ? pick(b, `持っていると${b.value > 0 ? `+${b.value}` : b.value}になる技能`, `${at}/bonus/${k}`) : null))),
  ];
}
