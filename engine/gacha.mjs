// 世界ガチャ：シード値から世界の型と、型ごとの要素を引く。ブラウザ・Node 両対応の純粋なES module。
// 同じシード値なら必ず同じ組み合わせになる。AIには抽選をさせない。
import { seededRng } from './dice.mjs';

/** 要素の全部。異変・もうひとつの異変・世間の反応は、異変の選択肢を持つ型（現代もの）だけにある。 */
export const AXES = ['incident', 'incident2', 'society', 'magic', 'evil', 'civ', 'threat', 'gods'];
const NONE = { name: 'なし', note: '起きている異変は1つだけ' };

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
  const { options } = template.types.find((t) => t.id === typeId);
  if (axis === 'incident2') return options.incident ? [...options.incident, NONE] : [];
  return options[axis] ?? [];
}

/** その型が持つ要素。 */
export const axesOf = (template, typeId) => AXES.filter((a) => optionsOf(template, typeId, a).length);

/** 要素の見出し。型によって呼び方が変わる（文明 → 舞台、など）。 */
export function labelOf(template, typeId, axis) {
  if (axis === 'type') return '世界の型';
  return template.types.find((t) => t.id === typeId)?.labels?.[axis] ?? template.axes.find((a) => a.id === axis).label;
}

export const isSecret = (template, axis) => !!template.axes.find((a) => a.id === axis)?.secret;

/**
 * 抽選する。typeId を渡すと型だけ固定する。picks は選択肢の添字。
 * その型にない要素も、それを持つ型の選択肢から引いておくので、型を変えても他の要素の引きは変わらない。
 * もうひとつの異変は、半分は「なし」になる。
 */
export function drawWorld(template, seedText, typeId = null) {
  const seed = normalizeSeed(seedText);
  const type = template.types.find((t) => t.id === typeId) ?? template.types[pick(seed, 'type', template.types.length)];
  const listOf = (a) => [type, ...template.types].map((t) => optionsOf(template, t.id, a)).find((l) => l.length);
  const picks = Object.fromEntries(AXES.map((a) => {
    const n = listOf(a).length;
    return [a, a === 'incident2' ? Math.min(pick(seed, a, (n - 1) * 2), n - 1) : pick(seed, a, n)];
  }));
  return settle(template, { seed, type: type.id, picks, changed: [] });
}

/** もうひとつの異変が1つ目と同じになったら、「なし」にする。 */
function settle(template, draw) {
  const n = Math.max(...template.types.map((t) => t.options.incident?.length ?? 0));
  if (draw.picks.incident2 === draw.picks.incident) draw.picks.incident2 = n;
  return draw;
}

/** 引いた結果が、いまの抽選表で読めるか（古い版のページから引き継いだものを確かめる）。 */
export const validDraw = (template, draw) => template.types.some((t) => t.id === draw?.type) && AXES.every((a) => Number.isInteger(draw.picks?.[a]))
  && axesOf(template, draw.type).every((a) => optionsOf(template, draw.type, a)[draw.picks[a]]);

/** 要素を1つだけ引き直す（今と違うものになる）。 */
export function redraw(template, draw, axis, rng = Math.random) {
  const n = optionsOf(template, draw.type, axis).length;
  const now = axis === 'type' ? template.types.findIndex((t) => t.id === draw.type) : draw.picks[axis];
  // 2つの異変が同じになる引きは避ける
  const twin = { incident: draw.picks.incident2, incident2: draw.picks.incident }[axis];
  const rest = Array.from({ length: n - 1 }, (_, i) => (now + 1 + i) % n).filter((i) => i !== twin);
  return choose(template, draw, axis, rest[Math.floor(rng() * rest.length)]);
}

/** 要素を1つ、指定したものに変える。シード値どおりでなくなった要素は changed に残す。 */
export function choose(template, draw, axis, index) {
  const next = { ...draw, picks: { ...draw.picks }, changed: [...new Set([...draw.changed, axis])] };
  if (axis === 'type') next.type = template.types[index].id; else next.picks[axis] = index;
  return settle(template, next);
}

/** 組み合わせの総数と、この組み合わせの通し番号（1から）。 */
export function worldNumber(template, draw) {
  let total = 0;
  let number = 0;
  for (const t of template.types) {
    const axes = axesOf(template, t.id);
    // もうひとつの異変は、1つ目と同じものを除いて数える
    const sizes = axes.map((a) => optionsOf(template, t.id, a).length - (a === 'incident2' ? 1 : 0));
    const at = (a) => draw.picks[a] - (a === 'incident2' && draw.picks[a] > draw.picks.incident ? 1 : 0);
    if (t.id === draw.type) number = total + axes.reduce((n, a, i) => n * sizes[i] + at(a), 0) + 1;
    total += sizes.reduce((x, y) => x * y, 1);
  }
  return { number, total };
}

/** 抽選結果を、AIと画面に使う文にする。 */
export function describeDraw(template, draw) {
  const type = template.types.find((t) => t.id === draw.type);
  return {
    type,
    incidents: ['incident', 'incident2'].map((a) => type.options.incident?.[draw.picks[a]]).filter(Boolean),
    items: axesOf(template, draw.type).map((axis) => {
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
    for (const a of ['magic', 'evil', 'civ', 'gods']) okList(t.options?.[a], `型 ${t.id} の ${a}`);
    if (!t.options?.incident) continue;
    for (const a of ['incident', 'society']) okList(t.options[a], `型 ${t.id} の ${a}`);
    for (const x of t.options.incident) {
      if (!x.guide || !x.origins?.length) errors.push(`型 ${t.id} の異変 ${x.name}: guide / origins がない`);
      for (const o of x.origins ?? []) if (!t.allowedOrigins.includes(o)) errors.push(`型 ${t.id} の異変 ${x.name}: 転生の型 "${o}" を、この型では選べない`);
    }
  }
  const total = errors.length ? 0 : worldNumber(template, { type: template.types[0].id, picks: Object.fromEntries(AXES.map((a) => [a, 0])) }).total;
  return { errors, notes: [`世界の型 ${ids.size}・主要脅威 ${template.threats?.length ?? 0} ／ 組み合わせ ${total.toLocaleString('en-US')} 通り`] };
}
