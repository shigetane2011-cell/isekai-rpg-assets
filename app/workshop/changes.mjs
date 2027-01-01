// AIに手直ししてもらった前後の違い。何がどう変わったかを、画面の欄ごとに並べる。
//   1件: { at, label, kind: 'add' | 'edit' | 'cut', before, after, hidden }   at は変わった場所（点検と同じ書き方）、hidden は参加者の見え方では伏せるもの
import { incidentsOf } from '../../engine/incident.mjs';
import { creedText, voiceText } from '../../engine/cast.mjs';
import { coins } from '../../engine/gear.mjs';

const listOf = (v) => (Array.isArray(v) ? v : []);
const line = (...xs) => xs.map((x) => String(x ?? '').trim()).filter(Boolean).join('\n');
const kindOf = (a, b) => (!a ? 'add' : !b ? 'cut' : 'edit');

function texts(out, block, pairs, before, after, hidden = false) {
  for (const [key, label] of pairs) {
    const [a, b] = [line(before?.[key]), line(after?.[key])];
    if (a !== b) out.push({ at: `${block}/${key}`, label, kind: kindOf(a, b), before: a, after: b, hidden });
  }
}

/** 行の列。同じidか同じ名前のものを、同じ1件とみなす。text は見せる文、name は呼び名。 */
function rows(out, block, noun, before, after, { name = (x) => x.name, text, hidden = false }) {
  const rest = [...listOf(before)];
  listOf(after).forEach((x, i) => {
    const k = rest.findIndex((y) => (x.id && y.id === x.id) || name(y) === name(x));
    const old = k < 0 ? null : rest.splice(k, 1)[0];
    const label = `${noun}「${name(x) || '名前なし'}」`;
    const at = `${block}/${i}`;
    if (!old) out.push({ at, label, kind: 'add', before: '', after: text(x), hidden });
    else if (JSON.stringify(old) !== JSON.stringify(x)) {
      const [a, b] = [line(name(old) === name(x) ? '' : name(old), text(old)), line(name(old) === name(x) ? '' : name(x), text(x))];
      out.push({ at, label, kind: 'edit', before: a, after: b, hidden });
    }
  });
  for (const x of rest) out.push({ at: block, label: `${noun}「${name(x) || '名前なし'}」`, kind: 'cut', before: text(x), after: '', hidden });
}

/** 世界の前後。names は { origin(id), item(id), art(id) }（idを呼び名にする）。 */
export function worldChanges(a, b, names) {
  const out = [];
  texts(out, 'basic', [['title', '世界の名前'], ['summary', '紹介'], ['genre', 'ジャンル'], ['currency', 'お金'], ['tone', '雰囲気と描写の方針'], ['technology', '技術の水準'], ['magic', '魔法・超常']], a, b);
  const origins = (w) => ({ from: w.reincarnation?.fromWorlds, known: w.reincarnation?.commonKnowledge, pick: listOf(w.reincarnation?.allowedOrigins).map(names.origin).join('、') });
  texts(out, 'origins', [['pick', '選べる転生のしかた'], ['from', '転生者はどこから来るか'], ['known', '転生者がどう見られているか']], origins(a), origins(b));
  const said = (x) => line(x.description, x.stance ? `転生者への態度：${x.stance}` : '');
  rows(out, 'regions', '地域', a.regions, b.regions, { text: said });
  rows(out, 'factions', '勢力', a.factions, b.factions, { text: said });
  rows(out, 'peoples', '種族・民', a.peoples, b.peoples, { text: said });
  rows(out, 'glossary', '用語', a.glossary, b.glossary, { name: (g) => g.term, text: (g) => line(g.meaning) });
  texts(out, 'lore', [['religion', '信仰'], ['history', '歴史']], a, b);
  rows(out, 'rules/skills', 'この世界だけの技能', a.ruleExtensions?.skills, b.ruleExtensions?.skills, { text: (x) => line(x.description) });
  rows(out, 'rules/equipment', 'この世界だけの品物', a.ruleExtensions?.equipment, b.ruleExtensions?.equipment, { text: (x) => line(x.notes, x.price > 0 ? `値段：${coins(b, x.price)}` : '') });
  const banned = (w) => ({ off: listOf(w.ruleRestrictions?.equipment).map(names.item).join('、') });
  texts(out, 'rules', [['off', '手に入らない品物']], banned(a), banned(b));
  const open = ({ gmGuide: _g, secrets: _s, ...x }) => x;
  rows(out, 'incidents', '異変', incidentsOf(a).map(open), incidentsOf(b).map(open), { text: (x) => line(x.summary, x.magic, x.fromWorlds, x.commonKnowledge) });
  const art = (w) => ({ art: listOf(w.backgrounds).map(names.art).join('、') });
  texts(out, 'art', [['art', '場面の絵']], art(a), art(b));
  texts(out, 'gm', [['secrets', '世界の真相'], ['gmGuide', 'GMへの指示']], a, b, true);
  for (const x of incidentsOf(b)) texts(out, 'gm', [['secrets', `異変「${x.name}」の真相`], ['gmGuide', `異変「${x.name}」のGMへの指示`]], incidentsOf(a).find((y) => y.id === x.id), x, true);
  return out;
}

/** シナリオの前後。names は { skill(id), attitude(id), face(id), fight(mode) }。参加者に見せてよいのは、題名・紹介・導入・人数・争いの決まりだけ。 */
export function scenarioChanges(a, b, names) {
  const out = [];
  const open = (s) => ({ title: s.title, summary: s.summary, introduction: s.start?.introduction, time: s.start?.time, players: s.players ? `${s.players.min}〜${s.players.max}人` : '', fight: names.fight(s.pvp?.mode) });
  texts(out, 'basic', [['title', '題名'], ['summary', '紹介'], ['introduction', '導入'], ['time', '始まりの時刻'], ['players', '遊べる人数'], ['fight', '参加者どうしの争い']], open(a), open(b));
  texts(out, 'gm', [['background', '背景で起きたこと'], ['gmGuide', '描き方の控え']], a, b, true);
  texts(out, 'theme', [['theme', 'テーマ']], a, b, true);
  for (const [k, label] of [['beats', '節目の案'], ['finales', 'ラストの案']]) rows(out, `theme/${k}`, label, a[k], b[k], { hidden: true, text: (x) => line(x.text) });
  const found = (x) => (x.discover ? `（${names.skill(x.discover.skill)}）` : '');
  rows(out, 'locations', '場所', a.locations, b.locations, { hidden: true, text: (l) => line(l.public, l.secret && `秘密：${l.secret}`, ...listOf(l.clues).map((c) => `手がかり：${c.text}${found(c)}`), ...listOf(l.hazards).map((z) => `危険：${z.text}`)) });
  rows(out, 'npcs', '人物', a.npcs, b.npcs, { hidden: true, text: (n) => line(n.stranger && `名乗る前の呼び方：${n.stranger}`, n.public, n.ties && `人との関係：${n.ties}`, n.secret && `秘密：${n.secret}`, n.motivation && `動機：${n.motivation}`, n.part && `役どころ：${n.part}`, n.past && `これまで：${n.past}`, creedText(n) && `行動原理：${creedText(n)}`, voiceText(n) && `口調：${voiceText(n)}`, n.face && `顔の絵：${names.face(n.face)}`, `はじめの態度：${names.attitude(n.attitude)}`) });
  rows(out, 'events', '仕掛け', a.events, b.events, { hidden: true, name: (e) => line(e.gmText).slice(0, 16), text: (e) => line(e.gmText) });
  rows(out, 'endings', '前の形の結末', a.endings, b.endings, { hidden: true, name: (e) => e.title, text: (e) => line(e.text) });
  // 中身を並べるほどではない分。欄のないもの（at が null）には、「その場所へ」を出さない
  const more = (at, label, get) => { if (JSON.stringify(get(a)) !== JSON.stringify(get(b))) out.push({ at, label, kind: 'edit', before: '', after: '', hidden: true }); };
  const gear = (s) => listOf(s.ruleExtensions?.equipment);
  more(gear(b).length ? 'rules' : null, 'この話だけの品物', gear);
  more(listOf(b.flags).length ? 'flags' : null, '事実の印', (s) => listOf(s.flags));
  more('basic', '始まりの場所と、参加者どうしが争える場所', (s) => [s.start?.locationId, listOf(s.pvp?.zones), !!s.pvp?.nonLethal]);
  more(null, 'そのほかの仕組み', ({ title: _t, summary: _s, start: _st, players: _p, background: _b, theme: _th, beats: _be, finales: _fi, gmGuide: _g, locations: _l, npcs: _n, events: _e, endings: _en, flags: _f, pvp: _pv, ruleExtensions: r, version: _v, authors: _a, formatVersion: _fv, rulesVersion: _rv, ...x }) => [Object.entries(x).sort(), listOf(r?.skills), listOf(r?.traits)]);
  return out;
}
