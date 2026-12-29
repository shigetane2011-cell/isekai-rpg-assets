// 冒険の画面の横の欄：自分の値と持ち物、いまの場面、この世界のこと。狭い画面では、行動の欄のHPを押すと下から出てくる。
// 出すのは、PCが知り得ることだけ（フラグ・まだ見つけていない道・行ったことのない場所の様子・相手の正確なHPは出さない）。
import { h } from '../dom.mjs';
import { faceMark } from '../art.mjs';
import { derivedValues, skillDef, detailText } from '../../engine/points.mjs';
import { presentNpcs, exitsOf, follows, playValue } from '../../engine/resolve.mjs';
import { gearFacts, lostRelics, coins } from '../../engine/gear.mjs';
import { conditionName } from './prompts.mjs';
import { powerRows, bar } from './view.mjs';
import { ATTITUDE, attitudeName, hurt, markText, markTone } from './outcome.mjs';

const ATTRS = [['st', '筋力'], ['dx', '敏捷'], ['iq', '知力'], ['ht', '体力']];

/** 習った技能と、いまの値（特徴と持ち物の分も込み）を、高い順に。 */
const skillsOf = (rules, pc) => Object.keys(pc.skills ?? {}).filter((id) => pc.skills[id] > 0)
  .map((id) => ({ id, def: skillDef(rules, pc, id), v: playValue(rules, pc, id) })).filter((x) => x.def && x.v !== null).sort((a, b) => b.v - a.v);
const skillList = (skills, cls = '') => h('ul', { class: `top-skills${cls}` }, skills.map((x) => h('li', {}, h('span', {}, x.def.name), h('span', { class: 'num' }, x.v))));

/** 痛みや状態が、いま何にどう効いているか。 */
function conditionRows(pc) {
  const { conditions = [], marks = [], borrowed } = pc.state;
  const rows = [
    ...conditions.map((c) => h('li', { class: 'bad' }, conditionName(c))),
    pc.state.hp <= 0 && !conditions.some((c) => ['dead', 'unconscious'].includes(c)) ? h('li', { class: 'bad' }, '気力で立っている：次に傷を受けると、気を失うかもしれない') : null,
    ...marks.map((m) => h('li', { class: markTone(m) }, markText(m))),
    borrowed ? h('li', { class: 'good' }, `${borrowed.from}から得た「${borrowed.name}」：値は${borrowed.value}`) : null,
  ].filter(Boolean);
  return rows.length ? h('ul', { class: 'plain states', 'aria-label': 'いまの状態' }, rows) : null;
}

/** 技能・特徴・魔法・前世の専門をすべて。 */
function everything(rules, pc) {
  const skills = skillsOf(rules, pc);
  const magic = skills.filter((x) => x.def.tags?.includes('magic'));
  const past = skills.filter((x) => x.def.source === 'past_knowledge');
  const rest = skills.filter((x) => !magic.includes(x) && !past.includes(x));
  const note = (def, e) => [e.level && def.costPerLevel ? `Lv${e.level}` : null, def.options?.find((o) => o.id === e.option)?.label, e.detail ? detailText(rules, def, e) : null].filter(Boolean).join('・');
  const own = (list, defs) => (list ?? []).map((e) => [e, defs.get(e.id)]).filter(([, def]) => def).map(([e, def]) => h('li', {}, h('details', { 'data-key': `own-${e.id}` },
    h('summary', {}, def.name, note(def, e) ? h('span', { class: 'meta' }, ` ${note(def, e)}`) : null), h('p', {}, def.description))));
  const traits = own(pc.traits, rules.traits);
  const powers = own((pc.reincarnation ?? []).filter((e) => e.detail), rules.reincarnation); // 自分で中身を決めたもの（前世の知識など）
  const job = pc.origin?.past?.occupation;
  const d = derivedValues(rules, pc);
  return h('details', { class: 'all-self', 'data-key': 'all-self' }, h('summary', {}, 'すべて見る'),
    h('h4', {}, '技能'), rest.length ? skillList(rest) : h('p', { class: 'hint' }, 'まだ習っていない'),
    magic.length ? [h('h4', {}, '魔法'), skillList(magic)] : null,
    job || past.length || powers.length ? [h('h4', {}, '前世の専門'), job ? h('p', {}, job) : null, past.length ? skillList(past) : null, powers.length ? h('ul', { class: 'plain own' }, powers) : null] : null,
    traits.length ? [h('h4', {}, '特徴'), h('ul', { class: 'plain own' }, traits)] : null,
    h('p', { class: 'hint' }, `意志 ${d.will}・知覚 ${d.per}・回避 ${d.dodge}`));
}

/** 持ち物の一覧。押すと効き目が読める。身に着けている物を先に出す。 */
function bagRows(rules, pc) {
  const item = (e) => {
    const def = rules.equipment.get(e.id);
    const left = def?.uses ? def.uses - (pc.state.used?.[`gear:${e.id}`] ?? 0) : null;
    const tags = [e.equipped ? (def?.kind === 'weapon' && !def.worn ? '手に持っている' : '身に着けている') : null, e.away ? '投げて手元にない' : null, e.temp ? '一晩で消える' : null, left !== null ? `残り${left}回` : null, def?.cursed ? '呪われている' : null].filter(Boolean);
    const facts = def ? gearFacts(rules, { ...def, notes: null }) : [];
    return h('li', {}, h('details', { 'data-key': `bag-${e.id}` },
      h('summary', {}, `${def?.name ?? e.id}${(e.qty ?? 1) > 1 ? ` ×${e.qty}` : ''}`, tags.length ? h('span', { class: 'meta' }, ` ${tags.join('・')}`) : null),
      h('p', {}, [facts.join('、') || '数値の効き目はない', def?.notes].filter(Boolean).join('。'))));
  };
  const lost = lostRelics(rules, pc);
  const spare = (pc.equipment ?? []).find((e) => !e.equipped && !e.away && rules.equipment.get(e.id)?.kind === 'weapon');
  return [
    ...[...(pc.equipment ?? [])].sort((a, b) => !!b.equipped - !!a.equipped).map(item),
    spare ? h('li', { class: 'hint' }, `持ち替えるときは、行動に書いてください（例：${rules.equipment.get(spare.id).name}に持ち替える）`) : null,
    lost.length ? h('li', { class: 'hint' }, `失くしている：${lost.map((x) => x.item.name).join('、')}`) : null,
    pc.keepsakes?.length ? h('li', { class: 'hint' }, `思い出の品：${pc.keepsakes.map((k) => k.name).join('、')}`) : null,
  ];
}

/** 自分の値と持ち物。 */
export function selfPane(rules, s) {
  const { pc } = s;
  const d = derivedValues(rules, pc);
  const powers = powerRows();
  const special = rules.origins.get(pc.origin?.type)?.reincarnated === false ? '覚醒スキル' : '転生技能';
  const best = skillsOf(rules, pc).slice(0, 5);
  return h('div', { class: 'sec self' },
    h('h2', {}, pc.name || '名前なし'),
    bar('HP', pc.state.hp, d.hp, pc.state.hp <= d.hp / 3 ? 'over' : ''),
    bar('MP', pc.state.mp, d.mp, 'mp'),
    conditionRows(pc),
    h('h3', {}, '得意なこと'),
    best.length ? skillList(best) : h('p', { class: 'hint' }, 'まだ習った技能がない'),
    h('dl', { class: 'stats' }, ATTRS.map(([id, name]) => h('div', {}, h('dt', {}, name), h('dd', { class: 'num' }, d[id])))),
    everything(rules, pc),
    powers.length ? [h('h3', {}, special), h('ul', { class: 'plain powers' }, powers)] : null,
    h('h3', {}, '持ち物'),
    h('ul', { class: 'plain powers bag' }, bagRows(rules, pc), h('li', { class: 'hint' }, `所持金 ${coins(s.world, pc.money ?? 0)}`)));
}

/** 自分が見つけた手がかりの文。ひそかに見つけたものは、見つけた本人にだけ見せる。 */
export function cluesOf(s, me) {
  const all = s.scenario.locations.flatMap((l) => l.clues ?? []);
  return s.revealedClues.filter((id) => !s.clueOwner?.[id] || s.clueOwner[id] === me).map((id) => all.find((c) => c.id === id)?.text).filter(Boolean);
}

/** いまの場面：居合わせた者とその様子、行ける場所、見つけた手がかり。 */
export function scenePane(s, me) {
  const npcs = presentNpcs(s);
  const clues = cluesOf(s, me);
  return h('div', { class: 'sec' },
    h('h3', {}, 'この場にいる者'),
    npcs.length ? h('ul', { class: 'plain folk' }, npcs.map(({ def, rt }) => h('li', {}, faceMark(def, npcs.map((n) => n.def)), h('span', {}, def.name, ' ',
      rt.tamed ? h('span', { class: 'pill good' }, '配下') : h('span', { class: `pill ${ATTITUDE[rt.attitude]?.[1] ?? ''}` }, attitudeName(def, rt.attitude)),
      follows(s, def) ? [' ', h('span', { class: 'pill good' }, '同行中')] : null,
      rt.attitude === 'hostile' || rt.hp < (def.statblock?.hp ?? 10) ? h('span', { class: 'meta' }, ` ${hurt(rt, def)}${rt.stunned > 0 ? '・動けない' : rt.crippled ? '・動きが鈍い' : ''}`) : null))))
      : h('p', { class: 'hint' }, '誰もいない'),
    h('h3', {}, '行ける場所'),
    exitsOf(s).some((x) => x.open || x.hidden === false)
      ? h('ul', { class: 'plain' }, exitsOf(s).filter((x) => x.open || x.hidden === false).map((x) => h('li', { class: x.open ? '' : 'closed' }, x.label, x.open ? '' : '（まだ通れない）')))
      : h('p', { class: 'hint' }, 'まだ見つかっていない'),
    clues.length ? [h('h3', {}, '見つけた手がかり'), h('ul', { class: 'plain clues' }, clues.map((t) => h('li', {}, t)))] : null);
}

/** この世界のこと：誰でも知っていること、言葉の意味、場所。場所の様子は、行ったことのある所だけ。 */
export function worldPane(s, log) {
  const w = s.world;
  if (!w) return null;
  const been = new Set([s.scenario.start?.locationId, s.location, ...log.map((e) => e.location)]);
  const known = s.scenario.locations.filter((l) => been.has(l.id));
  const common = [w.summary, w.reincarnation?.commonKnowledge].filter(Boolean);
  return h('div', { class: 'sec' }, h('details', { class: 'world-notes', 'data-key': 'world' }, h('summary', {}, 'この世界のこと'),
    common.length ? [h('h4', {}, '誰でも知っていること'), common.map((t) => h('p', {}, t))] : null,
    w.glossary?.length ? [h('h4', {}, '言葉'), h('dl', { class: 'words' }, w.glossary.map((g) => [h('dt', {}, g.term), h('dd', {}, g.meaning)]))] : null,
    h('h4', {}, '場所'), h('dl', { class: 'words' }, known.map((l) => [h('dt', {}, l.name, l.id === s.location ? h('span', { class: 'meta' }, ' いまいる所') : null), h('dd', {}, l.public)]))));
}
