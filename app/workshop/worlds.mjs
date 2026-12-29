// 世界とシナリオの画面に並べる世界と、そこにいる自分のキャラクター・シナリオを読む。
import { listScenarios, listWorlds } from '../catalog.mjs';
import { draftShelf } from './drafts.mjs';
import { chosenWorld } from '../place.mjs';

/** 卓で共有されたほかの人の世界は、自分のキャラクターかシナリオ（書きかけも）がある世界と、いま選んでいる世界（also も）だけを入れる。 */
export async function surveyWorlds(store, also = []) {
  const [rows, people, stories] = await Promise.all([listWorlds({ shared: true }).catch(() => []), store.characters.list().catch(() => []), listScenarios().catch(() => [])]);
  const used = new Set([...[...people, ...stories, ...draftShelf('scenario').list().map((x) => x.data)].map((x) => x.worldId), chosenWorld(), ...also]);
  return { worlds: rows.filter((w) => w.source !== 'shared' || used.has(w.id)), people, stories };
}

/** 選択欄に並べる、世界のまとまり [[見出し, 世界の列]]。 */
export const worldGroups = (worlds) => [['自作', 'mine'], ['卓の世界', 'shared'], ['公式', 'builtin']].map(([label, source]) => [label, worlds.filter((w) => w.source === source)]).filter(([, list]) => list.length);
