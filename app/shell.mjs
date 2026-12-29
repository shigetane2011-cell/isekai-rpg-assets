// ページの入口。4つの画面を登録して、住所（#play など）に合わせて出す。どれも同じページなので、保存領域を共有する。
//   #play：冒険（最初に出る画面）　#create：キャラクター　#world：世界を作る　#scenario：シナリオを作る
import { showCreate } from './charcreator/main.mjs';
import { setHero } from './hero.mjs';
import { PAGE_ART } from './art.mjs';
import { registerView, wireNav, route, currentView } from './nav.mjs';
import { showPlay, playHome, playState, restorePlay } from './session/main.mjs';
import { showWorld, worldState, restoreWorld } from './workshop/world.mjs';
import { showScenario, scenarioState, restoreScenario } from './workshop/scenario.mjs';

registerView('play', { show: showPlay, home: playHome });
registerView('create', { show: showCreate });
registerView('world', { show: showWorld });
registerView('scenario', { show: showScenario });

setHero('world', { art: PAGE_ART.world, title: '世界を作る', lead: '遊ぶ世界を作ります。ガチャで引くか、思いつきを書いてAIに下書きしてもらえます。' });
setHero('create', { art: PAGE_ART.create, title: '転生者登録票', lead: '自分のキャラクターを作って保存します。' });
setHero('scenario', { art: PAGE_ART.scenario, title: 'シナリオを作る', lead: '選んだ世界で遊ぶシナリオを作ります。' });

function start(saved) {
  restoreWorld(saved?.world);
  restoreScenario(saved?.scenario);
  restorePlay(saved?.play);
  if (saved?.view && !location.hash) history.replaceState(null, '', `#${saved.view}`);
  wireNav();
  route();
}

// ページの新しい版が届いて読み込み直されても、見ていた画面、書きかけの世界・シナリオ・行動文、開いていた冒険を引き継ぐ
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ view: currentView(), world: worldState(), scenario: scenarioState(), play: playState() }));
if (hot?.ready) hot.ready(start); else start(hot?.data ?? {});
