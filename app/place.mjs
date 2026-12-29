// いま選んでいる世界。「世界」で選んだ世界を、キャラクターとシナリオを新しく作るときの初めの世界にする。
const KEY = 'isekai-trpg.world';
let id = null;
try { id = localStorage.getItem(KEY); } catch { /* 覚えられなくても、選び直せばよい */ }

/** 選んでいる世界のid。まだ選んでいなければ null。 */
export const chosenWorld = () => id;

export function chooseWorld(next) {
  if (!next || next === id) return;
  id = next;
  try { localStorage.setItem(KEY, id); } catch { /* 同上 */ }
}
