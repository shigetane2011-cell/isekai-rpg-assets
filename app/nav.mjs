// 画面の切り替え。どの画面を見ているか、それぞれどこまで読んでいたかを覚える。
//   go('create')  その画面へ移り、中身が出てから返る。移った先で何かを開くときは await してから開く。
//   setMark('…')  ブラウザの見出しの頭に付ける印（「● あなたの番」など）。空で消す。
import { showHero } from './hero.mjs';

const LABEL = { play: '冒険', create: 'キャラクター', world: '世界', scenario: 'シナリオ' };
const FIRST = 'play';
const views = new Map(); // 名前 → { show(), home() }
const spots = new Map(); // 名前 → 前に見ていた縦の位置
let shown = null;
let ready = Promise.resolve();
let mark = '';

export const currentView = () => shown;

export function registerView(name, { show, home = null }) { views.set(name, { show, home }); }

const wanted = () => { const name = location.hash.slice(1); return views.has(name) ? name : FIRST; };
const paintTitle = () => { document.title = `${mark ? `${mark} ` : ''}${LABEL[shown] ?? ''}｜転生者の卓`; };
export function setMark(text) { if (text !== mark) { mark = text; paintTitle(); } }

/** 住所（#play など）に合わせて画面を出す。もう出ている画面なら何もしない。 */
export function route() {
  const view = wanted();
  if (view === shown) return ready;
  if (shown) spots.set(shown, scrollY);
  shown = view;
  document.body.dataset.view = view;
  for (const v of views.keys()) {
    document.getElementById(`view-${v}`).hidden = v !== view;
    const a = document.getElementById(`nav-${v}`);
    if (v === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  paintTitle();
  showHero(view);
  const back = spots.get(view) ?? 0;
  window.scrollTo({ top: back, behavior: 'instant' });
  const at = scrollY;
  ready = Promise.resolve(views.get(view).show()).then(() => {
    // 中身を読み込んで背が伸びてから、前に見ていた所へ戻す。待つ間に自分で動かしていたら、そのままにする
    if (shown === view && scrollY === at && back > at) window.scrollTo({ top: back, behavior: 'instant' });
  });
  return ready;
}

/** ほかの画面へ移る。中身が出そろってから返る。 */
export function go(view) {
  if (location.hash !== `#${view}`) location.hash = `#${view}`;
  return route();
}

/** 帯の、いま見ている画面の名前をもう一度押したら、その画面の始めに戻る。 */
export function wireNav() {
  for (const v of views.keys()) {
    document.getElementById(`nav-${v}`).addEventListener('click', (ev) => {
      if (v !== shown) return;
      ev.preventDefault();
      spots.delete(v);
      Promise.resolve(views.get(v).home?.()).then(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    });
  }
  window.addEventListener('hashchange', route);
}
