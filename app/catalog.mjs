// 世界とシナリオの目録。公式（ページと一緒に配信したファイル）と自作（保存先の保管庫）をまとめて扱う。
import { createStore } from './adapters/store.mjs';

/** 世界を選ぶ前と、世界の書かれていない登録票に使う世界。worlds/index.json にあるもの。 */
export const DEFAULT_WORLD = 'three_digits';

const WORLD_INDEX = new URL('../worlds/index.json', import.meta.url);
const SCENARIO_INDEX = new URL('../scenarios/index.json', import.meta.url);
const BACKGROUNDS = new URL('../data/backgrounds.json', import.meta.url);
const WORLD_GACHA = new URL('../data/templates/world-gacha.json', import.meta.url);

const CHARACTER_GACHA = new URL('../data/templates/character-gacha.json', import.meta.url);

let builtinPromise = null;
function builtin() {
  builtinPromise ??= Promise.all([
    fetch(WORLD_INDEX).then((r) => r.json()),
    fetch(SCENARIO_INDEX).then((r) => r.json()),
    fetch(BACKGROUNDS).then((r) => r.json()),
  ]).then(([w, s, b]) => ({ worlds: w.worlds, scenarios: s.scenarios, backgrounds: b }));
  return builtinPromise;
}

const fileCache = new Map();
function fetchFile(path) {
  if (!fileCache.has(path)) fileCache.set(path, fetch(new URL(`../${path}`, import.meta.url)).then((r) => r.json()));
  return fileCache.get(path).then((x) => structuredClone(x));
}

/** 場所や世界の背景に選べる絵の一覧（札や画面の飾り用の絵は除く）。 */
export async function backgrounds() {
  const { backgrounds: b } = await builtin();
  return { ...b, backgrounds: b.backgrounds.filter((x) => x.scene !== false) };
}

let gachaPromise = null;
/** 世界ガチャの抽選表。 */
export function worldGacha() {
  gachaPromise ??= fetch(WORLD_GACHA).then((r) => r.json());
  return gachaPromise;
}

let fatePromise = null;
/** 転生ガチャの抽選表。 */
export function characterGacha() {
  fatePromise ??= fetch(CHARACTER_GACHA).then((r) => r.json());
  return fatePromise;
}

/**
 * 世界の一覧。各要素は { id, title, genre, summary, source: 'builtin' | 'mine' | 'shared' }。
 * shared を true にすると、ほかの人が卓で使っている自作の世界も含める（キャラクター作成用）。
 * 自作の一覧を読めないときは公式だけを返す。strict を true にすると、代わりに失敗を知らせる。
 */
export async function listWorlds({ shared = false, strict = false } = {}) {
  const [b, store] = await Promise.all([builtin(), createStore()]);
  const mine = await store.worlds.list().catch((e) => { if (strict) throw e; return []; });
  return [
    ...b.worlds.map((w) => ({ ...w, source: 'builtin' })),
    ...mine.map((w) => ({ id: w.id, version: w.version, title: w.title, genre: w.genre, summary: w.summary, weight: w.weight, cover: w.backgrounds?.[0], source: 'mine', updatedAt: w.updatedAt })),
    ...(shared && store.tables ? await store.tables.worlds.list().catch(() => []) : []).filter((w) => w.sharedBy !== store.tables.me.id)
      .map((w) => ({ id: w.id, version: w.version, title: w.title, genre: w.genre, summary: w.summary, weight: w.weight, cover: w.backgrounds?.[0], source: 'shared', updatedAt: w.updatedAt })),
  ];
}

export async function getWorld(id) {
  const b = await builtin();
  const row = b.worlds.find((w) => w.id === id);
  if (row) return { ...(await fetchFile(row.file)), source: 'builtin' };
  const store = await createStore();
  const w = await store.worlds.get(id).catch(() => null);
  if (w) return { ...w, source: 'mine' };
  const { sharedBy: _by, ...shared } = (await store.tables?.worlds.get(id).catch(() => null)) ?? {};
  return shared.id ? { ...shared, source: 'shared' } : null;
}

/** シナリオの一覧。worldId を渡すとその世界のものだけ。 */
export async function listScenarios(worldId = null) {
  const [b, store] = await Promise.all([builtin(), createStore()]);
  const mine = await store.scenarios.list().catch(() => []);
  const all = [
    ...b.scenarios.map((s) => ({ ...s, source: 'builtin' })),
    ...mine.map((s) => ({ id: s.id, version: s.version, title: s.title, worldId: s.worldId, summary: s.summary, players: s.players, pvp: s.pvp?.mode, incidents: s.incidents, sequel: s.sequel, cover: s.locations?.find((l) => l.id === s.start?.locationId)?.background, source: 'mine', updatedAt: s.updatedAt })),
  ];
  return worldId ? all.filter((s) => s.worldId === worldId) : all;
}

export async function getScenario(id) {
  const b = await builtin();
  const row = b.scenarios.find((s) => s.id === id);
  if (row) return { ...(await fetchFile(row.file)), source: 'builtin' };
  const store = await createStore();
  const s = await store.scenarios.get(id).catch(() => null);
  return s ? { ...s, source: 'mine' } : null;
}

/** 世界の重さ。はじめて選ぶ人の目安に、札に出す。 */
export const WEIGHT = { light: '気楽', medium: 'ほどほど', heavy: '重い' };

/** 用意の世界ごとの、見本の主人公。_sample に世界のidを入れて返す。読めないものは外す。 */
export async function listHeroes() {
  const { worlds } = await builtin();
  const all = await Promise.all(worlds.filter((w) => w.hero).map((w) => fetchFile(w.hero).then((c) => ({ ...c, id: null, worldId: w.id, _sample: w.id })).catch(() => null)));
  return all.filter(Boolean);
}

/** 公式とも自作とも、卓で共有された世界とも重ならない新しいidを作る（自作の保存用）。 */
export async function freeId(kind, wanted) {
  const base = String(wanted || kind).toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '') || kind;
  const taken = new Set((kind === 'world' ? await listWorlds({ shared: true }) : await listScenarios()).map((x) => x.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

/** 保存用に、目録が付けた印（source など）を外す。 */
export function stripMeta(obj) {
  const { source: _s, updatedAt: _u, ...rest } = obj;
  return rest;
}
