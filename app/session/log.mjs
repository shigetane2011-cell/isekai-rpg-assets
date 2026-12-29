// 記録の並べ方：前にいた場所の分を畳み、上に「冒険の一覧に戻る」と「これまでのあらすじ」を置く。記録の1件ずつは view.mjs。
import { h, $, bringTo } from '../dom.mjs';
import { faceMark } from '../art.mjs';
import { metPeople, toldTo, nameNow } from '../../engine/chronicle.mjs';
import { renderEntry } from './view.mjs';
import { cluesOf } from './side.mjs';
import { attitudeName, veil } from './outcome.mjs';
import { SUMMARY_EVERY } from './turn.mjs';

const REST = 3;    // 場所を移ってから、これだけ記録が増えたら、前の場所の分を畳む
const BLOCK = 8;   // 同じ場所に長くいるときは、古い方からこの数ずつ畳む
const KEEP = 4;    // そのとき、少なくともこれだけは開いたまま残す

/** 記録を、続けて同じ場所にいた分ごとに区切る [{ place, from, to }]。場所の書いていない記録は、その前と同じ場所とみなす。 */
function stays(log) {
  const out = [];
  log.forEach((e, i) => {
    const now = out.at(-1);
    if (now && (!e.location || !now.place || e.location === now.place)) { now.to = i + 1; now.place ??= e.location; } else out.push({ place: e.location, from: i, to: i + 1 });
  });
  return out;
}

/** その区間でとった行動の数を書いた文。 */
const acts = (list) => { const n = list.filter((e) => ['action', 'clash'].includes(e.type)).length; return n ? `${n}回の行動` : 'はじまり'; };

/**
 * 記録の要素の列。live は解決の途中の表示で、描写だけを頼み直しているときは、その行動の所に置く。
 * 畳んだ区間は details なので、開いたままかどうかは描き直しのあとも保たれる（main.mjs の render）。
 */
export function logItems(s, log, live, liveAt) {
  const place = (id) => s.scenario.locations.find((l) => l.id === id)?.name ?? 'はじまり';
  const total = log.length; // 解決の途中の表示は数えない。途中の表示と、できた記録が一瞬いっしょに並ぶと、前の場所の分が畳まれて、読んでいる所が飛ぶ
  const item = (e, i) => { const el = live && i === liveAt ? live : renderEntry(e); el.dataset.i = i; return el; };
  const fold = (from, to, text) => h('details', { class: 'past', 'data-key': `place-${from}` },
    h('summary', {}, h('b', {}, text), h('span', { class: 'meta' }, acts(log.slice(from, to)))),
    log.slice(from, to).map((e, k) => item(e, from + k)),
    h('button', { type: 'button', class: 'btn small', onclick: (ev) => { const box = ev.target.closest('details'); box.open = false; bringTo(box, 'nearest'); } }, 'ここまでを畳む'));
  const out = [];
  const all = stays(log);
  all.forEach(({ place: id, from, to }, k) => {
    if (k < all.length - 1) {
      if (total - to >= REST) out.push(fold(from, to, place(id))); else for (let i = from; i < to; i++) out.push(item(log[i], i));
      return;
    }
    const old = Math.max(0, Math.floor((total - from - KEEP) / BLOCK) * BLOCK);
    if (old) out.push(fold(from, from + old, `${place(id)}（前の分）`));
    for (let i = from + old; i < to; i++) out.push(item(log[i], i));
  });
  if (live && liveAt === undefined) { live.dataset.i = log.length; out.push(live); }
  return out;
}

/** 記録の上に置く帯。 */
export function logTop({ s, log, me, busy, back }) {
  return h('div', { class: 'log-top' },
    h('button', { type: 'button', class: 'btn small', disabled: busy, onclick: back }, '冒険の一覧に戻る'),
    log.length > 1 ? h('button', { type: 'button', class: 'btn small', 'aria-haspopup': 'dialog', onclick: () => soFar(s, log, me) }, 'これまでのあらすじ') : null);
}

/** 「これまでのあらすじ」の窓：あらすじ、手がかり、会った人、通った場所。場所を押すと、その場面へ移る。 */
export function soFar(s, log, me) {
  const mine = log.filter((e) => e.type !== 'duel-ask' && !(e.visibility === 'actor' && e.pid !== me));
  const clues = veil(s, mine, me)(cluesOf(s, me));
  // 会ったけれど、まだ名前を聞いていない人は、名乗る前の呼び方で出す
  const unnamed = s.scenario.npcs.filter((n) => n.stranger && s.met?.includes(n.id) && nameNow(n, mine, me) === n.stranger).map((n) => ({ ...n, name: n.stranger }));
  const people = [...metPeople(s, mine, me), ...unnamed.map((n) => ({ name: n.name, relation: 'まだ名前を聞いていない' }))];
  const def = (name) => [...unnamed, ...s.scenario.npcs].find((n) => n.name === name);
  const jump = (i) => {
    box.close();
    const el = $(`#log [data-i="${i}"]`);
    const past = el?.closest('details.past');
    if (past) past.open = true;
    bringTo(past ?? el);
  };
  const box = h('dialog', { class: 'ask so-far', 'aria-label': 'これまでのあらすじ' },
    h('div', { class: 'so-far-top' }, h('h2', {}, 'これまでのあらすじ'), h('button', { type: 'button', class: 'btn small', onclick: () => box.close() }, '閉じる')),
    h('p', {}, toldTo(s, me).summary || `まだまとめていません。行動が${SUMMARY_EVERY}回たまると、GMがまとめます。`),
    h('h3', {}, '見つけた手がかり'), clues.length ? h('ul', { class: 'plain clues' }, clues.map((t) => h('li', {}, t))) : h('p', { class: 'hint' }, 'まだありません'),
    h('h3', {}, '会った人'), people.length ? h('ul', { class: 'plain folk met' }, people.map((p) => h('li', {}, faceMark(def(p.name), people.map((x) => def(x.name))), h('span', {}, h('b', {}, p.name), h('span', { class: 'meta' }, [p.kind === 'monster' && p.relation === '冷たい' ? attitudeName(p, p.to) : p.relation, p.state].filter(Boolean).join('・')), def(p.name)?.public ? h('span', { class: 'hint' }, def(p.name).public) : null)))) : h('p', { class: 'hint' }, 'まだいません'),
    h('h3', {}, '通った場所'), h('ul', { class: 'plain been' }, stays(log).map((x) => h('li', {}, h('button', { type: 'button', class: 'btn small', onclick: () => jump(x.from) }, h('b', {}, s.scenario.locations.find((l) => l.id === x.place)?.name ?? 'はじまり'), h('span', { class: 'meta' }, acts(log.slice(x.from, x.to))))))));
  box.addEventListener('close', () => box.remove());
  box.addEventListener('click', (ev) => { if (ev.target === box) box.close(); });
  document.body.append(box);
  box.showModal();
}
