// 絵の割り当て。id は data/backgrounds.json のid。hero_ で始まるものは、縦長の、主人公の後ろ姿。
import { h } from './dom.mjs';
import { looksModern } from '../engine/fate.mjs';

export const wide = (id) => `img/wide/${id}.jpg`;
export const thumb = (id) => `img/${isHero(id) ? 'hero' : 'thumb'}/${id}.jpg`;
const isHero = (id) => id.startsWith('hero_');

/** 転生の型の景色。ガチャの札のように、横に長い所へ敷く。 */
const ORIGIN_SCENE = { native: 'village', awakened: 'awakening', reborn: 'sacred', transferred: 'platform', summoned: 'altar', possessed: 'noble', other: 'ruins' };
/** 転生方法に専用の景色があるもの（id は data/templates/character-gacha.json の methods）。なければ型の景色を使う。 */
const METHOD_SCENE = {
  animal: 'beast_dawn', corpse: 'crypt', lab_summon: 'laboratory', weapon_summon: 'laboratory', implanted: 'laboratory', bargain: 'pact', inheritance: 'pact',
};
export const methodArt = (m) => METHOD_SCENE[m?.id] ?? ORIGIN_SCENE[m?.origin];

/** 主人公の後ろ姿（docs/art-order-06.md と 07）。人の札に使う。 */
const HERO_ART = {
  native: 'hero_native', awakened: 'hero_awakened', reborn: 'hero_reborn', transferred: 'hero_transferred', summoned: 'hero_summoned', possessed: 'hero_possessed', other: 'hero_other',
};
/** 転生方法に専用の後ろ姿があるもの。獣と契約は、景色の絵のほうに姿が入っているのでそのまま使う。 */
const METHOD_HERO = {
  corpse: 'hero_corpse', lab_summon: 'hero_laboratory', weapon_summon: 'hero_laboratory', implanted: 'hero_laboratory',
  animal: 'beast_dawn', bargain: 'pact', inheritance: 'pact',
};
/** 見本の主人公の後ろ姿（docs/art-order-09.md）。世界のidと名前で見分けるので、写しを作っても、名前を変えるまでは同じ絵が出る。 */
const NAMED_HERO = {
  'three_digits/トルデ': 'hero_torde', 'borrowed_fleet/ヤマモト': 'hero_yamamoto', 'memory_pawn/福留 善次': 'hero_fukudome',
  'winters_name/エスキル': 'hero_eskil', 'bay_unit/オトマル': 'hero_otomaru', 'oni_utsuri/喜八': 'hero_kihachi',
};
/** その転生のしかたの絵。現地人は、いまの街の世界なら村人でなく街の人にする。 */
export const originArt = (type, modern = false) => (modern && type === 'native' ? 'hero_native_modern' : HERO_ART[type]);
/** キャラクターの札の絵。見本の主人公なら、その人の絵。ガチャで引いた方法に専用の絵があればそれを、なければ転生のしかたの絵を出す（引いた後に転生のしかたを変えていたら、いまの方に合わせる）。 */
export const characterArt = (ch, world) => {
  const type = ch?.origin?.type;
  const m = ch?.origin?.fate?.method;
  return NAMED_HERO[`${ch?.worldId}/${ch?.name}`] || (m?.origin === type && METHOD_HERO[m?.id]) || originArt(type, looksModern(world));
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

/** 画面そのものの背景（docs/art-order-03.md と 06）。create と lobby は、現代の世界を選んでいるときに Modern の方を使う。 */
export const PAGE_ART = {
  world: 'bg_world', create: 'bg_create_people', createModern: 'bg_create_modern', scenario: 'bg_scenario', lobby: 'bg_lobby_people', lobbyModern: 'bg_lobby_modern_people',
  fate: 'bg_fate', ending: 'bg_ending_party', endingModern: 'bg_ending', down: 'bg_down', road: 'bg_road',
};

/** 結末の絵。旅人の絵はいまの街の話には合わないので、現代の世界では人のいない朝の丘にする。 */
export const endingArt = (world) => (looksModern(world) ? PAGE_ART.endingModern : PAGE_ART.ending);

/** 切り抜くときに残したい位置（横%・縦%）。主役が切れないように、絵ごとに決める。3つ目は、画面いっぱいに敷くときの拡大（ふつうは要らない。主役が上の端に寄りすぎた絵を下げるのに使う）。4つ目は、狭い画面と縦長の画面で敷くときの横%（横長の広い画面と違うときだけ）。 */
const FOCUS = {
  altar: [50, 22], battle: [52, 35], city: [58, 24], dungeon: [55, 40], forest: [50, 40], forest_night: [64, 44], night: [52, 66], noble: [50, 42],
  ruins: [40, 38], sacred: [60, 45], underworld: [45, 45], village: [55, 28], wasteland: [72, 30],
  closet_door: [46, 36], explorer_hall: [48, 14], ballroom: [60, 27], awakening: [61, 32], steam_city: [56, 16],
  dungeon_gate: [66, 34], platform: [52, 42], school: [54, 36], shopping_street: [50, 46], tokyo: [50, 34],
  beast_dawn: [75, 30], laboratory: [68, 36], crypt: [70, 50], pact: [70, 45],
  port: [68, 36], snow_mountain: [74, 24], crystal_cave: [60, 34], throne_room: [58, 30], bazaar: [68, 30],
  sky_island: [68, 30], prison: [53, 37], highway: [62, 40], apartment: [58, 38], abandoned_hospital: [53, 44],
  fleet_stars: [34, 0], space_pier: [14, 38], ship_bridge: [51, 40], ship_mess: [30, 38], rain_city: [92, 46], memory_vault: [0, 46], back_clinic: [18, 36],
  measure_stone: [51, 0], snow_travelers: [60, 40], winter_house: [5, 46],
  bay_machine: [8, 26, 1.25, 58], bay_hangar: [22, 20], oni_bridge: [70, 32], oni_dojo: [78, 28],
  snow_barn: [65, 27], black_ferry: [84, 33], white_tent: [0, 28, 1.25, 28], rain_parlor: [78, 34], ship_hold: [72, 28], castle_kitchen: [85, 31], bay_canteen: [100, 30, 1, 92],
  bus_camp: [100, 34, 1, 62], night_soba: [100, 32, 1, 82], print_loft: [77, 30],
  cheat_battle: [50, 40], cheat_magic: [50, 45], cheat_mind: [50, 45], cheat_sense: [50, 42], cheat_move: [52, 30], cheat_life: [50, 62],
  bg_world: [54, 33], bg_create: [70, 34], bg_create_modern: [61, 28], bg_scenario: [55, 31], bg_lobby: [78, 38], bg_lobby_modern: [50, 28],
  bg_lobby_people: [74, 34], bg_lobby_modern_people: [80, 34], bg_create_people: [81, 50], bg_ending_party: [82, 48],
  hero_torde: [50, 4], hero_yamamoto: [50, 0], hero_fukudome: [50, 5], hero_eskil: [50, 3], hero_otomaru: [50, 8], hero_kihachi: [50, 16],
  hero_native_modern: [50, 30], hero_other: [50, 34], hero_corpse: [50, 24], hero_laboratory: [50, 32],
  hero_reborn: [50, 22], hero_transferred: [50, 26], hero_summoned: [50, 26], hero_possessed: [50, 30], hero_native: [55, 26], hero_awakened: [55, 14],
  bg_fate: [52, 32], bg_ending: [66, 31], bg_down: [56, 12, 1.4], bg_road: [60, 30],
};
export const focusOf = (id) => FOCUS[id] ?? [50, 42];
export const focus = (id) => { const [x, y] = focusOf(id); return `${x}% ${y}%`; };

/** 札の絵（飾りなので読み上げない）。知らないidなら出さない。 */
export function thumbImg(id) {
  if (!id) return null;
  const tall = isHero(id);
  const img = h('img', { class: `thumb${tall ? ' tall' : ''}`, src: thumb(id), alt: '', loading: 'lazy', width: 480, height: tall ? 720 : 300, style: `object-position:${focus(id)}` });
  img.addEventListener('error', () => img.remove());
  return img;
}

/** 脇役の顔（docs/art-order-05.md）。人物の face に、data/backgrounds.json の faces のidを書いておくと、名前のそばに出る。 */
export function faceImg(npc) {
  if (!/^[a-z_]+$/.test(npc?.face ?? '')) return null;
  const img = h('img', { class: 'face', src: `img/face/${npc.face}.jpg`, alt: '', loading: 'lazy', width: 256, height: 256 });
  img.addEventListener('error', () => img.remove());
  return img;
}

/** 人の並ぶ一覧の、名前の前に置く丸い顔。絵のない人と魔物には頭文字を置いて、名前の頭をそろえる。list に顔の絵のある人がひとりもいなければ、何も置かない。 */
export function faceMark(npc, list) {
  if (!list.some((n) => n?.face)) return null;
  return faceImg(npc) ?? h('span', { class: 'face initial', 'aria-hidden': 'true' }, [...(npc?.name ?? '？')][0]);
}
