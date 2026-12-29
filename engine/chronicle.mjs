// 冒険の記録。終わった冒険の出来事・人との関係・足どり・残った約束をキャラクターに残し、次の冒険のGMへ渡す。
// 記録には、PCが知り得たことだけを書く（GMだけの情報は入れない）。ブラウザ・Node 両対応の純粋なES module。

const RELATION = { hostile: '敵対している', unfriendly: '冷たくされている', neutral: '顔見知り', favorable: '好意を持たれている', friendly: '親しい' };
/** 文の長さと数の上限。登録票の手直しにも、AIの返答にも同じものを使う。 */
export const LIMIT = { summary: 700, place: 80, relation: 40, change: 160, line: 160, people: 14, lines: 8, route: 20 };

const cut = (x, n) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const lines = (xs, n = LIMIT.lines) => (Array.isArray(xs) ? xs : []).map((x) => cut(x, LIMIT.line)).filter(Boolean).slice(0, n);

/** そのPCが知っている記録だけにする（ほかのPCのひそかな行動は除く）。me は PCのid。1人用では null。 */
export const knownTo = (log, me) => log.filter((e) => e.visibility !== 'actor' || !me || e.pid === me);

/** 通った場所の名前を、順に。続けて同じ場所にいた分は1つにまとめる。 */
export function routeOf(s, log) {
  const name = (id) => s.scenario.locations.find((l) => l.id === id)?.name;
  const out = [];
  for (const id of [s.scenario.start.locationId, ...log.map((e) => e.location), s.location]) {
    const n = id && name(id);
    if (n && out.at(-1) !== n) out.push(n);
  }
  return out.length > LIMIT.route ? [out[0], '…', ...out.slice(-LIMIT.route + 2)] : out;
}

/** 冒険で会った人・魔物と、初めと終わりの関係。記録に名前が出てきた者だけを数える。 */
export function metPeople(s, log) {
  const text = log.map((e) => [e.action, e.resultText, e.narration].filter(Boolean).join(' ')).join('\n');
  return s.scenario.npcs.filter((n) => s.npcs[n.id] && text.includes(n.name.replace(/[（(].*$/, ''))).map((def) => {
    const rt = s.npcs[def.id];
    const tamer = rt.tamed ? (s.members ? s.pcs[rt.tamer]?.name : 'あなた') : null;
    return {
      name: def.name, kind: def.kind, from: def.attitude ?? 'neutral', to: rt.attitude,
      relation: tamer ? `${tamer ?? '仲間'}の配下` : RELATION[rt.attitude] ?? rt.attitude,
      state: { defeated: '倒れた', gone: '去っていった' }[rt.status] ?? '',
    };
  });
}

/**
 * AIに頼らずに書ける分の記録。冒険が終わった時点で必ず残し、AIがまとめた記録ができたら置き換える。
 * companions は一緒に冒険したPCの名前。
 */
export function draftRecord(s, log, { sid, me = null, at }) {
  const mine = knownTo(log, me);
  const people = metPeople(s, mine).filter((p) => p.kind === 'npc' || p.from !== p.to).map((p) => ({ name: p.name, relation: p.relation, change: p.state }));
  const mates = s.members ? s.members.filter((id) => id !== me).map((id) => ({ name: s.pcs[id].name || '名前なし', relation: '一緒に冒険した仲間', change: '' })) : [];
  return {
    sid, at, auto: true,
    title: s.scenario.title, scenarioId: s.scenarioId ?? s.scenario.id, worldId: s.worldId ?? s.world?.id, world: s.world?.title ?? '',
    ending: s.ending?.title ?? '',
    summary: cut([s.summary, s.ending?.text].filter(Boolean).join(' '), LIMIT.summary),
    place: s.scenario.locations.find((l) => l.id === s.location)?.name ?? '',
    route: routeOf(s, mine),
    people: [...mates, ...people].slice(0, LIMIT.people),
    threads: [], facts: [],
  };
}

/** AIの返答や手直しした内容を、記録の形に整える。書かれていない欄は base のまま。 */
export function cleanRecord(raw, base) {
  const people = Array.isArray(raw?.people) ? raw.people.map((p) => ({ name: cut(p?.name, 40), relation: cut(p?.relation, LIMIT.relation), change: cut(p?.change, LIMIT.change) })).filter((p) => p.name) : null;
  const seen = new Set();
  const out = {
    ...base,
    summary: cut(raw?.summary, LIMIT.summary) || base.summary,
    place: cut(raw?.place, LIMIT.place) || base.place,
    people: people ? people.filter((p) => !seen.has(p.name) && seen.add(p.name)).slice(0, LIMIT.people) : base.people,
    threads: Array.isArray(raw?.threads) ? lines(raw.threads) : base.threads,
    facts: Array.isArray(raw?.facts) ? lines(raw.facts) : base.facts,
  };
  delete out.auto;
  return out;
}

/** 記録をキャラクターに残す。同じ冒険の記録は1つだけ。まとめ直した記録を、機械が書いた分で上書きしない。 */
export function keepRecord(ch, record) {
  const list = ch.chronicle ?? [];
  const i = list.findIndex((r) => r.sid === record.sid);
  if (i >= 0 && record.auto && !list[i].auto) return ch;
  return { ...ch, chronicle: i < 0 ? [...list, record] : list.map((r, k) => (k === i ? record : r)) };
}

// ---------- 手直し（1行に1つの文で書く） ----------

export const peopleText = (people) => (people ?? []).map((p) => [p.name, [p.relation, p.change].filter(Boolean).join('。')].filter(Boolean).join('：')).join('\n');
export const linesText = (xs) => (xs ?? []).join('\n');
export const readLines = (text) => String(text ?? '').split('\n').map((x) => x.replace(/^[\s・\-*]+/, '').trim()).filter(Boolean);
/** 「名前：関係。変わったこと」の行を読む。関係の書き方が元のままなら、分け方も元のままにする。 */
export function readPeople(text, before = []) {
  return readLines(text).map((l) => {
    const [, name, rest = ''] = /^([^：:]+)[：:]?\s*([\s\S]*)$/.exec(l) ?? [null, l, ''];
    const old = before.find((p) => p.name === name.trim() && peopleText([p]) === l);
    if (old) return old;
    const i = rest.indexOf('。');
    return i < 0 || i > LIMIT.relation ? { name: name.trim(), relation: i < 0 ? rest : '', change: i < 0 ? '' : rest } : { name: name.trim(), relation: rest.slice(0, i), change: rest.slice(i + 1).replace(/。$/, '') };
  });
}

// ---------- 次の冒険へ渡す ----------

/**
 * 次の冒険のGMに渡す過去。同じ世界の記録は新しい順に詳しく、ほかの世界は一言だけ。
 * いまのシナリオを前にも遊んでいたら、その回の記録は渡さない（同じ出来事がもう一度起きて、話が食い違うため）。
 */
export function pastOf(ch, worldId, scenarioId) {
  const all = (ch.chronicle ?? []).filter((r) => r.scenarioId !== scenarioId);
  const here = all.filter((r) => r.worldId === worldId);
  const people = new Map();
  for (const r of here) for (const p of r.people ?? []) {
    people.delete(p.name); // 新しい関係で置き直し、最近会った人を後ろにする
    people.set(p.name, { ...p, title: r.title });
  }
  return {
    recent: here.slice(-3).reverse(),
    older: here.slice(0, -3).slice(-8).reverse(),
    elsewhere: all.filter((r) => r.worldId !== worldId).slice(-3).reverse(),
    people: [...people.values()].reverse().slice(0, 24),
    replay: (ch.chronicle ?? []).some((r) => r.scenarioId === scenarioId),
  };
}

/** 同じ世界で、ほかのキャラクターの冒険が残した変化。いまのシナリオの分と、いま冒険する本人の分は除く。 */
export function worldNews(characters, worldId, scenarioId, exceptIds = []) {
  const seen = new Set();
  return characters.filter((c) => c.id && !exceptIds.includes(c.id)).flatMap((c) => (c.chronicle ?? []).filter((r) => r.worldId === worldId && r.scenarioId !== scenarioId && r.facts?.length)
    .map((r) => ({ who: c.name || '名前なし', sid: r.sid, title: r.title, at: r.at, facts: r.facts })))
    .filter((r) => !seen.has(r.sid) && seen.add(r.sid)).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-6);
}

/** 冒険に持っていく記録。長く遊んでも、冒険の保存データが重くならないようにする。 */
export const packPast = (ch) => (ch.chronicle?.length > 14 ? ch.chronicle.slice(-14) : ch.chronicle);

// ---------- 登録票への取り込み ----------

const FROM_PLAY = ['equipment', 'money', 'purse', 'carried', 'returned', 'keepsakes', 'pointsDebt', 'pointsTotal', 'history', 'before', 'freed'];
const newer = (a, b) => String(a.edited ?? a.at ?? '') > String(b.edited ?? b.at ?? '') || (!a.auto && b.auto);

/** 登録票で開いているあいだに、冒険の結果が保存先へ入ったか。 */
export function hasNews(ch, saved) {
  return (saved.returned?.length ?? 0) > (ch.returned?.length ?? 0) || (saved.history?.length ?? 0) > (ch.history?.length ?? 0)
    || (saved.chronicle ?? []).some((r) => { const mine = (ch.chronicle ?? []).find((x) => x.sid === r.sid); return !mine || newer(r, mine); });
}

/** 開いている登録票に、保存先に入った冒険の結果を写す。名前や技能など、冒険が触らない欄の書きかけは残す。isRelic(id) は品を持つ特徴か。 */
export function takeNews(ch, saved, isRelic) {
  const out = { ...ch };
  if ((saved.returned?.length ?? 0) > (ch.returned?.length ?? 0) || (saved.history?.length ?? 0) > (ch.history?.length ?? 0)) {
    for (const k of FROM_PLAY) if (saved[k] === undefined) delete out[k]; else out[k] = structuredClone(saved[k]);
    out.traits = (ch.traits ?? []).filter((t) => !saved.freed?.includes(t.id)).map((t) => {
      const s = isRelic(t.id) ? saved.traits?.find((x) => x.id === t.id) : null;
      if (!s) return t;
      const { lost: _l, ...rest } = t;
      return s.lost ? { ...rest, lost: true } : rest;
    });
  }
  const list = [...(ch.chronicle ?? [])];
  for (const r of saved.chronicle ?? []) { const i = list.findIndex((x) => x.sid === r.sid); if (i < 0) list.push(structuredClone(r)); else if (newer(r, list[i])) list[i] = structuredClone(r); }
  if (list.length) out.chronicle = list;
  return out;
}
