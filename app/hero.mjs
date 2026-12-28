// 画面の上に置く大きな絵と見出し。画面ごとに覚えておき、表示中の画面の分だけを出す。
import { wide, focus } from './art.mjs';

const heroes = new Map();
const $ = (id) => document.getElementById(id);

/** ある画面の絵と見出しを決める。{ art, title, lead, scene }。scene なら場面として大きく出す。 */
export function setHero(view, hero) {
  heroes.set(view, hero);
  if (document.body.dataset.view === view) showHero(view);
}

export function showHero(view) {
  const o = heroes.get(view);
  if (!o) return;
  $('hero-title').textContent = o.title;
  $('hero-lead').textContent = o.lead ?? '';
  $('hero').classList.toggle('scene', !!o.scene);
  const pic = $('hero-pic');
  if (pic.dataset.art === (o.art ?? '')) return;
  pic.dataset.art = o.art ?? '';
  pic.style.backgroundImage = o.art ? `url("${wide(o.art)}")` : '';
  pic.style.backgroundPosition = focus(o.art);
  // 絵が変わったときだけ、ゆっくり現れる
  pic.classList.remove('arrive');
  void pic.offsetWidth;
  pic.classList.add('arrive');
}
