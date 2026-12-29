// 絵の割り当て。id は data/backgrounds.json の背景のid。
import { h } from './dom.mjs';
import { looksModern } from '../engine/fate.mjs';

export const wide = (id) => `img/wide/${id}.jpg`;
export const thumb = (id) => `img/thumb/${id}.jpg`;

/** 転生の型の絵。 */
export const ORIGIN_ART = { native: 'village', awakened: 'awakening', reborn: 'sacred', transferred: 'platform', summoned: 'altar', possessed: 'noble', other: 'ruins' };
/** 現代の世界で差し替えるもの（中世の村のままだと、いまの街の人に見えない）。 */
export const MODERN_ORIGIN_ART = { native: 'shopping_street' };
/** 転生方法に専用の絵があるもの（id は data/templates/character-gacha.json の methods）。なければ型の絵を使う。 */
const METHOD_ART = {
  animal: 'beast_dawn', corpse: 'crypt', lab_summon: 'laboratory', weapon_summon: 'laboratory', implanted: 'laboratory', bargain: 'pact', inheritance: 'pact',
};
export const methodArt = (m) => METHOD_ART[m?.id] ?? ORIGIN_ART[m?.origin];
/** キャラクターの札の絵。ガチャで引いた後に型を変えていたら、今の型の絵にする。現代の世界の現地人は、いまの街の絵にする。 */
export const characterArt = (ch, world) => {
  const type = ch?.origin?.type;
  const m = ch?.origin?.fate?.method;
  const art = m?.origin && m.origin === type ? methodArt(m) : ORIGIN_ART[type];
  return art === ORIGIN_ART[type] && looksModern(world) ? MODERN_ORIGIN_ART[type] ?? art : art;
};
/** チートの分類の絵（id は data/rules/reincarnation.json の groups）。 */
export const CHEAT_ART = { battle: 'cheat_battle', magic: 'cheat_magic', mind: 'cheat_mind', sense: 'cheat_sense', move: 'cheat_move', life: 'cheat_life' };
/** 世界ガチャの型の絵。現代ものは、引いた異変の絵にする（id は data/templates/world-gacha.json）。 */
const WORLD_TYPE_ART = { isekai: 'city', modern: 'tokyo', story: 'ballroom', bridge: 'closet_door' };
const INCIDENT_ART = {
  dungeon: 'dungeon_gate', past_life: 'shopping_street', kaii: 'abandoned_hospital', status_screen: 'awakening', gate: 'closet_door',
  old_magic: 'altar', merged: 'city', apocalypse: 'wasteland', invitation: 'pact', rewind: 'platform',
};
export const worldTypeArt = (typeId, incidentId) => INCIDENT_ART[incidentId] ?? WORLD_TYPE_ART[typeId];

/** 画面そのものの背景（docs/art-order-03.md）。create と lobby は、現代の世界を選んでいるときに Modern の方を使う。 */
export const PAGE_ART = {
  world: 'bg_world', create: 'bg_create', createModern: 'bg_create_modern', scenario: 'bg_scenario', lobby: 'bg_lobby', lobbyModern: 'bg_lobby_modern',
  fate: 'bg_fate', ending: 'bg_ending', down: 'bg_down', road: 'bg_road',
};

/** 切り抜くときに残したい位置（横%・縦%）。主役が切れないように、絵ごとに決める。3つ目は、画面いっぱいに敷くときの拡大（ふつうは要らない。主役が上の端に寄りすぎた絵を下げるのに使う）。 */
const FOCUS = {
  altar: [50, 22], battle: [52, 35], city: [58, 24], dungeon: [55, 40], forest: [50, 40], night: [52, 66], noble: [50, 42],
  ruins: [40, 38], sacred: [60, 45], underworld: [45, 45], village: [55, 42], wasteland: [72, 30],
  closet_door: [46, 36], explorer_hall: [48, 14], ballroom: [60, 27], awakening: [61, 32], steam_city: [56, 16],
  dungeon_gate: [66, 34], platform: [52, 42], school: [54, 36], shopping_street: [50, 46], tokyo: [50, 34],
  beast_dawn: [75, 30], laboratory: [68, 36], crypt: [70, 50], pact: [70, 45],
  port: [68, 36], snow_mountain: [74, 24], crystal_cave: [60, 34], throne_room: [58, 30], bazaar: [68, 30],
  sky_island: [68, 30], prison: [53, 37], highway: [62, 40], apartment: [58, 38], abandoned_hospital: [53, 44],
  cheat_battle: [50, 40], cheat_magic: [50, 45], cheat_mind: [50, 45], cheat_sense: [50, 42], cheat_move: [52, 30], cheat_life: [50, 62],
  bg_world: [54, 33], bg_create: [70, 34], bg_create_modern: [61, 28], bg_scenario: [55, 31], bg_lobby: [78, 38], bg_lobby_modern: [50, 28],
  bg_fate: [52, 32], bg_ending: [66, 31], bg_down: [56, 12, 1.4], bg_road: [60, 30],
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

/** 脇役の顔（docs/art-order-05.md）。絵が届いたら、ここにidを足す。人物の face にidを書いておくと、名前のそばに出る。 */
export const FACES = [];
export function faceImg(npc) {
  if (!npc?.face || !FACES.includes(npc.face)) return null;
  const img = h('img', { class: 'face', src: `img/face/${npc.face}.jpg`, alt: '', loading: 'lazy', width: 256, height: 256 });
  img.addEventListener('error', () => img.remove());
  return img;
}
