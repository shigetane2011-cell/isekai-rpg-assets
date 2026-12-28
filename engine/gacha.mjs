// 世界ガチャ：シード値から世界の型と5つの要素を引く。ブラウザ・Node 両対応の純粋なES module。
// 同じシード値なら必ず同じ組み合わせになる。AIには抽選をさせない。
import { seededRng } from './dice.mjs';

export const AXES = ['magic', 'evil', 'civ', 'threat', 'gods'];

/** 全角・半角や前後の空白の違いで結果が変わらないようにそろえる。 */
export function normalizeSeed(seed) {
  return String(seed ?? '').normalize('NFKC').trim();
}

/** 文字列を 32bit の整数4つに混ぜる。1文字違えば全体が変わる。 */
function hashWords(text) {
  const h = [0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    for (let i = 0; i < 4; i++) {
      h[i] = Math.imul(h[i] ^ c, 0x01000193 + i * 2) >>> 0;
      h[i] = (h[i] ^ (h[(i + 1) % 4] >>> 13)) >>> 0;
    }
  }
  return h;
}

/** シード値と用途から 0〜n-1 を1つ引く。用途ごとに独立なので、要素どうしが連動しない。 */
function pick(seed, purpose, n) {
  return Math.floor(seedScore(seed, purpose) * n);
}

/** シード値と用途から 0以上1未満の点を1つ出す。候補に順番を付けるのに使う（engine/fate.mjs）。 */
export const seedScore = (seed, purpose) => seededRng(hashWords(`${purpose}\u0000${seed}`))();

/** ある型・要素の選択肢。主要脅威だけは全部の型で共通。 */
export function optionsOf(template, typeId, axis) {
  if (axis === 'type') return template.types;
  if (axis === 'threat') return template.threats;
  return template.types.find((t) => t.id === typeId).options[axis];
}

/** 要素の見出し。型によって呼び方が変わる（文明 → 舞台、など）。 */
export function labelOf(template, typeId, axis) {
  if (axis === 'type') return '世界の型';
  return template.types.find((t) => t.id === typeId)?.labels?.[axis] ?? template.axes.find((a) => a.id === axis).label;
}

export const isSecret = (template, axis) => !!template.axes.find((a) => a.id === axis)?.secret;

/**
 * 抽選する。typeId を渡すと型だけ固定する。picks は選択肢の添字。
 * 添字は型によらず決まるので、型を変えても他の要素の引きは変わらない。
 */
export function drawWorld(template, seedText, typeId = null) {
  const seed = normalizeSeed(seedText);
  const type = template.types.find((t) => t.id === typeId) ?? template.types[pick(seed, 'type', template.types.length)];
  const picks = Object.fromEntries(AXES.map((a) => [a, pick(seed, a, optionsOf(template, type.id, a).length)]));
  return { seed, type: type.id, picks, changed: [] };
}

/** 要素を1つだけ引き直す（今と違うものになる）。 */
export function redraw(template, draw, axis, rng = Math.random) {
  const n = optionsOf(template, draw.type, axis).length;
  const now = axis === 'type' ? template.types.findIndex((t) => t.id === draw.type) : draw.picks[axis];
  return choose(template, draw, axis, (now + 1 + Math.floor(rng() * (n - 1))) % n);
}

/** 要素を1つ、指定したものに変える。シード値どおりでなくなった要素は changed に残す。 */
export function choose(template, draw, axis, index) {
  const next = { ...draw, picks: { ...draw.picks }, changed: [...new Set([...draw.changed, axis])] };
  if (axis === 'type') next.type = template.types[index].id; else next.picks[axis] = index;
  return next;
}

/** 組み合わせの総数と、この組み合わせの通し番号（1から）。 */
export function worldNumber(template, draw) {
  let total = 0;
  let number = 0;
  for (const t of template.types) {
    const sizes = AXES.map((a) => optionsOf(template, t.id, a).length);
    if (t.id === draw.type) number = total + AXES.reduce((n, a, i) => n * sizes[i] + draw.picks[a], 0) + 1;
    total += sizes.reduce((x, y) => x * y, 1);
  }
  return { number, total };
}

/** 抽選結果を、AIと画面に使う文にする。 */
export function describeDraw(template, draw) {
  const type = template.types.find((t) => t.id === draw.type);
  return {
    type,
    items: AXES.map((axis) => {
      const o = optionsOf(template, draw.type, axis)[draw.picks[axis]];
      return { axis, label: labelOf(template, draw.type, axis), name: o.name, note: o.note, secret: isSecret(template, axis) };
    }),
  };
}

/** 抽選表の点検。 */
export function checkTemplate(template, originIds) {
  const errors = [];
  const okList = (list, where) => {
    if (!Array.isArray(list) || list.length < 2) { errors.push(`${where}: 選択肢が足りない`); return; }
    if (list.some((o) => !o.name || !o.note)) errors.push(`${where}: name / note がない`);
    if (new Set(list.map((o) => o.name)).size !== list.length) errors.push(`${where}: 選択肢の名前が重複`);
  };
  for (const a of AXES) if (!template.axes?.some((x) => x.id === a)) errors.push(`要素 ${a} の定義がない`);
  okList(template.threats, '主要脅威');
  const ids = new Set();
  for (const t of template.types ?? []) {
    if (ids.has(t.id)) errors.push(`型 ${t.id}: id 重複`);
    ids.add(t.id);
    if (!t.name || !t.description || !t.guide) errors.push(`型 ${t.id}: name / description / guide がない`);
    if (typeof t.arrivals !== 'boolean') errors.push(`型 ${t.id}: arrivals は true/false`);
    if (!t.allowedOrigins?.length) errors.push(`型 ${t.id}: allowedOrigins が空`);
    for (const o of t.allowedOrigins ?? []) if (!originIds.has(o)) errors.push(`型 ${t.id}: 転生の型 "${o}" が未定義`);
    for (const a of AXES.filter((x) => x !== 'threat')) okList(t.options?.[a], `型 ${t.id} の ${a}`);
  }
  const total = errors.length ? 0 : worldNumber(template, { type: template.types[0].id, picks: Object.fromEntries(AXES.map((a) => [a, 0])) }).total;
  return { errors, notes: [`世界の型 ${ids.size}・主要脅威 ${template.threats?.length ?? 0} ／ 組み合わせ ${total.toLocaleString('en-US')} 通り`] };
}
