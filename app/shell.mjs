// 画面の切り替え（#create：転生者登録票、#play：冒険）。どちらも同じページなので、保存領域を共有する。
import './charcreator/main.mjs';
import { showPlay } from './session/main.mjs';

const VIEWS = ['create', 'play'];

function route() {
  const name = location.hash.slice(1);
  const view = VIEWS.includes(name) ? name : 'create';
  document.body.dataset.view = view;
  document.getElementById('view-play').hidden = view !== 'play';
  for (const v of VIEWS) {
    const a = document.getElementById(`nav-${v}`);
    if (v === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (view === 'play') showPlay();
}

window.addEventListener('hashchange', route);
route();
