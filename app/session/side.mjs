// 冒険の画面の横の欄：名前とHP・MP（貼り付けてある）、いまの場面、持ち物と自分の値、この世界のこと。狭い画面では、行動の欄のHPを押すと下から出てくる。
// 出すのは、PCが知り得ることだけ（フラグ・まだ見つけていない道・行ったことのない場所の様子・相手の正確なHPは出さない）。
import { h } from '../dom.mjs';
import { faceMark } from '../art.mjs';
import { derivedValues, skillDef, detailText } from '../../engine/points.mjs';
import { presentNpcs, exitsOf, follows, isParty, playValue } from '../../engine/resolve.mjs';
import { aimOf, ownersOf } from '../../engine/improv.mjs';
import { gearFacts, lostRelics, coins, silverNote } from '../../engine/gear.mjs';
import { ownedEffect, usesLeft, costLine, gmUses } from '../../engine/powers.mjs';
import { nameNow } from '../../engine/chronicle.mjs';
import { conditionName } from './prompts.mjs';
import { goText, useText } from './actbox.mjs';
import { ATTITUDE, attitudeName, hurt, markText, markTone, peril, minus, veil } from './outcome.mjs';

const ATTRS = [['st', '筋力'], ['dx', '敏捷'], ['iq', '知力'], ['ht', '体力']];

/** 習った技能と、いまの値（特徴と持ち物の分も込み）を、高い順に。 */
const skillsOf = (rules, pc) => Object.keys(pc.skills ?? {}).filter((id) => pc.skills[id] > 0)
  .map((id) => ({ id, def: skillDef(rules, pc, id), v: playValue(rules, pc, id) })).filter((x) => x.def && x.v !== null).sort((a, b) => b.v - a.v);
const skillList = (skills, cls = '') => h('ul', { class: `top-skills${cls}` }, skills.map((x) => h('li', {}, h('span', {}, x.def.name), h('span', { class: 'num' }, x.v))));

const isPast = (x) => x.def.source === 'past_knowledge'; // 前世の知識で持ち込んだ技能
const isMagic = (x) => x.def.tags?.includes('magic');

/** 得意なこと。値の高い順に5つ。前世から持ち込んだ技能は、値が低くても1つは入れる。 */
function bestOf(skills) {
  const top = skills.slice(0, 5);
  const past = skills.find(isPast);
  return !past || top.includes(past) ? top : [...top.slice(0, 4), past];
}

/** 痛みや状態が、いま何にどう効いているか。 */
function conditionRows(rules, s) {
  const { conditions = [], marks = [], borrowed } = s.pc.state;
  const danger = peril(rules, s);
  const rows = [
    ...conditions.map((c) => h('li', { class: 'bad' }, conditionName(c))),
    s.pc.state.held ? h('li', { class: 'bad' }, s.pc.state.held) : null,
    danger ? h('li', { class: 'bad' }, danger) : null,
    ...marks.map((m) => h('li', { class: markTone(m) }, markText(m))),
    borrowed ? h('li', { class: 'good' }, `${borrowed.from}から得た「${borrowed.name}」：値は${borrowed.value}`) : null,
  ].filter(Boolean);
  return rows.length ? h('ul', { class: 'plain states', 'aria-label': 'いまの状態' }, rows) : null;
}

/** 技能・特徴・前世の専門をすべて。魔法は、力の一覧に出ている。 */
function everything(rules, pc, skills) {
  const past = skills.filter(isPast);
  const rest = skills.filter((x) => !isMagic(x) && !isPast(x));
  const note = (def, e) => [e.level && def.costPerLevel ? `Lv${e.level}` : null, def.options?.find((o) => o.id === e.option)?.label, e.detail ? detailText(rules, def, e) : null].filter(Boolean).join('・');
  const own = (list, defs) => (list ?? []).map((e) => [e, defs.get(e.id)]).filter(([, def]) => def).map(([e, def]) => h('li', {}, h('details', { 'data-key': `own-${e.id}` },
    h('summary', {}, def.name, note(def, e) ? h('span', { class: 'meta' }, ` ${note(def, e)}`) : null), h('p', {}, def.description))));
  const traits = own(pc.traits, rules.traits);
  const job = pc.origin?.past?.occupation;
  const d = derivedValues(rules, pc);
  return h('details', { class: 'all-self', 'data-key': 'all-self' }, h('summary', {}, 'すべて見る'),
    h('h4', {}, '技能'), rest.length ? skillList(rest) : h('p', { class: 'hint' }, 'まだ習っていない'),
    job || past.length ? [h('h4', {}, '前世の専門'), job ? h('p', {}, job) : null, past.length ? skillList(past) : null] : null,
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

function bar(label, cur, max, cls) {
  const pct = Math.max(0, Math.min(100, Math.round((Math.max(0, cur) / Math.max(1, max)) * 100)));
  return h('div', { class: 'gauge' },
    h('div', { class: 'gauge-top' }, h('span', {}, label), h('span', { class: 'num' }, `${minus(cur)} / ${max}`)),
    h('div', { class: 'bar' }, h('span', { class: cls, style: `width:${pct}%` })));
}

/** 横の欄の頭：名前とHP・MP。下をどこまで送っても、ここは動かない。close は、狭い画面で欄をしまうボタン。 */
export function sideTop(rules, s, close) {
  const { pc } = s;
  const d = derivedValues(rules, pc);
  return h('div', { class: 'side-top' },
    h('div', { class: 'side-name' }, h('h2', {}, pc.name || '名前なし'), close),
    h('div', { class: 'gauges' }, bar('HP', pc.state.hp, d.hp, pc.state.hp <= d.hp / 3 ? 'over' : ''), bar('MP', pc.state.mp, d.mp, 'mp')));
}

const pill = (left, text = `残り${left}回`) => h('span', { class: `pill ${left ? 'good' : ''}` }, text);
const ACTIVE = ['power', 'appraise', 'narrative']; // 行動の文に書いて使う力。ほかの力は、ひとりでに効く

/** 転生技能と魔法。残り回数を見せ、開くと説明が読める。行動に書いて使うものには、書き出しを欄に入れるボタンを付ける。 */
function powerRows(rules, s, skills, write) {
  const { pc } = s;
  const row = (id, name, extra, text, usable) => h('li', { class: extra.left === 0 ? 'closed' : '' }, h('details', { 'data-key': `power-${id}` },
    h('summary', {}, extra.own ? `${name}：${extra.own}` : name, extra.left === undefined ? null : pill(extra.left), extra.cost ? h('span', { class: 'meta' }, extra.cost) : null, extra.v === undefined ? null : h('span', { class: 'num' }, extra.v)),
    h('p', { class: 'hint' }, text),
    write && usable ? h('button', { type: 'button', class: 'btn small', onclick: () => write(useText(name)) }, '行動に書く') : null));
  const gifts = (pc.reincarnation ?? []).map((e) => {
    const def = rules.reincarnation.get(e.id);
    if (!def) return null;
    const has = (type) => ownedEffect(rules, { reincarnation: [e] }, type);
    const limited = ['power', 'reroll', 'evade', 'rewind'].flatMap(has)[0]?.eff;
    const left = limited ? usesLeft(pc, e.id, limited) ?? undefined : undefined;
    const own = detailText(rules, def, e); // 自分で決めた中身（前世の知識の分野など）
    return row(e.id, def.name, { own, left, cost: limited ? costLine({ ...limited, uses: null }, s.world) : '', v: skills.find((x) => x.id === e.customSkillId)?.v }, [def.description, silverNote(s.world, def.description)], left !== 0 && ACTIVE.some((t) => has(t).length));
  }).filter(Boolean);
  const magic = skills.filter(isMagic).map((x) => row(x.id, x.def.name, { v: x.v }, x.def.description, true));
  const luck = ownedEffect(rules, { traits: pc.traits }, 'reroll').map(({ def, eff }) => h('li', {}, def.name, ' ', pill(usesLeft(pc, def.id, eff))));
  const by = gmUses(rules, pc).map((x) => h('li', {}, x.name, ' ', pill(x.left, `${x.span}は残り${x.left}回`)));
  const rows = [...gifts, ...magic, ...luck, ...by];
  if (!rows.length) return null;
  const special = rules.origins.get(pc.origin?.type)?.reincarnated === false ? '覚醒スキル' : '転生技能';
  const title = [gifts.length ? special : null, magic.length ? '魔法' : null].filter(Boolean).join('と') || '回数のある特徴';
  const list = h('ul', { class: 'plain powers' }, rows);
  return [h('h3', {}, title, list.querySelector('.btn') ? h('span', { class: 'meta' }, '行動の文に書くと使えます') : null), list];
}

/** 自分の持ち物と値。write は行動の欄に文を入れる操作（書けないときは null）。 */
export function selfPane(rules, s, write) {
  const { pc } = s;
  const d = derivedValues(rules, pc);
  const skills = skillsOf(rules, pc);
  const best = bestOf(skills);
  return h('div', { class: 'sec self' },
    h('h3', {}, '持ち物'),
    h('ul', { class: 'plain powers bag' }, bagRows(rules, pc), h('li', { class: 'hint' }, `所持金 ${coins(s.world, pc.money ?? 0)}`)),
    h('h3', {}, '得意なこと'),
    best.length ? skillList(best) : h('p', { class: 'hint' }, 'まだ習った技能がない'),
    h('dl', { class: 'stats' }, ATTRS.map(([id, name]) => h('div', {}, h('dt', {}, name), h('dd', { class: 'num' }, d[id])))),
    powerRows(rules, s, skills, write),
    everything(rules, pc, skills));
}

/** 自分が見つけた手がかりの文。ひそかに見つけたものは、見つけた本人にだけ見せる。past なら、事情が変わって、もう当てはまらなくなったもの。 */
export function cluesOf(s, me, past = false) {
  const all = s.scenario.locations.flatMap((l) => l.clues ?? []);
  return s.revealedClues.filter((id) => !ownersOf(s, id).length || ownersOf(s, id).includes(me)).map((id) => all.find((c) => c.id === id)).filter((c) => c && !!c.past === past).map((c) => c.text).filter(Boolean);
}

/** 手がかりの一覧。長くなったら、前に見つけた分を畳む。済んだことは、いつも畳む。 */
function clueList(clues, past, most = 8) {
  const list = (items) => h('ul', { class: 'plain clues' }, items.map((t) => h('li', {}, t)));
  const fold = (key, name, items) => (items.length ? h('details', { class: 'older', 'data-key': key }, h('summary', {}, `${name}（${items.length}）`), list(items)) : null);
  const cut = clues.length > most + 2 ? clues.length - most : 0;
  return [fold('older-clues', '前に見つけた分', clues.slice(0, cut)), cut < clues.length ? list(clues.slice(cut)) : null, fold('past-clues', 'もう済んだこと', past)];
}

/** いまの場面：体の具合、居合わせた者とその様子、行ける場所（押すと、行動の欄に入る）、見つけた手がかり。終わった冒険では、手がかりだけ。mine は自分のPCがいるか。 */
export function scenePane(rules, s, { log, me, mine, write }) {
  const over = s.status === 'ended';
  const npcs = over ? [] : presentNpcs(s);
  const name = (def) => nameNow(def, log, me);
  const as = (def) => ({ ...def, name: name(def) }); // 顔の絵のない人は、呼び名の1文字目を印にする
  const ways = exitsOf(s).filter((x) => x.open || x.hidden === false);
  const hide = veil(s, log, me); // まだ名乗っていない人は、目当てや手がかりの文でも、名乗る前の呼び方で書く
  const clues = hide(cluesOf(s, me));
  const past = hide(cluesOf(s, me, true));
  const aim = over || (isParty(s) && !mine) ? null : hide(aimOf(s, isParty(s) ? me : undefined));
  const states = mine && !over ? conditionRows(rules, s) : null;
  if (over && !clues.length && !past.length) return null;
  return h('div', { class: 'sec' }, states,
    aim ? [h('h3', {}, 'いまの目当て'), h('p', { class: 'aim' }, aim)] : null,
    over ? null : [h('h3', {}, 'この場にいる者'),
      npcs.length ? h('ul', { class: 'plain folk' }, npcs.map(({ def, rt }) => h('li', {}, faceMark(as(def), npcs.map((n) => as(n.def))), h('span', {}, name(def), ' ',
        rt.tamed ? h('span', { class: 'pill good' }, '配下') : h('span', { class: `pill ${ATTITUDE[rt.attitude]?.[1] ?? ''}` }, attitudeName(def, rt.attitude)),
        follows(s, def) ? [' ', h('span', { class: 'pill good' }, '同行中')] : null,
        rt.attitude === 'hostile' || rt.hp < (def.statblock?.hp ?? 10) ? h('span', { class: 'meta' }, ` ${hurt(rt, def)}${rt.stunned > 0 ? '・動けない' : rt.crippled ? '・動きが鈍い' : ''}`) : null))))
        : h('p', { class: 'hint' }, '誰もいない'),
      h('h3', {}, '行ける場所'),
      ways.length ? h('ul', { class: 'plain exits' }, ways.map((x) => h('li', { class: x.open ? '' : 'closed' },
        x.open && write ? h('button', { type: 'button', class: 'filter go', onclick: () => write(goText(s, x.label)) }, goText(s, x.label)) : `${x.label}${x.open ? '' : '（まだ通れない）'}`)))
        : h('p', { class: 'hint' }, 'まだ見つかっていない')],
    clues.length || past.length ? [h('h3', {}, '見つけた手がかり'), clueList(clues, past)] : null);
}

/** この世界のこと：誰でも知っていること、言葉の意味、場所。場所の様子は、行ったことのある所だけ。 */
export function worldPane(s, log) {
  const w = s.world;
  if (!w) return null;
  const been = new Set([s.scenario.start?.locationId, s.location, ...log.flatMap((e) => [...(e.via ?? []), e.location])]);
  const known = s.scenario.locations.filter((l) => been.has(l.id));
  const common = [w.summary, w.reincarnation?.commonKnowledge].filter(Boolean);
  return h('div', { class: 'sec' }, h('details', { class: 'world-notes', 'data-key': 'world' }, h('summary', {}, 'この世界のこと'),
    common.length ? [h('h4', {}, '誰でも知っていること'), common.map((t) => h('p', {}, t))] : null,
    w.glossary?.length ? [h('h4', {}, '言葉'), h('dl', { class: 'words' }, w.glossary.map((g) => [h('dt', {}, g.term), h('dd', {}, g.meaning)]))] : null,
    h('h4', {}, '場所'), h('dl', { class: 'words' }, known.map((l) => [h('dt', {}, l.name, l.id === s.location ? h('span', { class: 'meta' }, ' いまいる所') : null), h('dd', {}, l.public)]))));
}
