// 絵の割り当て。id は data/backgrounds.json の背景のid。
import { h } from './dom.mjs';

export const wide = (id) => `img/wide/${id}.jpg`;
export const thumb = (id) => `img/thumb/${id}.jpg`;

/** 転生の型の絵。 */
export const ORIGIN_ART = { native: 'village', awakened: 'awakening', reborn: 'sacred', transferred: 'platform', summoned: 'altar', possessed: 'noble', other: 'ruins' };
/** 世界ガチャの型の絵。 */
export const WORLD_TYPE_ART = { isekai: 'city', reverse: 'tokyo', dungeon: 'dungeon_gate', story: 'ballroom', bridge: 'closet_door' };

/**
 * 画面そのものの背景。専用の絵（docs/art-order-03.md）が届くまでは、今ある絵で代わりをする。
 * null は「絵を変えない」。
 */
export const PAGE_ART = {
  world: 'wasteland', create: 'altar', createModern: 'tokyo', scenario: 'night', lobby: 'city', lobbyModern: 'shopping_street',
  fate: null, ending: null, down: 'underworld', road: 'forest',
};

/** 切り抜くときに残したい位置（横%・縦%）。主役が切れないように、絵ごとに決める。 */
const FOCUS = {
  altar: [50, 22], battle: [52, 35], city: [58, 24], dungeon: [55, 40], forest: [50, 40], night: [52, 66], noble: [50, 42],
  ruins: [40, 38], sacred: [60, 45], underworld: [45, 45], village: [55, 42], wasteland: [72, 30],
  closet_door: [46, 36], explorer_hall: [48, 14], ballroom: [60, 27], awakening: [61, 32], steam_city: [56, 16],
  dungeon_gate: [66, 34], platform: [52, 42], school: [54, 36], shopping_street: [50, 46], tokyo: [50, 34],
};
export const focusOf = (id) => FOCUS[id] ?? [50, 42];
export const focus = (id) => { const [x, y] = focusOf(id); return `${x}% ${y}%`; };

/** 札の絵（飾りなので読み上げない）。知らないidなら出さない。 */
export function thumbImg(id) {
  if (!id) return null;
  const img = h('img', { class: 'thumb', src: thumb(id), alt: '', loading: 'lazy', width: 480, height: 300, style: `object-position:${focus(id)}` });
  img.addEventListener('error', () => img.remove());
  return img;
}
