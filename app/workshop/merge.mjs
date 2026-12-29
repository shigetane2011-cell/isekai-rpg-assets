// 手直しを元に戻す・やり直すときの突き合わせ。「この版からこの版へ」の違いだけを、いまの中身に重ねる。
//   手直しで変わった所だけが動き、そのあとに自分の手で書いた分は残る。

const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const copy = (v) => (v === undefined ? undefined : structuredClone(v));
export const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** 行の呼び名（地域や人物の名前、用語、結末の題）。 */
const nameOf = (x) => String(x?.name ?? x?.term ?? x?.title ?? '').trim();
/** 名前を変えた行を見つける手がかりにする、長めの文。idや短い決まり文句は数えない。 */
const phrases = (x) => Object.entries(x ?? {}).filter(([, v]) => typeof v === 'string' && v.length >= 6 && !/^[\w.-]+$/.test(v)).map(([k, v]) => `${k}:${v}`);

/** 2つの列の、同じものどうしを結ぶ（a の何番目 → b の何番目）。idが同じ、名前が同じ、説明などの文が同じ、の順に見る。 */
export function pair(a, b) {
  const to = new Map();
  const taken = new Set();
  const link = (hit) => a.forEach((x, i) => {
    if (to.has(i)) return;
    const k = b.findIndex((y, n) => !taken.has(n) && hit(x, y));
    if (k >= 0) { to.set(i, k); taken.add(k); }
  });
  link((x, y) => x?.id && x.id === y?.id);
  link((x, y) => nameOf(x) && nameOf(x) === nameOf(y));
  link((x, y) => { const said = phrases(x); return phrases(y).some((t) => said.includes(t)); });
  return to;
}

/** from から to への変更を now に重ねた、新しい中身を返す。同じ所が now でも変わっていたら、mine なら now のまま、そうでなければ to にする。 */
export function carry(from, to, now, mine = true) {
  if (same(from, to) || same(now, to)) return now;
  if (same(now, from)) return copy(to);
  if (plain(from) && plain(to) && plain(now)) {
    const out = { ...now };
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const v = carry(from[k], to[k], now[k], mine);
      if (v === undefined) delete out[k]; else out[k] = v;
    }
    return out;
  }
  if ([from, to, now].every(Array.isArray)) return [...from, ...to, ...now].every(plain) ? carryRows(from, to, now, mine) : carryPicks(from, to, now);
  return mine ? now : copy(to);
}

/** 名前やidだけの列（選んだ絵や、転生のしかた）。増えた分と減った分だけを動かす。 */
const carryPicks = (from, to, now) => [...now.filter((x) => to.includes(x) || !from.includes(x)), ...to.filter((x) => !from.includes(x) && !now.includes(x))];

function carryRows(from, to, now, mine) {
  const [inNow, inTo] = [pair(from, now), pair(from, to)];
  const was = new Map([...inNow].map(([i, j]) => [j, i])); // now の何番目 → from の何番目
  const out = []; // { x: 行, t: to の何番目か }
  now.forEach((x, j) => {
    if (!was.has(j)) { out.push({ x }); return; } // あとから自分で足した行
    const i = was.get(j);
    if (inTo.has(i)) out.push({ x: carry(from[i], to[inTo.get(i)], x, mine), t: inTo.get(i) });
    else if (mine && !same(x, from[i])) out.push({ x }); // 消える行だが、自分でも直していた
  });
  // to にだけある行と、自分では消したが to で変わる行を、もとの並びの所へ入れる
  const back = new Map([...inTo].map(([i, t]) => [t, i]));
  const mineOnly = out.filter((r) => r.t === undefined).map((r) => r.x);
  to.forEach((x, t) => {
    const i = back.get(t);
    if (i === undefined ? pair([x], mineOnly).size : inNow.has(i) || mine || same(from[i], x)) return;
    const after = out.findLastIndex((r) => r.t !== undefined && r.t < t);
    out.splice(after + 1, 0, { x: copy(x), t });
  });
  return out.map((r) => r.x);
}

/** 2つの版の、違う欄だけを抜き出す（控えを小さくするため）。返すのは [前, 後]。 */
export function differing(a, b) {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k]));
  const only = (o) => structuredClone(Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])));
  return [only(a), only(b)];
}

/** 中身の指紋。保存してある版と同じかどうかを、丸ごと控えずに見分ける。欄の並びだけの違いは、同じとみなす。 */
export function printOf(data) {
  const s = JSON.stringify(data, (_, v) => (plain(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
  let [a, b] = [0x811c9dc5, 0x1b873593];
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); }
  return `${s.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}
