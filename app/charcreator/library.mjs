// 登録票の「保存したキャラクター」：一覧と、削除。その人の途中の冒険を探す所も、ここにある。
import { buildRules, pointBreakdown } from '../../engine/points.mjs';
import { worldExtension } from '../../engine/validate.mjs';
import { getWorld, DEFAULT_WORLD } from '../catalog.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { h, $, askChoice, armTwice, bringTo } from '../dom.mjs';
import { removeAdventure } from '../session/main.mjs';
import { state, isPlayed, setStatus, loadCharacter, leaveSheet, openFirst, goPanel, nextTab, showTop, nameOf, nextTo, renderPanel } from './main.mjs';
import { renderGuide } from './guide.mjs';

const OPENED_KEY = 'isekai-trpg.opened'; // { キャラクターのid: 最後に開いた時刻 }
const openedAt = () => { try { return JSON.parse(localStorage.getItem(OPENED_KEY) ?? '{}') ?? {}; } catch { return {}; } };

/** 開いた日を覚える。いまいない人の分は、ここで片づける。 */
export function markOpened(id) {
  if (!id) return;
  const kept = Object.fromEntries(Object.entries(openedAt()).filter(([k]) => state.library.some((c) => c.id === k)));
  try { localStorage.setItem(OPENED_KEY, JSON.stringify({ ...kept, [id]: new Date().toISOString() })); } catch { /* 覚えられなくても困らない */ }
}

function dayText(iso) {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return '';
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);
  const day = days === 0 ? '今日' : days === 1 ? '昨日' : at.toLocaleDateString('ja-JP', { ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), month: 'long', day: 'numeric' });
  return days > 1 ? day : `${day} ${at.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
}

// ---------- 残りポイントと、途中の冒険 ----------

const ruled = new Map(); // 世界のid → { stamp, title, world, rules }。一覧に残りポイントを出すため
async function worldOf(id) {
  const row = state.worldList.find((w) => w.id === id);
  const stamp = row?.updatedAt ?? '';
  if (ruled.get(id)?.stamp !== stamp || !ruled.has(id)) {
    const world = await getWorld(id).catch(() => null);
    ruled.set(id, { stamp, world, title: world?.title ?? '世界が見つかりません', rules: world ? buildRules(state.data, worldExtension(world)) : state.rules });
  }
  return ruled.get(id);
}

/** その人の、終わっていない冒険 { id, table, title }。なければ null。 */
export const tripOf = (ch) => state.trips[ch?.id]?.[0] ?? null;

/** 終わっていない冒険を、キャラクターのidごとに集めて覚える。{ id: [{ id, table, title }] }。 */
export async function refreshTrips() {
  const out = {};
  const add = (ch, trip) => { (out[ch.id] ??= []).push({ ...trip, title: trip.title || '名前のない冒険' }); };
  for (const s of await state.store.sessions.list().catch(() => [])) {
    if (s.status === 'ended') continue;
    for (const c of state.library) if (s.pcId ? s.pcId === c.id : s.pcId === undefined && s.pcName === c.name) add(c, { id: s.id, table: false, title: s.scenarioTitle });
  }
  // 複数人の卓は、札に席の名前だけが載っている
  const tables = state.store.tables;
  for (const card of tables ? await firstRows(tables) : []) {
    if (card.status === 'ended') continue;
    const seat = Object.values(card.people ?? {}).find((p) => p?.by?.includes(tables.me.id));
    for (const c of state.library) if (seat && c.name === seat.name) add(c, { id: card.id, table: true, title: card.title });
  }
  const was = tripOf(state.ch)?.id;
  state.trips = out;
  if (tripOf(state.ch)?.id !== was) { renderGuide(); renderPanel(); }
}

/** 卓の一覧を1度だけ読む。届かなければ空。 */
const firstRows = (tables) => new Promise((resolve) => {
  let off = null;
  let over = false;
  const done = (rows) => { if (over) return; over = true; clearTimeout(timer); resolve(rows); setTimeout(() => off?.()); };
  const timer = setTimeout(() => done([]), 4000);
  off = tables.watchList((rows) => done(rows), (x) => { if (x.error) done([]); });
});

// ---------- 一覧 ----------

/** 一覧を開く・閉じる。 */
export function toggleLibrary(open = $('#library-sec').hidden) {
  $('#library-sec').hidden = !open;
  $('#btn-library').setAttribute('aria-expanded', String(open));
  if (open) { renderLibrary(); bringTo($('#library-sec')); }
}

let turn = 0;
export async function renderLibrary() {
  const n = state.library.length;
  $('#btn-library').textContent = `保存したキャラクター（${n}）`;
  $('#btn-library').hidden = !n;
  if (!n) $('#library-sec').hidden = true;
  if ($('#library-sec').hidden) return;
  const mine = ++turn;
  const worlds = new Map(await Promise.all([...new Set(state.library.map((c) => c.worldId))].map(async (id) => [id, await worldOf(id ?? DEFAULT_WORLD)])));
  await refreshTrips();
  if (mine !== turn) return; // 待っている間に、新しい一覧が届いた
  const seen = openedAt();
  $('#library').replaceChildren(...state.library.map((ch) => row(ch, worlds.get(ch.worldId), seen[ch.id] ?? ch.updatedAt)));
}

/** 使っていないポイント。数えられない人なら0。 */
const leftOf = (ch, rules) => { try { return pointBreakdown(rules, ch).unspent; } catch { return 0; } };

function row(ch, { title, world, rules }, when) {
  const here = state.ch.id === ch.id;
  const left = leftOf(ch, rules);
  const trips = ch.history?.length ?? 0;
  const pill = (text, cls = '') => h('span', { class: `pill ${cls}` }, text);
  const open = h('button', { class: 'btn small', type: 'button', id: `open-${ch.id}`, onclick: () => openRow(ch) }, '開く');
  const del = h('button', { class: 'btn small', type: 'button', id: `del-${ch.id}` }, '削除');
  del.addEventListener('click', () => askRemove(ch, del));
  return h('div', { class: `lib-item${here ? ' here' : ''}` },
    thumbImg(characterArt(ch, world)),
    h('div', { class: 'who' },
      h('b', {}, nameOf(ch)),
      h('div', { class: 'pills' }, pill(title), trips ? pill(`冒険${trips}回`) : null, tripOf(ch) ? pill('冒険の途中', 'warn') : null, left > 0 ? pill(`残り${left}pt`, 'good') : null),
      ch.concept ? h('span', { class: 'lib-concept' }, ch.concept) : null,
      when ? h('span', { class: 'meta' }, `最後に開いた日：${dayText(when)}`) : null),
    h('div', { class: 'row-actions' }, here ? h('span', { class: 'pill good' }, '開いています') : open, del));
}

async function openRow(ch) {
  if (!(await leaveSheet(nextTo(ch, '開く')))) return;
  toggleLibrary(false);
  await loadCharacter(ch, { chosen: true });
  if (isPlayed()) goPanel({ tab: nextTab() }); // 冒険に出た人は、伸ばす所か冒険の記録から
  showTop();
}

/** 消す前に、なくなるものを知らせる。何も失わない人なら、2度押しだけで消す。 */
export async function askRemove(ch, btn) {
  const ongoing = state.trips[ch.id] ?? [];
  const solo = ongoing.filter((t) => !t.table); // 卓は、ほかの参加者のものでもあるので、一緒には消さない
  const trips = ch.history?.length ?? 0;
  if (!ongoing.length && !trips) { armTwice(btn, '本当に削除', () => remove(ch)); return; }
  const left = leftOf(ch, (await worldOf(ch.worldId ?? DEFAULT_WORLD)).rules);
  const body = [];
  if (ongoing.length) body.push(`途中の冒険${ongoing.map((t) => `『${t.title}』`).join('')}は残りますが、その冒険の記録や成長ポイントは受け取れなくなります。`);
  if (trips) body.push(`これまでの冒険${trips}回分の記録${left > 0 ? `と、残っているポイント${left}` : ''}は消えます。`);
  const pick = await askChoice({ title: `「${nameOf(ch)}」を削除しますか`, body,
    options: [{ id: 'remove', label: '消す', danger: true }, ...(solo.length ? [{ id: 'both', label: '冒険も一緒に消す', danger: true }] : [])] });
  if (pick) await remove(ch, pick === 'both' ? solo : []);
}

async function remove(ch, adventures = []) {
  try {
    for (const t of adventures) await removeAdventure(state.store, t.id);
    await state.store.characters.remove(ch.id);
  } catch (e) {
    setStatus(`削除できませんでした：${e.message ?? e.code}`, true);
    return;
  }
  state.library = state.library.filter((c) => c.id !== ch.id);
  const here = state.ch.id === ch.id;
  // 開いている人を消したら、次の人か「はじめ方」へ
  if (here) { await openFirst(); showTop(); }
  renderLibrary();
  setStatus(`「${nameOf(ch)}」を${adventures.length ? '、途中の冒険と一緒に' : ''}削除しました。${here && state.ch.id ? `「${nameOf(state.ch)}」を開いています。` : ''}`);
}
