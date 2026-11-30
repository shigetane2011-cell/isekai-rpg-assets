// 画面の切り替え。どれも同じページなので、保存領域を共有する。
//   #world：ワールド工房（GM役）　#create：転生者登録票（プレイヤー）　#scenario：シナリオ工房（GM役）　#play：冒険
import './charcreator/main.mjs';
import { showPlay } from './session/main.mjs';
import { showWorld } from './workshop/world.mjs';
import { showScenario } from './workshop/scenario.mjs';

const VIEWS = { world: showWorld, create: null, scenario: showScenario, play: showPlay };

function route() {
  const name = location.hash.slice(1);
  const view = name in VIEWS ? name : 'create';
  document.body.dataset.view = view;
  for (const v of Object.keys(VIEWS)) {
    const panel = document.getElementById(`view-${v}`);
    if (panel) panel.hidden = v !== view;
    const a = document.getElementById(`nav-${v}`);
    if (v === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  VIEWS[view]?.();
}

window.addEventListener('hashchange', route);
route();
