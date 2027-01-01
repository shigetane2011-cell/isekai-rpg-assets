// 主要な人物の控え：役どころ（part）・これまで（past）・行動原理（creed）・口調（voice）。
// GMが、用意のない場面でもその人として動かし、その人の言い方で話させるための拠り所。ブラウザ・Node 両対応の純粋なES module。

/** 行動原理と口調の中の欄。[キー, 呼び名, 長さの上限]。 */
export const CREED = [['rule', '迷ったとき、こう決める', 160], ['never', '損をしても、これだけはしない', 120], ['crack', 'いつもの自分でいられなくなるとき', 160]];
export const VOICE = [['me', '一人称', 30], ['you', '相手の呼び方', 120], ['how', '話し方', 240]];
export const LINES = 4;
const TEXT = [['part', 160], ['past', 500]];

const clip = (x, n) => (['string', 'number'].includes(typeof x) ? String(x).replace(/\s+/g, ' ').trim().slice(0, n) : '');
const bare = (x) => x.replace(/^「([^「」]*)」$/, '$1');
const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

/** AIの返事や、手で書いたデータの、人物の控えの形をそろえる（1文だけで返ってきたら、いちばん近い欄に入れる）。空の欄は消す。渡した n を書き換えて返す。 */
export function tidyCast(n) {
  for (const [k, max] of TEXT) if (n[k] !== undefined) { const t = clip(n[k], max); if (t) n[k] = t; else delete n[k]; }
  for (const [k, fields, main] of [['creed', CREED, 'rule'], ['voice', VOICE, 'how']]) {
    if (n[k] === undefined) continue;
    const raw = obj(n[k]) ? n[k] : { [main]: Array.isArray(n[k]) ? n[k].join('。') : n[k] };
    const kept = Object.fromEntries(fields.map(([f, , max]) => [f, clip(raw[f], max)]).filter(([, v]) => v));
    if (k === 'voice') { const lines = [raw.lines ?? []].flat().map((x) => bare(clip(x, 120))).filter(Boolean).slice(0, LINES); if (lines.length) kept.lines = lines; }
    if (Object.keys(kept).length) n[k] = kept; else delete n[k];
  }
  return n;
}

const end = (x) => x.replace(/。$/, '');
/** 行動原理を、1つの文の並びにする。 */
export const creedText = (n) => (obj(n?.creed) ? CREED.filter(([k]) => n.creed[k]).map(([k, label]) => `${label}＝${end(n.creed[k])}`).join('。') : '');
/** 口調を、1つの文の並びにする。brief なら、台詞の例は付けない。 */
export function voiceText(n, brief = false) {
  if (!obj(n?.voice)) return '';
  const said = brief ? [] : n.voice.lines ?? [];
  return [...VOICE.filter(([k]) => n.voice[k]).map(([k, label]) => `${label}＝${end(n.voice[k])}`), said.length ? `言い方の見本＝${said.map((x) => `「${x}」`).join('')}` : ''].filter(Boolean).join('。');
}

/** 人物に、まだ書かれていない控えの呼び名。魔物には求めない。 */
export const castLacks = (n) => (n.kind === 'monster' ? [] : [['役どころ', n.part], ['これまで', n.past], ['行動原理', creedText(n)], ['口調', voiceText(n)]].filter(([, v]) => !v).map(([label]) => label));
