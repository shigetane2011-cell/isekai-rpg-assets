// 絵の割り当て。id は data/backgrounds.json の背景のid。
import { h } from './dom.mjs';

export const wide = (id) => `img/wide/${id}.jpg`;
export const thumb = (id) => `img/thumb/${id}.jpg`;

/** 転生の型の絵。 */
export const ORIGIN_ART = { native: 'village', awakened: 'dungeon', reborn: 'sacred', transferred: 'wasteland', summoned: 'altar', possessed: 'noble', other: 'ruins' };
/** 世界ガチャの型の絵。 */
export const WORLD_TYPE_ART = { isekai: 'city', reverse: 'night', dungeon: 'dungeon', story: 'noble', bridge: 'wasteland' };

/** 札の絵（飾りなので読み上げない）。知らないidなら出さない。 */
export function thumbImg(id) {
  if (!id) return null;
  const img = h('img', { class: 'thumb', src: thumb(id), alt: '', loading: 'lazy', width: 480, height: 300 });
  img.addEventListener('error', () => img.remove());
  return img;
}
