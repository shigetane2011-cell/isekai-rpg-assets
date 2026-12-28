// 画面の切り替え。どれも同じページなので、保存領域を共有する。
//   #world：ワールド工房（GM役）　#create：転生者登録票（プレイヤー）　#scenario：シナリオ工房（GM役）　#play：冒険
import { showCreate } from './charcreator/main.mjs';
import { setHero, showHero } from './hero.mjs';
import { PAGE_ART } from './art.mjs';
import { showPlay, playState, restorePlay } from './session/main.mjs';
import { showWorld, worldState, restoreWorld } from './workshop/world.mjs';
import { showScenario, scenarioState, restoreScenario } from './workshop/scenario.mjs';

const VIEWS = { world: showWorld, create: showCreate, scenario: showScenario, play: showPlay };

setHero('world', { art: PAGE_ART.world, title: 'ワールド工房', lead: '遊ぶ世界を作ります。ガチャで引くか、思いつきを書いてAIに下書きしてもらえます。' });
setHero('create', { art: PAGE_ART.create, title: '転生者登録票', lead: 'どの世界で、どんな人として遊ぶかを決めます。' });
setHero('scenario', { art: PAGE_ART.scenario, title: 'シナリオ工房', lead: '選んだ世界で遊ぶシナリオを作ります。' });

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
  showHero(view);
  VIEWS[view]?.();
}

function start(saved) {
  restoreWorld(saved?.world);
  restoreScenario(saved?.scenario);
  restorePlay(saved?.play);
  window.addEventListener('hashchange', route);
  route();
}

// ページの新しい版が届いて読み込み直されても、書きかけの世界・シナリオ・行動文と、開いていた冒険を引き継ぐ
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ world: worldState(), scenario: scenarioState(), play: playState() }));
if (hot?.ready) hot.ready(start); else start(hot?.data ?? {});
