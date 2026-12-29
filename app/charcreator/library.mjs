// 登録票の「ほかの人を開く」：保存したキャラクターの一覧と、削除。
import { buildRules, pointBreakdown } from '../../engine/points.mjs';
import { worldExtension } from '../../engine/validate.mjs';
import { getWorld } from '../catalog.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { h, $, askChoice, armTwice, bringTo } from '../dom.mjs';
import { state, isPlayed, setStatus, loadCharacter, leaveSheet, openFirst, goPanel, nextTab, showTop, nameOf, nextTo } from './main.mjs';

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

/** 終わっていない冒険を、キャラクターのidごとに集める。{ id: [冒険の名前] }。 */
async function findOngoing() {
  const out = {};
  const add = (id, title) => { (out[id] ??= []).push(title || '名前のない冒険'); };
  const solo = (await state.store.sessions.list().catch(() => [])).filter((s) => s.status !== 'ended').slice(0, 12);
  await Promise.all(solo.map(async (s) => {
    const id = (await state.store.sessions.load(s.id).catch(() => null))?.state?.pc?.id;
    if (state.library.some((c) => c.id === id)) add(id, s.scenarioTitle);
  }));
  // 複数人の卓は、札に席の名前だけが載っている
  const tables = state.store.tables;
  for (const card of tables ? await firstRows(tables) : []) {
    if (card.status === 'ended') continue;
    const seat = Object.values(card.people ?? {}).find((p) => p?.by?.includes(tables.me.id));
    for (const c of state.library) if (seat && c.name === seat.name) add(c.id, card.title);
  }
  return out;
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
  $('#btn-library').textContent = state.library.length ? `ほかの人を開く（${state.library.length}）` : 'ほかの人を開く';
  if ($('#library-sec').hidden) return;
  const box = $('#library');
  if (!state.library.length) {
    if (state.libraryReady) box.replaceChildren(h('p', { class: 'empty' }, 'まだ保存したキャラクターはいません。「保存する」を押すと、ここに並びます。'));
    return;
  }
  const mine = ++turn;
  const [worlds, ongoing] = await Promise.all([
    Promise.all([...new Set(state.library.map((c) => c.worldId))].map(async (id) => [id, await worldOf(id ?? 'astra')])).then((x) => new Map(x)),
    findOngoing(),
  ]);
  if (mine !== turn) return; // 待っている間に、新しい一覧が届いた
  const seen = openedAt();
  box.replaceChildren(...state.library.map((ch) => row(ch, worlds.get(ch.worldId), ongoing[ch.id] ?? [], seen[ch.id] ?? ch.updatedAt)));
}

function row(ch, { title, world, rules }, ongoing, when) {
  const here = state.ch.id === ch.id;
  let left = 0;
  try { left = pointBreakdown(rules, ch).unspent; } catch { /* 数えられない人には出さない */ }
  const trips = ch.history?.length ?? 0;
  const pill = (text, cls = '') => h('span', { class: `pill ${cls}` }, text);
  const open = h('button', { class: 'btn small', type: 'button', id: `open-${ch.id}`, onclick: () => openRow(ch) }, '開く');
  const del = h('button', { class: 'btn small', type: 'button', id: `del-${ch.id}` }, '削除');
  del.addEventListener('click', () => askRemove(ch, del, { ongoing, trips, left }));
  return h('div', { class: `lib-item${here ? ' here' : ''}` },
    thumbImg(characterArt(ch, world)),
    h('div', { class: 'who' },
      h('b', {}, nameOf(ch)),
      h('div', { class: 'pills' }, pill(title), trips ? pill(`冒険${trips}回`) : null, ongoing.length ? pill('冒険の途中', 'warn') : null, left > 0 ? pill(`残り${left}pt`, 'good') : null),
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
async function askRemove(ch, btn, { ongoing, trips, left }) {
  const name = `「${nameOf(ch)}」`;
  if (!ongoing.length && !trips) { armTwice(btn, '本当に削除', () => remove(ch)); return; }
  const body = [];
  if (ongoing.length) body.push(`冒険${ongoing.map((t) => `「${t}」`).join('')}が途中です。消すと、その冒険の結果は戻りません。`);
  if (trips) body.push(`冒険${trips}回分の記録${left > 0 ? `と、残っているポイント${left}` : ''}も消えます。`);
  const pick = await askChoice({ title: `${name}を削除しますか`, body, options: [{ id: 'remove', label: '削除する', danger: true }] });
  if (pick === 'remove') await remove(ch);
}

async function remove(ch) {
  try { await state.store.characters.remove(ch.id); } catch (e) {
    setStatus(`削除できませんでした：${e.message ?? e.code}`, true);
    return;
  }
  state.library = state.library.filter((c) => c.id !== ch.id);
  const here = state.ch.id === ch.id;
  // 開いている人を消したら、次の人か「はじめ方」へ
  if (here) await openFirst();
  renderLibrary();
  setStatus(`「${nameOf(ch)}」を削除しました。${here && state.ch.id ? `「${nameOf(state.ch)}」を開いています。` : ''}`);
}
