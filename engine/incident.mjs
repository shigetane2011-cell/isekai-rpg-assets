// 異変：いつもの日常に入り込んでくる非日常（ダンジョンの出現、前世持ち、怪異など）。
// 世界は「土台（ふだんの世界）」と「異変の一覧 incidents」を持ち、どの異変が起きているかはシナリオが選ぶ。
// 冒険を始めるときに、選ばれた異変を土台に重ねて1つの世界にする。その先の仕組みは、異変のことを知らなくてよい。

/** 1つの話で同時に起きる異変の上限。 */
export const MAX_INCIDENTS = 2;

const listOf = (v) => (Array.isArray(v) ? v : []);
export const incidentsOf = (world) => listOf(world?.incidents);

/** シナリオで起きている異変のid。シナリオに指定がなければ、世界の既定（なければ先頭）の1つ。 */
export function incidentIdsOf(world, scenario) {
  const known = incidentsOf(world).map((x) => x.id);
  const ids = listOf(scenario?.incidents).filter((id) => known.includes(id)).slice(0, MAX_INCIDENTS);
  return ids.length || !known.length ? ids : [known.includes(world.defaultIncident) ? world.defaultIncident : known[0]];
}

const text = (...xs) => xs.map((x) => String(x ?? '').trim()).filter(Boolean).join('\n');
const LISTS = ['regions', 'factions', 'peoples', 'glossary'];

/** 土台の世界に、選んだ異変を重ねた世界を返す。元の世界は変えない。異変のない世界は、写しをそのまま返す。 */
export function withIncidents(world, ids) {
  const { incidents, defaultIncident: _d, ...base } = structuredClone(world);
  const on = listOf(ids).map((id) => listOf(incidents).find((x) => x.id === id)).filter(Boolean);
  if (!on.length) return incidents ? { ...base, incidents, ...(_d ? { defaultIncident: _d } : {}) } : base;
  const each = (key) => on.map((x) => (x[key] ? `「${x.name}」${x[key]}` : ''));
  const re = base.reincarnation ?? {};
  return {
    ...base,
    genre: `${base.genre}（${on.map((x) => x.name).join('＋')}）`,
    summary: text(base.summary, ...on.map((x) => x.summary)),
    magic: text(base.magic, ...each('magic')),
    reincarnation: {
      ...re, fromWorlds: text(re.fromWorlds, ...on.map((x) => x.fromWorlds)), commonKnowledge: text(re.commonKnowledge, ...on.map((x) => x.commonKnowledge)),
      likelyOrigins: [...new Set(on.flatMap((x) => listOf(x.origins)))],
    },
    ...Object.fromEntries(LISTS.map((k) => [k, [...listOf(base[k]), ...on.flatMap((x) => listOf(x[k]))]])),
    backgrounds: [...new Set([...listOf(base.backgrounds), ...on.flatMap((x) => listOf(x.backgrounds))])],
    gmGuide: text(base.gmGuide, ...each('gmGuide'),
      on.length > 1 ? '2つの異変は、別々の出来事として並べない。片方の謎や人物が、もう片方に関わるように絡める。' : '',
      'PCの転生の型がこの異変に当てはまらないときは、世間に知られていない例外として扱い、登場を拒まない。'),
    secrets: text(base.secrets, ...each('secrets')),
    activeIncidents: on.map(({ id, name }) => ({ id, name })),
  };
}

/**
 * 世界ガチャで引いた異変に、AIが書いた中身を合わせる。どの異変が起きるか・主役になりやすい型は抽選で決まっているので、
 * AIが数や種類を変えて返しても、引いたとおりに戻す。
 */
export function fitIncidents(written, drawn) {
  const list = listOf(written);
  return drawn.map((d, i) => {
    const x = list.find((y) => y?.id === d.id) ?? list[i] ?? {};
    return { ...x, id: d.id, name: String(x.name ?? '').trim() || d.name, summary: String(x.summary ?? '').trim() || d.note, origins: [...d.origins] };
  });
}

/** GMだけが知ることを外した世界（ほかの参加者がキャラクターを作るために共有する分）。 */
export function openWorld(world) {
  const { secrets: _s, gmGuide: _g, gacha: _r, ...open } = structuredClone(world);
  if (open.incidents) open.incidents = open.incidents.map(({ secrets: _xs, gmGuide: _xg, ...x }) => x);
  return open;
}

/** 異変の一覧の点検。ctx は checkRuleData の文脈、allowed は世界で選べる転生の型。report(at, 遊ぶ人の言葉, 詳しい文) を渡すと、直す場所と一緒に知らせる。 */
export function checkIncidents(ctx, world, allowed, report = null) {
  const errors = [];
  const bad = (at, text, raw) => { errors.push(raw); report?.(at, text, raw); };
  if (world.incidents !== undefined && !Array.isArray(world.incidents)) { bad('incidents', '異変の書き方が読めません', 'incidents（異変）は配列'); return errors; }
  const ids = new Set();
  incidentsOf(world).forEach((x, i) => {
    const w = `異変 ${x.name || x.id || '（名前なし）'}`;
    const at = `incidents/${i}`;
    const who = `異変「${x.name || `${i + 1}番目`}」`;
    if (!/^[a-z][a-z0-9_]*$/.test(x.id ?? '')) bad(at, `${who}の内部の番号が正しくありません`, `${w}: id "${x.id}" は英小文字・数字・_ のみ`);
    if (ids.has(x.id)) bad(at, `${who}の内部の番号が、ほかの異変とぶつかっています`, `${w}: id 重複`);
    ids.add(x.id);
    for (const k of ['name', 'summary']) if (!String(x[k] ?? '').trim()) bad(`${at}/${k}`, `${who}の${k === 'name' ? '名前' : '「何が起きたか」'}がまだです`, `${w}: ${k === 'name' ? '名前' : '紹介'}がない`);
    for (const o of listOf(x.origins)) if (!allowed.includes(o)) bad(`${at}/origins`, `${who}の主役になりやすい転生のしかたに、この世界では選べないものが混じっています`, `${w}: 主役になりやすい型 "${o}" が、この世界で選べる転生の型にない`);
    for (const b of listOf(x.backgrounds)) if (!ctx.bgIds.has(b)) bad(at, `${who}に、使えない絵が混じっています`, `${w}: 背景 "${b}" が data/backgrounds.json にない`);
    listOf(x.glossary).forEach((g, k) => { if (!g.term || !g.meaning) bad(`${at}/glossary/${k}/${g.term ? 'meaning' : 'term'}`, `${who}の用語集に、書きかけの行があります`, `${w}: 用語集に term / meaning がない`); });
    for (const k of ['regions', 'factions', 'peoples']) listOf(x[k]).forEach((y, n) => { if (!y.name) bad(`${at}/${k}/${n}/name`, `${who}に、名前のない${{ regions: '地域', factions: '勢力', peoples: '種族・民' }[k]}があります`, `${w}: ${k} に name がない`); });
  });
  if (world.defaultIncident !== undefined && !ids.has(world.defaultIncident)) bad('incidents', 'ふだん起きている異変が、一覧にありません', `既定の異変 "${world.defaultIncident}" が一覧にない`);
  return errors;
}
