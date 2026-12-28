// 冒険の画面の部品：サイコロ、裁定の1行、記録の1件、ゲージなど。1人用と複数人の卓で共通。
// 描く前に useView で「いまの状態・ルール・自分のPC」を渡しておく。
import { h } from '../dom.mjs';
import { ownedEffect, usesLeft, costLine } from '../../engine/powers.mjs';

const view = { s: null, rules: null, me: null, onReveal: null };
export const useView = (v) => Object.assign(view, { me: null, onReveal: null }, v);

export const ATTITUDE = { hostile: ['敵対', 'bad'], unfriendly: ['威嚇', 'warn'], neutral: ['中立', ''], favorable: ['好意的', 'good'], friendly: ['友好的', 'good'] };


/** サイコロの目。1〜6を点の並びで描く。 */
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const die = (n) => h('span', { class: 'die' }, Array.from({ length: 9 }, (_, i) => h('i', { class: PIPS[n]?.includes(i) ? 'on' : '' })));

export function rollChips(rolls) {
  return h('ul', { class: 'rolls' }, rolls.map((r) => h('li', { class: `roll ${r.success ? 'ok' : 'ng'}${r.critical ? ` crit-${r.critical}` : ''}` },
    h('span', { class: 'dice', role: 'img', 'aria-label': `出目 ${r.dice.join('、')}` }, r.dice.map(die)),
    h('span', { class: 'roll-label' }, r.label),
    h('span', { class: 'roll-num' }, h('b', { class: 'num' }, r.total), ' ／ 目標 ', h('span', { class: 'num' }, r.effective), ' 以下'),
    h('b', { class: 'roll-out' }, r.forced ? '成功に変えた' : r.critical === 'success' ? '決定的成功' : r.critical === 'failure' ? '致命的失敗' : r.success ? '成功' : '失敗'))));
}

export function adjLine(adj) {
  if (!adj) return null;
  const parts = [];
  const name = (id) => view.rules.skills.get(id)?.name ?? { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' }[id] ?? id;
  if (adj.check) parts.push(`${name(adj.check.skill)}で判定`, adj.check.modifier ? `修正 ${adj.check.modifier > 0 ? '+' : ''}${adj.check.modifier}` : '修正なし', adj.check.modifierReason);
  if (adj.attack) parts.push(`${view.rules.equipment.get(adj.attack.weapon)?.name}で攻撃`, adj.attack.modifier ? `修正 ${adj.attack.modifier}` : null, adj.attack.modifierReason);
  if (adj.spell) parts.push(`${name(adj.spell.school)}（${view.rules.core.magic.scales.find((x) => x.id === adj.spell.scale)?.name}）`, adj.spell.modifierReason);
  if (adj.kind === 'no_roll') parts.push('判定なし');
  if (adj.power) {
    const def = view.rules.reincarnation.get(adj.power.id);
    parts.unshift(`「${def?.name}」を使う`);
    if (adj.power.modifier) parts.push(`修正 ${adj.power.modifier > 0 ? '+' : ''}${adj.power.modifier}`, adj.power.modifierReason);
  }
  if (adj.kind === 'move') parts.push('移動');
  if (adj.kind === 'rest') parts.push(adj.rest?.kind === 'night' ? '一晩休む' : '少し休む');
  if (adj.kind === 'use_item') parts.push(`${view.rules.equipment.get(adj.item?.id)?.name}を使う`);
  return h('p', { class: 'adj' }, `GMの裁定：${parts.filter(Boolean).join('・')}`);
}

export function paragraphs(text) {
  return String(text ?? '').split(/\n{2,}|\n/).filter((p) => p.trim()).map((p) => h('p', {}, p));
}

const entryCache = new WeakMap();
/** 記録の1件。同じ記録なら同じ要素を使い回す（開いた「判定の記録」が、描き直しで閉じないように）。 */
export function renderEntry(e) {
  const hit = entryCache.get(e);
  if (hit?.me === view.me) return hit.el;
  const el = buildEntry(e);
  entryCache.set(e, { me: view.me, el });
  return el;
}

/** 行動文の吹き出し。複数人の卓では名前を付け、ほかの人の行動は色を変える。 */
export const bubble = (e) => h('p', { class: `you${e.who && e.pid !== view.me ? ' other' : ''}` },
  h('span', { class: `who-tag${e.who ? ' name' : ''}` }, e.who ? `${e.who}${e.pid === view.me ? '（あなた）' : ''}` : 'あなた'), e.action);

function buildEntry(e) {
  if (e.type === 'intro') return h('article', { class: 'entry intro' }, paragraphs(e.narration));
  if (e.type === 'system') return h('article', { class: 'entry system' }, paragraphs(e.narration));
  if (e.type === 'ending') {
    return h('article', { class: 'entry ending' }, h('h3', {}, `結末：${e.title}`), paragraphs(e.narration));
  }
  if (e.type === 'pass') {
    return h('article', { class: 'entry system' }, h('p', {}, e.narration),
      e.rolls?.length ? rollChips(e.rolls) : null,
      e.resultText ? h('p', { class: 'after' }, e.resultText) : null);
  }
  const secret = e.visibility === 'actor' && e.who;
  if (secret && e.pid !== view.me) return h('article', { class: 'entry system' }, h('p', {}, `${e.who}は、ひそかに何かをした。`));
  const you = bubble(e);
  if (e.type === 'ooc') return h('article', { class: 'entry' }, you, h('p', { class: 'gm-ask' }, h('span', { class: 'who-tag' }, 'GM'), e.question || 'もう少し詳しく教えてください。'));
  if (e.type === 'refuse') return h('article', { class: 'entry' }, you, h('p', { class: 'gm-ask' }, h('span', { class: 'who-tag' }, 'GM'), e.reason || 'それはできません。'));
  return h('article', { class: 'entry' },
    you,
    secret ? h('p', { class: 'secret-note' }, h('span', { class: 'pill warn' }, 'あなただけに見えています'),
      h('button', { type: 'button', class: 'btn small', onclick: () => view.onReveal?.(e.i) }, 'みんなに明かす')) : null,
    adjLine(e.adj),
    e.rolls?.length ? rollChips(e.rolls) : null,
    h('div', { class: 'narration' }, paragraphs(e.narration)),
    h('details', { class: 'record' }, h('summary', {}, '判定の記録'),
      h('p', {}, e.resultText ?? ''),
      e.effects?.applied?.length ? h('p', {}, `状態の変化：${e.effects.applied.map(effectText).join('、')}`) : null,
      e.effects?.dropped?.length ? h('p', {}, `採用しなかった提案：${e.effects.dropped.map((d) => `${effectText(d.effect)}（${d.why}）`).join('、')}`) : null));
}

function effectText(e) {
  if (!e || typeof e !== 'object') return String(e);
  if ('setFlag' in e) return `${view.s.scenario.flags.find((f) => f.id === e.setFlag)?.description ?? e.setFlag}`;
  if ('revealClue' in e) return '手がかりを得た';
  const to = e.to ? `${view.s.pcs?.[e.to]?.name ?? e.to}が` : '';
  if ('giveItem' in e) return `${to}${view.rules.equipment.get(e.giveItem)?.name ?? e.giveItem}を得た`;
  if ('handItem' in e) return `${view.rules.equipment.get(e.handItem)?.name ?? e.handItem}を${view.s.pcs?.[e.to]?.name ?? e.to}に渡した`;
  if ('handMoney' in e) return `銀貨${e.handMoney}枚を${view.s.pcs?.[e.to]?.name ?? e.to}に渡した`;
  if ('takeItem' in e) return `${view.rules.equipment.get(e.takeItem)?.name ?? e.takeItem}を失った`;
  if ('npcAttitude' in e) return `${view.s.scenario.npcs.find((n) => n.id === e.npcAttitude)?.name}の態度：${ATTITUDE[e.value]?.[0] ?? e.value}`;
  if ('npcLeaves' in e) return `${view.s.scenario.npcs.find((n) => n.id === e.npcLeaves)?.name}が去った`;
  if ('money' in e) return `${to ? `${to.slice(0, -1)}の` : ''}所持金 ${e.money > 0 ? '+' : ''}${e.money}`;
  if ('moveParty' in e) return '移動';
  return JSON.stringify(e);
}

/** 転生技能の残り回数と、いま残っている反動。 */
export function powerRows() {
  const pc = view.s.pc;
  const rows = (pc.reincarnation ?? []).map((e) => {
    const def = view.rules.reincarnation.get(e.id);
    if (!def) return null;
    const limited = ['power', 'reroll', 'evade', 'rewind'].flatMap((t) => ownedEffect(view.rules, { reincarnation: [e] }, t))[0]?.eff;
    const left = limited ? usesLeft(pc, e.id, limited) : null;
    const cost = limited ? costLine({ ...limited, uses: null }) : '';
    return h('li', { class: left === 0 ? 'closed' : '' }, h('details', {},
      h('summary', {}, def.name, left !== null ? h('span', { class: `pill ${left ? 'good' : ''}` }, `残り${left}回`) : null, cost ? h('span', { class: 'meta' }, cost) : null),
      h('p', { class: 'hint' }, def.description)));
  }).filter(Boolean);
  const luck = ownedEffect(view.rules, { traits: pc.traits }, 'reroll').map(({ def, eff }) => h('li', {}, def.name, ' ', h('span', { class: `pill ${usesLeft(pc, def.id, eff) ? 'good' : ''}` }, `残り${usesLeft(pc, def.id, eff)}回`)));
  return [...rows, ...luck];
}

export function bar(label, cur, max, cls) {
  const pct = Math.max(0, Math.min(100, Math.round((Math.max(0, cur) / Math.max(1, max)) * 100)));
  return h('div', { class: 'gauge' },
    h('div', { class: 'gauge-top' }, h('span', {}, label), h('span', { class: 'num' }, `${cur} / ${max}`)),
    h('div', { class: 'bar' }, h('span', { class: cls, style: `width:${pct}%` })));
}

export function hurt(rt, def) {
  const max = def.statblock?.hp ?? 10;
  if (rt.status === 'defeated' || rt.hp <= 0) return '倒れている';
  const r = rt.hp / max;
  return r >= 1 ? '無傷' : r > 0.5 ? '軽傷' : '深手';
}

