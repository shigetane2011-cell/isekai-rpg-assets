// 画面全体に敷く背景の絵と、上の見出し。画面ごとに覚えておき、表示中の画面の分だけを出す。
import { h } from './dom.mjs';
import { wide, focusOf } from './art.mjs';

const heroes = new Map();
const $ = (id) => document.getElementById(id);

/** ある画面の絵と見出しを決める。{ art, title, lead, scene }。scene なら場面として見出しの場所を広く取る。 */
export function setHero(view, hero) {
  heroes.set(view, hero);
  if (document.body.dataset.view === view) showHero(view);
}

/** 絵だけを差し替える。空なら今の絵のまま。 */
export function setBackdrop(view, art) {
  const o = heroes.get(view);
  if (o && art && o.art !== art) setHero(view, { ...o, art });
}

export function showHero(view) {
  const o = heroes.get(view);
  if (!o) return;
  $('hero-title').textContent = o.title;
  $('hero-lead').textContent = o.lead ?? '';
  $('hero').classList.toggle('scene', !!o.scene);
  paint(o.art ?? '');
}

/** 見せたい所が見出しの後ろ（上から約4分の1）に来るように、絵の高さと位置を決めて敷く。 */
function paint(art) {
  const box = $('backdrop');
  if (box.dataset.art === art) return;
  box.dataset.art = art;
  const old = [...box.children];
  if (!art) { box.replaceChildren(); return; }
  const [fx, fy, zoom = 1, narrow = fx] = focusOf(art);
  const x = matchMedia('(max-width: 760px), (orientation: portrait)').matches ? narrow : fx;
  const y = fy / 100;
  const at = 0.25;
  const tall = Math.min(1.4, Math.max(zoom, (1 - at) / (1 - y)));
  const top = Math.min(0, Math.max(1 - tall, at - tall * y));
  const layer = h('div', { class: 'backdrop-pic', style: `height:${(tall * 100).toFixed(1)}lvh;top:${(top * 100).toFixed(1)}lvh;background-position:${x}% ${fy}%` });
  // 読み終えてから重ねて、前の絵からゆっくり移り変わらせる
  const img = new Image();
  img.onload = () => {
    if (box.dataset.art !== art) return;
    layer.style.backgroundImage = `url("${img.src}")`;
    box.append(layer);
    const clear = () => old.forEach((x) => x.remove());
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) clear();
    else layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1000, easing: 'ease-out' }).finished.then(clear, clear);
  };
  img.src = wide(art);
}
