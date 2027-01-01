// 転生ガチャ：シード値から転生方法・種族・境遇と、チートの候補を引く。ブラウザ・Node 両対応の純粋なES module。
// 同じ世界・同じシード値なら必ず同じ結果になる。候補ごとにシード値から点を付け、点の高い順に選ぶので、
// 世界の決まりで選べない候補があっても、残りの順番は変わらない。AIには抽選をさせない。
import { normalizeSeed, seedScore } from './gacha.mjs';

export const FATE_AXES = ['method', 'race', 'job'];

const byScore = (seed, purpose, list) => list.map((o) => ({ o, n: seedScore(seed, `${purpose}:${o.id}`) })).sort((a, b) => b.n - a.n).map((x) => x.o);

/** 現代に近い世界か（品物の並びと、境遇の言い方）。世界に era があればそれに従い、なければジャンルの言葉から決める。 */
export const looksModern = (world) => (world?.era ? world.era === 'modern' : /現代|近未来|令和|平成|二十一世紀|21世紀/.test(`${world?.genre ?? ''}`));

/** その世界だけの境遇。なければ空。 */
const ownJobs = (world) => (Array.isArray(world?.jobs) ? world.jobs : []).filter((j) => j?.name).map((j, i) => ({ traits: [], skills: [], ...j, note: j.note ?? '', id: `w_${j.id ?? i}` }));

/** その世界の種族。世界に種族が1つしかなければそれだけ。複数いる世界では、記事の種族も「珍しい種族」として引ける。 */
function raceOptions(template, world) {
  const peoples = (world?.peoples ?? []).filter((p) => p.name);
  const own = (p) => ({ id: `w_${p.id ?? p.name}`, name: p.name, note: p.description ?? '', traits: [], local: true });
  const known = new Map();
  const extra = [];
  for (const p of peoples) {
    const r = template.races.find((x) => !known.has(x.id) && x.match.some((m) => p.name.includes(m)));
    if (r) known.set(r.id, { ...r, name: p.name, local: true }); else extra.push(own(p));
  }
  if (peoples.length === 1) return [...known.values(), ...extra];
  return [...template.races.map((r) => known.get(r.id) ?? { ...r, local: false }), ...extra];
}

/**
 * 選んだ世界で引ける候補。typeId で転生の型を固定できる。
 * 型を任せるときは、転生技能を取れない現地人は候補に入れない（ほかの型が1つもない世界を除く）。
 */
export function fateOptions(template, { origins, rules, world, typeId = null, modern = false }) {
  const own = ownJobs(world);
  const allowed = world?.reincarnation?.allowedOrigins ?? origins.map((o) => o.id);
  let methods = template.methods.filter((m) => allowed.includes(m.origin) && (!typeId || m.origin === typeId));
  // 関わる異変が決まっていれば、その異変で主役になりやすい型から引く
  const likely = world?.reincarnation?.likelyOrigins ?? [];
  if (!typeId && methods.some((m) => likely.includes(m.origin))) methods = methods.filter((m) => likely.includes(m.origin));
  if (!typeId && methods.some((m) => m.origin !== 'native')) methods = methods.filter((m) => m.origin !== 'native');
  const cheats = [...rules.reincarnation.values()].filter((t) => t.cheat);
  return {
    methods,
    races: raceOptions(template, world),
    animals: template.animals,
    jobs: own.length ? own : template.jobs.map((j) => (modern ? { ...j, ...j.modern } : j)),
    cheats,
    cheatCandidates: template.cheatCandidates,
    ownJobs: own.length > 0,
    canCheat: (m) => origins.find((o) => o.id === m.origin)?.specialSkills !== false,
  };
}

/** ある要素の候補。種族は、動物転生なら動物の中から引く。 */
export function fateList(opts, fate, axis) {
  if (axis === 'method') return opts.methods;
  if (axis === 'job') return opts.jobs;
  return opts.methods.find((m) => m.id === fate.method)?.races === 'animals' ? opts.animals : opts.races;
}

/** 抽選する。 */
export function drawFate(opts, seedText) {
  const seed = normalizeSeed(seedText);
  const fate = { seed, method: byScore(seed, 'method', opts.methods)[0].id, race: null, job: byScore(seed, 'job', opts.jobs)[0].id, cheats: [], changed: [] };
  return settle(opts, { ...fate, cheats: byScore(seed, 'cheat', opts.cheats).slice(0, opts.cheatCandidates).map((c) => c.id) });
}

/** 転生方法に合わない種族を引き直し、チートを取れない型なら候補を空にする。 */
function settle(opts, fate) {
  const races = fateList(opts, fate, 'race');
  const race = races.some((r) => r.id === fate.race) ? fate.race : byScore(fate.seed, 'race', races)[0].id;
  const method = opts.methods.find((m) => m.id === fate.method);
  const cheats = !opts.canCheat(method) ? [] : fate.cheats.length ? fate.cheats : byScore(fate.seed, 'cheat', opts.cheats).slice(0, opts.cheatCandidates).map((c) => c.id);
  return { ...fate, race, cheats };
}

/** 要素を1つ、指定したものに変える。シード値どおりでなくなった要素は changed に残す。 */
export function chooseFate(opts, fate, axis, id) {
  return settle(opts, { ...fate, [axis]: id, changed: [...new Set([...fate.changed, axis])] });
}

/** 要素を1つだけ引き直す（今と違うものになる）。チートは候補をまるごと引き直す。 */
export function redrawFate(opts, fate, axis, rng = Math.random) {
  if (axis === 'cheats') {
    const rest = opts.cheats.filter((c) => !fate.cheats.includes(c.id));
    const ids = [];
    while (ids.length < opts.cheatCandidates && rest.length) ids.push(rest.splice(Math.floor(rng() * rest.length), 1)[0].id);
    return { ...fate, cheats: ids, changed: [...new Set([...fate.changed, 'cheats'])] };
  }
  const list = fateList(opts, fate, axis).filter((o) => o.id !== fate[axis]);
  return list.length ? chooseFate(opts, fate, axis, list[Math.floor(rng() * list.length)].id) : fate;
}

/** 選んだ世界が変わったときなど、今の候補にないものを引き直して、引ける形に直す。 */
export function fitFate(opts, fate) {
  const has = (list, id) => list.some((x) => x.id === id);
  const next = { ...fate };
  if (!has(opts.methods, next.method)) next.method = byScore(next.seed, 'method', opts.methods)[0].id;
  if (!has(opts.jobs, next.job)) next.job = byScore(next.seed, 'job', opts.jobs)[0].id;
  if (next.cheats.some((id) => !has(opts.cheats, id))) next.cheats = [];
  return settle(opts, next);
}

/** 抽選結果の中身。 */
export function describeFate(opts, fate) {
  const method = opts.methods.find((m) => m.id === fate.method);
  const race = fateList(opts, fate, 'race').find((r) => r.id === fate.race);
  const job = opts.jobs.find((j) => j.id === fate.job);
  return { method, race, job, cheats: fate.cheats.map((id) => opts.cheats.find((c) => c.id === id)) };
}

/** 登録票に残す形（あとで候補の表が変わっても読めるように、名前と特徴を写す）。 */
export function fateRecord(opts, fate) {
  const d = describeFate(opts, fate);
  const short = (x) => ({ name: x.name, note: x.note });
  return {
    seed: fate.seed,
    method: { id: d.method.id, origin: d.method.origin, ...short(d.method) }, race: short(d.race), job: short(d.job),
    traits: [...new Set([...d.job.traits, ...d.race.traits, ...d.method.traits])],
    skills: d.job.skills ?? [],
    ...(d.job.kit ? { kit: d.job.kit } : {}),
  };
}

/** 転生方法・種族・境遇・チート1つの組み合わせの数。 */
export const fateTotal = (opts) => opts.methods.reduce((n, m) => n + (m.races === 'animals' ? opts.animals.length : opts.races.length) * opts.jobs.length * (opts.canCheat(m) ? opts.cheats.length : 1), 0);

/** 抽選表の点検。 */
export function checkFateTemplate(template, { origins, encounterIds, traitIds, skillIds, kits = [], cheatCount }) {
  const errors = [];
  const originIds = new Set(origins.map((o) => o.id));
  for (const [key, label] of [['methods', '転生方法'], ['races', '種族'], ['animals', '動物'], ['jobs', '境遇']]) {
    const ids = new Set();
    for (const o of template[key] ?? []) {
      const w = `${label} ${o.id}`;
      if (ids.has(o.id)) errors.push(`${w}: id 重複`);
      ids.add(o.id);
      if (!o.name || !o.note) errors.push(`${w}: name / note がない`);
      for (const t of o.traits ?? []) if (!traitIds.has(t)) errors.push(`${w}: 勧める特徴 "${t}" が未定義`);
      for (const s of o.skills ?? []) if (!skillIds.has(s)) errors.push(`${w}: 勧める技能 "${s}" が未定義`);
      if (key === 'methods' && !originIds.has(o.origin)) errors.push(`${w}: 転生の型 "${o.origin}" が未定義`);
      if (o.who && !encounterIds.has(o.who)) errors.push(`${w}: 会った相手 "${o.who}" が未定義`);
      if (key === 'races' && !o.match?.length) errors.push(`${w}: match がない`);
      if (key === 'jobs' && (!o.modern?.name || !o.modern?.note)) errors.push(`${w}: 現代での言い換え（modern）がない`);
      if (key === 'jobs') for (const [id, era] of [[o.kit, 'old'], [o.modern?.kit, 'modern']]) if (!kits.some((k) => k.id === id && (!k.era || k.era === era))) errors.push(`${w}: 初期セット "${id}" が、${era === 'modern' ? '現代' : '昔'}のセットにない`);
    }
    if (ids.size < 2) errors.push(`${label}: 候補が足りない`);
  }
  for (const id of originIds) if (!template.methods?.some((m) => m.origin === id)) errors.push(`転生の型 "${id}" に当たる転生方法がない`);
  if (!(template.cheatCandidates >= 2) || cheatCount < template.cheatCandidates) errors.push('チートの候補数が不正');
  return { errors, notes: [`転生方法 ${template.methods?.length}・種族 ${template.races?.length}・動物 ${template.animals?.length}・境遇 ${template.jobs?.length}・チート ${cheatCount}`] };
}
