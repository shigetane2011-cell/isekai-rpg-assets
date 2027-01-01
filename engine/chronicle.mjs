// 冒険の記録。終わった冒険の出来事・人との関係・足どり・残った約束をキャラクターに残し、次の冒険のGMへ渡す。
// 記録には、PCが知り得たことだけを書く（GMだけの情報は入れない）。ブラウザ・Node 両対応の純粋なES module。

import { voiceText } from './cast.mjs';

const RELATION = { hostile: '敵対している', unfriendly: '冷たい', neutral: '顔見知り', favorable: '好意的', friendly: '友好的' };
/** 文の長さと数の上限。登録票の手直しにも、AIの返答にも同じものを使う。 */
export const LIMIT = { summary: 700, place: 80, relation: 40, change: 160, line: 160, people: 14, lines: 8, route: 20, voice: 110 };
/** 冒険に持っていく記録と、登録票に残す記録の大きさの上限（JSONの文字数）。1つの保存データの上限（256KiB）を超えないため。 */
const ROOM = { carry: 24000, sheet: 40000 };

const cut = (x, n) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
/** 後ろのほうを残して切る（話は、終わりのほうが大事なため）。 */
const tail = (x, n) => { const t = cut(x, Infinity); return t.length <= n ? t : n < 2 ? '' : `…${t.slice(1 - n)}`; };
/** 1行の文。AIが { text: "…" } のような形で返しても、中の文を取り出す。 */
const lineText = (x) => (x && typeof x === 'object' ? x.text ?? x.name ?? Object.values(x).find((v) => typeof v === 'string') ?? '' : x);
const lines = (xs, n = LIMIT.lines) => (Array.isArray(xs) ? xs : []).map((x) => cut(lineText(x), LIMIT.line)).filter(Boolean).slice(0, n);
const byDate = (a, b) => String(a.at ?? '').localeCompare(String(b.at ?? ''));

// ---------- どの世界の話か ----------

/**
 * いまの冒険が、どの世界のどのシナリオか { worldId, originId, incidents, scenarioId }。
 * 卓に写した自作の世界は、idが付け替わっている（app/session/table.mjs の sharedWorldId）。originId は、付け替える前のid。
 */
export function lineOf(s) {
  const w = s.world ?? {};
  return { worldId: s.worldId ?? w.id, originId: w.originId ?? null, incidents: (w.activeIncidents ?? []).map((x) => x.id), scenarioId: s.scenarioId ?? s.scenario?.id };
}

/** その記録が、いまと同じ世界の出来事か。記録のときに起きていた異変が、いまは起きていないなら、よく似た別の世界の話になる。 */
const sameWorld = (r, line) => [line.worldId, line.originId].includes(r.worldId) && (!line.incidents || (r.incidents ?? []).every((id) => line.incidents.includes(id)));

/** 古い順に並べ、同じシナリオを2回以上遊んだ分は、いちばん新しい1回だけにする（食い違う結末が、どちらも事実になるのを防ぐ）。 */
function latest(list) {
  const last = new Map();
  for (const r of [...(list ?? [])].sort(byDate)) { last.delete(r.scenarioId ?? r.sid); last.set(r.scenarioId ?? r.sid, r); }
  return [...last.values()];
}

// ---------- 冒険の中から拾う ----------

/** そのPCが知っている記録だけにする（ほかのPCのひそかな行動と、加わる前の出来事は除く）。me は PCのid。1人用では null。since は加わったときの記録の番号。 */
export const knownTo = (log, me, since = 0) => log.filter((e, i) => (e.visibility !== 'actor' || !me || e.pid === me) && (e.i ?? i) >= since);
/** 途中から加わった・途中で別れた人が、その場にいた間の記録。 */
export const witnessed = (s, log, me) => {
  const away = [...(s.absent?.[me] ?? []), ...(s.left?.[me] !== undefined ? [[s.left[me], Infinity]] : [])];
  return knownTo(log, me, s.joined?.[me] ?? 0).filter((e, i) => !away.some(([from, to]) => (e.i ?? i) >= from && (e.i ?? i) < to));
};
/** そのPCが知っているあらすじ { summary, upTo }。途中で別れた人には、別れたときまでの分だけ。 */
export const toldTo = (s, me) => (s.left?.[me] !== undefined && s.leftWith?.[me]) || { summary: s.summary ?? '', upTo: s.summaryUpTo ?? 0 };
/** そのPCが一行にいた区間（ログの番号）の列。 */
const staysOf = (s, id) => {
  const out = [];
  let from = s.joined?.[id] ?? 0;
  for (const [left, back] of s.absent?.[id] ?? []) { out.push([from, left]); from = back; }
  return [...out, [from, s.left?.[id] ?? Infinity]];
};
/** 一緒に冒険した仲間のid。いた区間が重ならない人（別れたあとで加わった人、加わる前に別れていた人）には会っていないので、数えない。 */
export const matesOf = (s, me) => {
  const mine = staysOf(s, me);
  return (s.members ?? []).filter((id) => id !== me && staysOf(s, id).some(([a, b]) => mine.some(([c, d]) => Math.max(a, c) < Math.min(b, d))));
};

/** 通った場所の名前を、順に。続けて同じ場所にいた分は1つにまとめる。 */
export function routeOf(s, log, late = false) {
  const name = (id) => s.scenario.locations.find((l) => l.id === id)?.name;
  const out = [];
  for (const id of [late ? null : s.scenario.start.locationId, ...log.flatMap((e) => [...(e.via ?? []), e.location]), s.location]) {
    const n = id && name(id);
    if (n && out.at(-1) !== n) out.push(n);
  }
  return out.length > LIMIT.route ? [out[0], '…', ...out.slice(-LIMIT.route + 2)] : out;
}

const LAST = 90;
/** 1つの段落を文に分ける。台詞（「」の中）の句点では切らない。 */
export function sentences(text) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of text) {
    if (/[。！？!?]/.test(c) && !cur && out.length) { out[out.length - 1] += c; continue; } // 「！？」と続く分
    cur += c;
    if (/[「『（(]/.test(c)) depth += 1;
    else if (/[」』）)]/.test(c)) depth = Math.max(0, depth - 1);
    else if (!depth && /[。！？!?]/.test(c)) { out.push(cur); cur = ''; }
  }
  return cur.trim() ? [...out, cur] : out;
}

/** 文の終わりのほうを、文の切れ目で n 字まで。 */
function lastPart(text, n) {
  const out = [];
  for (const x of String(text ?? '').split(/\n+/).flatMap(sentences).map((y) => y.trim()).filter(Boolean).reverse()) { if (out.join('').length + x.length > n && out.length) break; out.unshift(x); }
  return out.join('').slice(0, n);
}

/** 最後の描写の、終わりの1文。冒険の一覧で、どこまで進んだかを思い出すのに使う。ひそかな行動の分は、卓の札に出さないので数えない。 */
export function lastLine(log) {
  const e = log.findLast((x) => x.narration?.trim() && x.visibility !== 'actor' && x.type !== 'recap');
  if (!e) return '';
  const all = e.narration.trim().split(/\n+/).flatMap(sentences).map((x) => x.trim()).filter(Boolean);
  const last = all.at(-1) ?? '';
  const line = last.length < 14 ? `${all.at(-2) ?? ''}${last}` : last; // 「静かだ。」だけでは思い出せないので、前の文も付ける
  return line.length > LAST ? `${line.slice(0, LAST - 1)}…` : line;
}

/**
 * 文に出てきそうな、その人の呼び方（「グレタ婆さん（薬師）」なら「グレタ婆さん」「グレタ」、「荷役機ヨイチ」なら「ヨイチ」、「石塚のおばちゃん」なら「石塚」も）。
 * sure は、その人の名前だと言い切れるものだけ（「拓真のおばあちゃん」の「拓真」は、別の人の名前なので外す）。名前がもう知られているかを見るときに使う。
 */
/**
 * 続けて書いた日本の姓名の、姓と名（「番場初音」なら「番場」と「初音」、「戸部すみ」なら「戸部」と「すみ」）。姓は2字と見る。
 * 「村長代理」「鍛冶見習い」のような役の名や、「清之介」のような名だけのもの、「石塚のおばちゃん」は分けない。
 */
const fullName = (full) => {
  const [, family, given] = /^([一-龠々]{2})([一-龠々]{1,3}|[ぁ-ん]{2,4}|[ァ-ヴー]{2,})$/.exec(full) ?? [];
  return family && !/^(のお.*|[介助郎衛丸蔵造吉平太子美江代奈男雄夫彦])$/.test(given) && !/(長|員|師|官|兵|屋|番|守|主|役|係|頭|頭領|代理|見習い?|老人|商人|職人|夫人|婦人|騎士|戦士|剣士|武士|者)$/.test(given) ? [family, given] : [];
};
export function callings(name, sure = false) {
  const full = name.replace(/[（(].*$/, '').trim();
  const bare = full.replace(/(さん|様|殿|ちゃん|くん|君|婆さん|爺さん|婆|爺|老人|先生|隊長|村長|親方|船長|神父|司祭|神官|巡査|博士|夫人|姫)$/, '');
  const core = /[^ァ-ヴー・\s]([ァ-ヴー]{2,})$/.exec(bare) ?? (sure ? null : /^(.{2,})のお?(?:ば|じ).?(?:さん|ちゃん)$/.exec(full));
  const left = /(の|[一-龠]い?[いなたる])$/.test(bare) ? null : bare; // 「隣村の司祭」の「隣村の」、「若い神父」の「若い」は、名前ではない
  return [...new Set([full, left, core?.[1], ...full.split(/[・\s]/), ...fullName(bare)])].filter((x) => x?.length > 1);
}

/**
 * 画面で使う、その人の呼び名。名前がまだ物語に出ていない人は、名乗る前の呼び方（シナリオの stranger。「剣を背負った若い男」など）で呼ぶ。
 * log はその人が読める記録。stranger が書かれていない人は、はじめから名前で呼ぶ。
 */
export const nameNow = (def, log, me = null) => (!def?.stranger || nameKnown(def, log, me) ? def?.name ?? '' : def.stranger);
const nameKnown = (def, log, me) => { const text = knownTo(log, me).map((e) => [e.action, e.resultText, e.narration].filter(Boolean).join(' ')).join('\n'); const shared = [fullName(def.name)[0], def.name.includes('・') ? def.name.split('・').at(-1) : null]; return callings(def.name, true).some((x) => heard(text, x, shared.includes(x))); };
/**
 * その名前が、人の名前として文に出ているか（「カツラ・ミオギ」の「カツラ」が、「カツラ家」としか出ていないときは数えない）。
 * family は、家族や会社と同じかもしれない姓。前かあとに別の名や役が付くもの（「戸部すみ」に対する「戸部航」「戸部建設」、「イルゼ・トーレンス」に対する「リオ・トーレンス」）は数えない。
 */
function heard(text, x, family = false) {
  if (family) return new RegExp(`(^|[^・一-龠々])${x}(?:(?![一-龠々ァ-ヴ家])|様|殿|氏|君)`).test(text);
  for (let i = text.indexOf(x); i >= 0; i = text.indexOf(x, i + 1)) if (!/^(家(?![老令臣])|領(?!主)|村(?!長)|町(?!長)|国(?!王)|一族|商会|屋敷)/.test(text.slice(i + x.length, i + x.length + 2))) return true; // 「グレタ村長代理」は、人の名前
  return false;
}

/** 冒険で会った人・魔物と、初めと終わりの関係。同じ場所に居合わせて、記録にも名前が出てきた者だけを数える。me が途中で別れた人なら、別れたときの様子で書く。 */
export function metPeople(s, log, me = null) {
  const then = (me && s.left?.[me] !== undefined && s.leftWith?.[me]) || {};
  const npcs = then.npcs ?? s.npcs;
  const seen = then.met ?? s.met;
  const text = log.map((e) => [e.action, e.resultText, e.narration].filter(Boolean).join(' ')).join('\n');
  return s.scenario.npcs.filter((n) => npcs[n.id] && (!seen || seen.includes(n.id)) && callings(n.name).some((x) => text.includes(x))).map((def) => {
    const rt = npcs[def.id];
    const tamer = rt.tamed ? (s.members ? s.pcs[rt.tamer]?.name : s.pc?.name) || '仲間' : null;
    return {
      name: def.name, kind: def.kind, voice: cut(voiceText(def, true), LIMIT.voice), from: def.attitude ?? 'neutral', to: rt.attitude, tamed: !!tamer,
      relation: tamer ? `${tamer}の配下` : rt.status === 'defeated' && rt.attitude === 'hostile' ? '敵だった' : RELATION[rt.attitude] ?? rt.attitude,
      state: rt.dead ? '死んだ' : rt.unseen ? '' : { defeated: '倒れた', gone: '去っていった' }[rt.status] ?? '', // unseen は、PCの見ていない所で動いた印
    };
  });
}

/**
 * 文の中の「PC」「あなた」を、名前に置き換える（ほかのキャラクターの冒険で読まれても、誰のことか分かるように）。
 * 台詞（「」の中）と、NPC・PC室のような言葉は、そのまま残す。
 */
const named = (text, name) => (name ? String(text ?? '').replace(/「[^」]*」|[A-Za-z]PC|PC(?=[はがをにのもとへだで、。]|$)|あなた/g, (m) => (['PC', 'あなた'].includes(m) ? name : m)) : String(text ?? ''));

/** あらすじにまだ入っていない行動を、短い文にする。 */
function lateActs(s, log, mine, name, upTo) {
  return log.filter((e) => ['action', 'clash'].includes(e.type)).slice(upTo).filter((e) => mine.includes(e) && e.visibility !== 'actor').slice(-12) // ひそかな行動は secrets にだけ書く
    .map((e) => (e.type === 'clash' ? '一行のあいだで争いになった。' : `${e.who ?? name ?? ''}「${cut(e.action, 40)}」${/結果: (失敗|外れ|大失敗|防がれた|抵抗された|衝動に負けた)/.test(e.resultText ?? '') ? '（うまくいかなかった）' : ''}。`)).join('');
}

/**
 * AIに頼らずに書ける分の記録。冒険が終わった時点で必ず残し、AIがまとめた記録ができたら置き換える。
 * ch は登録票のキャラクター（前からの人間関係を引き継ぐため）。
 */
export function draftRecord(s, log, { sid, me = null, at, ch = null }) {
  const pc = me ? s.pcs[me] : s.pc;
  const name = pc?.name || '';
  const mine = witnessed(s, log, me);
  const line = lineOf(s);
  const before = new Map((ch ? pastOf(ch, line).people : []).map((p) => [p.name, p]));
  const people = metPeople(s, mine, me).filter((p) => p.kind === 'npc' || p.tamed || (p.from !== p.to && !p.state && ['favorable', 'friendly'].includes(p.to))).map((p) => {
    const old = before.get(p.name);
    // 態度が変わっていなければ、前からの関係（命の恩人など）のほうが確かなので、そのまま引き継ぐ
    const relation = old?.relation && p.from === p.to && !p.tamed ? old.relation : p.relation;
    return { name: p.name, relation, change: p.state, ...(p.voice || old?.voice ? { voice: p.voice || old.voice } : {}), ...(p.state || p.tamed ? { fixed: true } : {}) };
  });
  const mates = s.members ? matesOf(s, me).map((id) => ({ name: s.pcs[id].name || '名前なし', relation: before.get(s.pcs[id].name)?.relation || '一緒に冒険した仲間', change: '', fixed: true })) : [];
  const parted = !!me && s.left?.[me] !== undefined;
  const end = parted ? `${name || '主人公'}は、途中で一行と別れた。` : s.ending?.told ? lastPart(named(s.ending.text, name), 300) : cut(named(s.ending?.text, name), 300);
  const told = toldTo(s, me);
  const secrets = me ? lines((s.secretNotes ?? []).filter((n) => n.pid === me).map((n) => n.text)) : [];
  return {
    sid, at, auto: true,
    title: s.scenario.title, scenarioId: line.scenarioId, worldId: line.originId && ch?.worldId === line.originId ? line.originId : line.worldId, world: s.world?.title ?? '', ...(line.incidents.length ? { incidents: line.incidents } : {}),
    ending: parted ? '途中で別れた' : s.ending?.title ?? '',
    summary: [tail(named(`${told.summary} ${lateActs(s, log, mine, name, told.upTo)}`, name), LIMIT.summary - end.length - 1), end].filter(Boolean).join(' '),
    place: s.scenario.locations.find((l) => l.id === (parted ? mine.findLast((e) => e.location)?.location : s.location))?.name ?? '',
    route: routeOf(parted ? { ...s, location: null } : s, mine, !!s.joined?.[me]),
    people: [...mates, ...people].slice(0, LIMIT.people),
    threads: [], facts: [], ...(secrets.length ? { secrets } : {}),
    ...(s.ending?.told && !parted ? { scene: true } : {}), // 起きたことから書いた最後の場面が、入っている
  };
}

/** AIの返答や手直しした内容を、記録の形に整える。書かれていない欄は base のまま。strict なら、書かれていない人は本当に消す（手直しのとき）。 */
export function cleanRecord(raw, base, strict = false) {
  const read = (p) => (typeof p === 'string' ? readPeople(p)[0] : p);
  const people = Array.isArray(raw?.people) ? raw.people.map(read).map((p) => ({ name: cut(p?.name, 40), relation: cut(p?.relation, LIMIT.relation), change: cut(p?.change, LIMIT.change) })).filter((p) => p.name) : null;
  const seen = new Set();
  const voices = new Map((base.people ?? []).filter((p) => p.voice).map((p) => [p.name, p.voice])); // 話し方は、AIにも手直しの欄にも書かせず、冒険のときのものを持ち越す
  const own = people?.filter((p) => !seen.has(p.name) && seen.add(p.name)).map((p) => (voices.has(p.name) ? { ...p, voice: voices.get(p.name) } : p));
  // 倒れた人・仲間・配下は、AIが書き忘れても残す
  const kept = strict ? [] : (base.people ?? []).filter((p) => p.fixed && !seen.has(p.name));
  const secrets = Array.isArray(raw?.secrets) ? lines(raw.secrets) : base.secrets;
  const { auto: _auto, secrets: _secrets, ...rest } = base;
  return {
    ...rest,
    summary: cut(raw?.summary, LIMIT.summary) || base.summary,
    place: cut(raw?.place, LIMIT.place) || base.place,
    people: own && (own.length || strict) ? [...own.slice(0, LIMIT.people - kept.length), ...kept] : base.people,
    threads: Array.isArray(raw?.threads) ? lines(raw.threads) : base.threads,
    facts: Array.isArray(raw?.facts) ? lines(raw.facts) : base.facts,
    ...(secrets?.length ? { secrets } : {}),
  };
}

/** 記録をキャラクターに残す。古い順に並べ、同じ冒険の記録は1つだけ。まとめ直した記録を機械が書いた分で上書きせず、消した記録は作り直さない。 */
export function keepRecord(ch, record) {
  const list = ch.chronicle ?? [];
  const i = list.findIndex((r) => r.sid === record.sid);
  if (record.auto && ((i >= 0 && !list[i].auto) || ch.forgotten?.includes(record.sid))) return ch;
  const next = i < 0 ? [...list, record] : list.map((r, k) => (k === i ? record : r));
  return { ...ch, chronicle: fold(next.sort(byDate), ROOM.sheet) };
}

/** 記録を消す。あとでその冒険を開き直しても、作り直さない。 */
export const dropRecord = (ch, sid) => Object.assign(ch, { chronicle: (ch.chronicle ?? []).filter((r) => r.sid !== sid), forgotten: [...new Set([...(ch.forgotten ?? []), sid])] });

/** 片づいた約束や謎を、それが書いてあった記録から外す（読み返せるように、記録の「片づいた約束や謎」へ移す）。texts は約束の文の列。 */
export function closeThreads(ch, texts) {
  return texts?.length ? { ...ch, chronicle: (ch.chronicle ?? []).map((r) => settled(r, texts)) } : ch;
}
/** 片づいたことにした約束や謎を、残っているものへ戻す（まとめ直すときに、はじめから数え直すため）。 */
export function reopenThreads(ch, texts) {
  return texts?.length ? { ...ch, chronicle: (ch.chronicle ?? []).map((r) => {
    const back = (r.closed ?? []).filter((t) => texts.includes(t));
    if (!back.length) return r;
    const { closed, ...rest } = r;
    const left = closed.filter((t) => !back.includes(t));
    return { ...rest, threads: [...(r.threads ?? []), ...back], ...(left.length ? { closed: left } : {}) };
  }) } : ch;
}
function settled(r, texts) {
  const done = (r.threads ?? []).filter((t) => texts?.includes(t));
  return done.length ? { ...r, threads: r.threads.filter((t) => !done.includes(t)), closed: [...(r.closed ?? []), ...done] } : r;
}

// ---------- 大きさ ----------

/** 古い記録を短くする段階。後ろの段階ほど短い。 */
const FOLDS = [
  (r) => ({ ...r, summary: tail(r.summary, 220), route: undefined, gains: undefined, closed: undefined, people: r.people?.map(({ name, relation, change, voice }) => ({ name, relation, ...(change ? { change: cut(change, 50) } : {}), ...(voice ? { voice } : {}) })) }),
  (r) => ({ ...r, summary: tail(r.summary, 90), route: undefined, gains: undefined, closed: undefined, people: r.people?.slice(0, 6).map(({ name, relation }) => ({ name, relation })), threads: r.threads?.slice(0, 3), facts: r.facts?.slice(0, 3) }),
];
/** 全体が room 文字に収まるまで、古いものから短くする。それでも収まらなければ、古いものから落とす。
 * 新しい順に2件は、残りが FEW 件まで減っても収まらないときだけ短くする（人数の多い卓で、前の冒険のことがほとんど渡らなくなるのを防ぐ）。 */
const FEW = 8;
function fold(list, room) {
  const size = (x) => JSON.stringify(x).length;
  let out = [...list];
  for (const f of FOLDS) for (let i = 0; i < out.length - 2 && size(out) > room; i += 1) out[i] = JSON.parse(JSON.stringify(f(out[i])));
  while (out.length > FEW && size(out) > room) out = out.slice(1);
  for (let i = Math.max(0, out.length - 2); i < out.length; i += 1) for (const f of FOLDS) if (size(out) > room) out[i] = JSON.parse(JSON.stringify(f(out[i])));
  while (out.length > 1 && size(out) > room) out = out.slice(1);
  return out;
}

/** 冒険に持っていく記録。いまのシナリオを前に遊んだ分は持っていかない。people は卓の人数（多いほど、1人あたりを短くする）。 */
export const packPast = (ch, line = {}, people = 1) => fold(latest(ch.chronicle).filter((r) => !line.scenarioId || r.scenarioId !== line.scenarioId), Math.floor(ROOM.carry / Math.max(1, people)));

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
 * 次の冒険のGMに渡す過去。同じ世界の記録は新しい順に詳しく、ほかの世界は一言だけ。line は lineOf の形（登録票では { worldId } だけでよい）。
 * いまのシナリオを前にも遊んでいたら、その回の記録は渡さない（同じ出来事がもう一度起きて、話が食い違うため）。
 */
export function pastOf(ch, line) {
  const all = latest(ch.chronicle).filter((r) => !line.scenarioId || r.scenarioId !== line.scenarioId);
  const here = all.filter((r) => sameWorld(r, line));
  const people = new Map();
  for (const r of here) for (const p of r.people ?? []) {
    const old = people.get(p.name);
    people.delete(p.name); // 新しい関係で置き直し、最近会った人を後ろにする
    people.set(p.name, { ...p, title: r.title, ...(old?.change && old.change !== p.change ? { was: old.change } : {}) });
  }
  const flat = (key) => here.flatMap((r) => (r[key] ?? []).map((text) => ({ text, title: r.title, sid: r.sid }))).reverse();
  return {
    recent: here.slice(-3).reverse(),
    older: here.slice(0, -3).slice(-8).reverse(),
    elsewhere: all.filter((r) => !here.includes(r)).slice(-3).reverse(),
    people: [...people.values()].reverse().slice(0, 24),
    threads: flat('threads').slice(0, 15),
    facts: flat('facts').slice(0, 15),
    secrets: flat('secrets').slice(0, 8),
  };
}

/** 同じ世界で、ほかのキャラクターの冒険が残した変化。いまのシナリオの分と、本人たち（exceptIds）が自分で遊んだシナリオの分は除く。 */
export function worldNews(characters, line, exceptIds = []) {
  const own = new Set((characters ?? []).filter((c) => exceptIds.includes(c.id)).flatMap((c) => (c.chronicle ?? []).map((r) => r.scenarioId)));
  const all = (characters ?? []).filter((c) => c.id && !exceptIds.includes(c.id))
    .flatMap((c) => (c.chronicle ?? []).filter((r) => sameWorld(r, line) && r.scenarioId !== line.scenarioId && !own.has(r.scenarioId))
      .map((r) => ({ who: c.name || '名前なし', sid: r.sid, title: r.title, at: r.at, scenarioId: r.scenarioId, facts: (r.facts ?? []).map((x) => named(x, c.name)) })));
  return latest(all).filter((r) => r.facts.length).slice(-6);
}

// ---------- 登録票への取り込み ----------

const FROM_PLAY = ['equipment', 'money', 'purse', 'carried', 'returned', 'keepsakes', 'pointsDebt', 'pointsTotal', 'history', 'before', 'freed'];
const newer = (a, b) => String(a.edited ?? a.at ?? '') > String(b.edited ?? b.at ?? '') || (!a.auto && b.auto) || (!!a.scene && !b.scene); // scene は、最後の場面があとから書かれた印
const hasSid = (list, sid) => !!list?.some((x) => x.sid === sid);
/** 手元で消した記録か。消したあとで、まとめ直して登録票に残したもの（そのとき成長ポイントも入る）は、消した扱いにしない。 */
const dropped = (ch, saved, sid) => !!ch.forgotten?.includes(sid) && !(hasSid(saved.history, sid) && !hasSid(ch.history, sid));
/** 保存先にあって、手元にない・手元より新しい記録。手元で消した記録は数えない。 */
const freshRecords = (ch, saved) => (saved.chronicle ?? []).filter((r) => { const mine = (ch.chronicle ?? []).find((x) => x.sid === r.sid); return !dropped(ch, saved, r.sid) && (!mine || newer(r, mine)); });

/** 登録票で開いているあいだに、冒険の結果が保存先へ入ったか。 */
export function hasNews(ch, saved) {
  return (saved.returned?.length ?? 0) > (ch.returned?.length ?? 0) || (saved.history?.length ?? 0) > (ch.history?.length ?? 0) || freshRecords(ch, saved).length > 0;
}

/** 開いている登録票に、保存先に入った冒険の結果を写す。名前や技能など、冒険が触らない欄の書きかけは残す。 */
export function takeNews(ch, saved) {
  const out = { ...ch };
  if ((saved.returned?.length ?? 0) > (ch.returned?.length ?? 0) || (saved.history?.length ?? 0) > (ch.history?.length ?? 0)) {
    for (const k of FROM_PLAY) if (saved[k] === undefined) delete out[k]; else out[k] = structuredClone(saved[k]);
    out.traits = (ch.traits ?? []).filter((t) => !saved.freed?.includes(t.id)).map((t) => {
      const s = saved.traits?.find((x) => x.id === t.id);
      if (!s || !!s.lost === !!t.lost) return t;
      const { lost: _l, ...rest } = t;
      return s.lost ? { ...rest, lost: true } : rest;
    });
  }
  // 記録は保存先のものを土台にし（古い記録は短くしてあり、片づいた約束も外してある）、手元で手直しした分だけを重ねる
  const list = (saved.chronicle ?? []).filter((r) => !dropped(ch, saved, r.sid)).map((r) => structuredClone(r));
  for (const mine of ch.chronicle ?? []) {
    const i = list.findIndex((x) => x.sid === mine.sid);
    if (i < 0) { if (!saved.forgotten?.includes(mine.sid)) list.push(mine); } else if (newer(mine, list[i])) list[i] = settled(rebase(mine, list[i]), list[i].closed);
  }
  if (list.length) out.chronicle = fold(list.sort(byDate), ROOM.sheet); else delete out.chronicle;
  if (ch.forgotten) out.forgotten = ch.forgotten.filter((sid) => dropped(ch, saved, sid));
  return out;
}
/** 手元で手直しした記録に、そのあと冒険から戻って変わった分（結末・足どり・持ち物の変化）を合わせる。文は手直しのほうを残す。 */
function rebase(mine, saved) {
  const { ending, route, gains, more, place, scene } = saved;
  return { ...mine, ending, route, ...(scene ? { scene } : {}), ...(gains ? { gains } : {}), ...(more ? { more, ...(mine.more ? {} : { place }) } : {}) }; // 戻ってからの続きを知らない記録だけ、いた場所を新しくする
}
