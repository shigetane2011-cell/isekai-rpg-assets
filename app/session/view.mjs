// 冒険の画面の部品：サイコロ、裁定の1行、記録の1件、ゲージなど。1人用と複数人の卓で共通。
// ここに出すのは、PCが知り得ることだけ。フラグ・採用しなかった提案・まだ見つけていない道など、GMだけの情報は出さない
// （シナリオを作った人が開いても同じ。中身を確かめるのは工房の「制作者として」の表示）。
// 描く前に useView で「いまの状態・ルール・自分のPC」を渡しておく。
import { h } from '../dom.mjs';
import { ownedEffect, usesLeft, costLine, gmUses } from '../../engine/powers.mjs';
import { coins, silverNote } from '../../engine/gear.mjs';
import { wornText } from '../../engine/resolve.mjs';

const none = { me: null, onReveal: null, onDuel: null, onAudit: null };
const view = { s: null, rules: null, ...none };
export const useView = (v) => Object.assign(view, none, v);

const ATTR = { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' };
const signed = (n) => (n < 0 ? `−${-n}` : `+${n}`);
/** 1人用の判定の記録にある「PC」を「あなた」にする（GMに渡す文と同じものを使っているため）。 */
const toYou = (e, text) => (e.who ? text : String(text ?? '').replace(/[A-Za-z]PC|PC(?=[のにはがをだ])/g, (m) => (m === 'PC' ? 'あなた' : m)));
export const ATTITUDE = { hostile: ['敵対', 'bad'], unfriendly: ['冷たい', 'warn'], neutral: ['中立', ''], favorable: ['好意的', 'good'], friendly: ['友好的', 'good'] };
/** 態度の札の文。魔物の unfriendly は、近づけば襲ってくる手前の構え。 */
export const attitudeName = (def, value) => (def?.kind === 'monster' && value === 'unfriendly' ? '警戒している' : ATTITUDE[value]?.[0] ?? value);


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

const AIM = { hinder: '勝てば体勢を崩す', stop: '勝てば相手の行動を止める', draw: '勝てば注意を引きつける', take: '勝てば奪う', escape: '勝てば争いから身を引く' };

export function adjLine(adj) {
  if (!adj) return null;
  if (['refuse', 'ooc'].includes(adj.kind)) return h('p', { class: 'adj' }, `GMの裁定：できない（${adj.reason || adj.question || '理由なし'}）`);
  const parts = [];
  const foe = [adj.attack?.target, adj.check?.opponent?.npc, adj.spell?.target, adj.power?.target, ...(adj.power?.targets ?? [])].filter((id) => view.s.pcs?.[id]).map((id) => view.s.pcs[id].name || '名前なし');
  const npcName = (id) => view.s.scenario.npcs.find((n) => n.id === id)?.name;
  const mod = (x) => (x.modifier ? `修正 ${signed(x.modifier)}` : null);
  const whom = (id) => npcName(id) ?? (view.s.pcs?.[id] ? view.s.pcs[id].name || '名前なし' : null);
  const name = (id) => view.rules.skills.get(id)?.name ?? ATTR[id] ?? id;
  const used = (list) => (list ?? []).map((id) => id.split('#')[0]).map((id) => view.rules.traits.get(id)?.name ?? view.rules.reincarnation.get(id)?.name ?? view.rules.equipment.get(id)?.name).filter(Boolean).map((n) => `「${n}」`).join('');
  if (adj.check) parts.push(`${name(adj.check.skill)}で判定`, mod(adj.check) ?? '修正なし', adj.check.modifierReason, used(adj.check.appliedTraits), adj.check.patient ? `${whom(adj.check.patient) ?? '自分'}の手当て` : null);
  if (adj.attack) parts.push(`${view.rules.equipment.get(adj.attack.weapon)?.name}${adj.attack.thrown ? 'を投げる' : 'で攻撃'}`, mod(adj.attack), adj.attack.modifierReason, used(adj.attack.appliedTraits));
  if (adj.spell) parts.push(`${name(adj.spell.school)}（${view.rules.core.magic.scales.find((x) => x.id === adj.spell.scale)?.name}）`, mod(adj.spell), adj.spell.modifierReason, used(adj.spell.appliedTraits));
  if (adj.stance) parts.push(adj.stance === 'defend' ? '守りに徹する' : '狙いをつける');
  if (adj.attack?.maneuver?.startsWith('all_out')) parts.push('捨て身の攻撃（直後は防げない）');
  if (['vitals', 'head', 'limb'].includes(adj.attack?.location)) parts.push(`${view.rules.core.combat.hitLocations.find((x) => x.id === adj.attack.location).name}を狙う`);
  if (adj.kind === 'no_roll' && !adj.stance) parts.push(adj.equip && (adj.equip.on.length || adj.equip.off.length) ? '身に着ける物を替える' : '判定なし');
  if (adj.lift) parts.push('呪いを解こうとする（修正 −4）');
  if (adj.power) {
    const def = view.rules.reincarnation.get(adj.power.id);
    parts.unshift(`「${def?.name}」を使う`);
    if (adj.power.modifier) parts.push(mod(adj.power), adj.power.modifierReason);
  }
  if (foe.length) parts.push(`相手は${[...new Set(foe)].join('と')}`);
  if (AIM[adj.check?.aim]) parts.push(AIM[adj.check.aim]);
  if (adj.kind === 'move') parts.push('移動');
  if (adj.kind === 'rest') parts.push(adj.rest?.kind === 'night' ? '一晩休む' : '少し休む');
  if (adj.kind === 'use_item') parts.push(`${whom(adj.item?.npc ?? adj.item?.target) ? `${whom(adj.item.npc ?? adj.item.target)}に` : ''}${view.rules.equipment.get(adj.item?.id)?.name}を使う`);
  if (adj.used?.length) parts.push(`${used(adj.used)}の力がはたらく`);
  if (adj.kind === 'trade') parts.push('売り買い', adj.trade.rate !== 1 ? `代金は${Math.round(Math.abs(adj.trade.rate - 1) * 100) / 10}割${adj.trade.rate < 1 ? '引き' : '増し'}` : null, adj.trade.reason);
  return h('p', { class: 'adj' }, `GMの裁定：${parts.filter(Boolean).join('・')}`);
}

export function paragraphs(text) {
  return String(text ?? '').split(/\n{2,}|\n/).filter((p) => p.trim()).map((p) => h('p', {}, p));
}

const entryCache = new WeakMap();
/** 記録の1件。同じ記録なら同じ要素を使い回す（開いた「判定の記録」が、描き直しで閉じないように）。 */
export function renderEntry(e) {
  const hit = entryCache.get(e);
  if (hit && hit.me === view.me) return hit.el;
  const el = buildEntry(e);
  entryCache.set(e, { me: view.me, el });
  return el;
}

/** 行動文の吹き出し。複数人の卓では名前を付け、ほかの人の行動は色を変える。 */
export const bubble = (e) => h('p', { class: `you${e.who && e.pid !== view.me ? ' other' : ''}` },
  h('span', { class: `who-tag${e.who ? ' name' : ''}` }, e.who ? `${e.who}${e.pid === view.me ? '（あなた）' : ''}` : 'あなた'), e.action);

function buildEntry(e) {
  if (e.type === 'intro') return h('article', { class: 'entry intro' }, paragraphs(e.narration));
  if (e.type === 'recap') return h('article', { class: 'entry recap' }, h('h3', {}, `これまでの話（「${e.title}」のあと）`), paragraphs(e.narration));
  if (e.type === 'system') return h('article', { class: 'entry system' }, paragraphs(e.narration));
  if (e.type === 'ending') {
    return h('article', { class: 'entry ending' }, h('h3', {}, `結末：${e.title}`), paragraphs(e.narration));
  }
  if (e.type === 'pass') {
    return h('article', { class: 'entry system' }, h('p', {}, e.narration),
      e.rolls?.length ? rollChips(e.rolls) : null,
      e.resultText ? h('p', { class: 'after' }, toYou(e, e.resultText)) : null);
  }
  if (e.type === 'clash') return clashEntry(e);
  if (e.type === 'duel-ask') return duelAsk(e);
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
      h('p', {}, toYou(e, e.resultText ?? '')),
      changesLine(e.effects)));
}

/** ほかのPCに手を出そうとした行動。対決を始めるまで、本人にしか見せない（あったことも伏せる）。 */
function duelAsk(e) {
  if (e.pid !== view.me) return h('article', { class: 'entry', hidden: true });
  return h('article', { class: 'entry' }, bubble(e),
    h('p', { class: 'gm-ask' }, h('span', { class: 'who-tag' }, 'GM'), `${view.s.pcs[e.target]?.name || '相手'}に手を出すなら、先に対決を始める。全員が行動を伏せて書き、同時に明かすことになる。この行動は、まだ誰にも見えていない。`),
    h('div', { class: 'row-actions duel-go' }, h('button', { type: 'button', class: 'btn small primary', onclick: () => view.onDuel?.(e.action) }, 'この行動で対決を始める')));
}

const ENDED = {
  over: '冒険に決着がつき、対決も終わった。', moved: '争える場所ではなくなり、対決は終わった。', settled: '向かい合う相手がいなくなり、対決は終わった。', calm: '誰も仲間に手を出さなかった。対決は収まった。',
};

/** 対決の1巡の中身。記録と、解決の途中の表示で共通。 */
export function clashBody({ parts = [], narration }) {
  return [
    h('ul', { class: 'plain clash-acts' }, parts.filter((p) => !p.silent || p.rolls.length).map((p) => h('li', {},
      p.silent ? null : bubble({ ...p, action: p.hold ? '（何もせず、身を守った）' : p.missing ? '（封を開かず、身を守った）' : p.text }),
      p.silent || p.hold ? null : adjLine(p.adj),
      p.void && !p.missing && !['refuse', 'ooc'].includes(p.adj?.kind) ? h('p', { class: 'void' }, `この行動は起きなかった：${p.void}`) : null,
      p.rolls.length ? rollChips(p.rolls) : null))),
    narration ? h('div', { class: 'narration' }, paragraphs(narration)) : null];
}

function clashEntry(e) {
  const line = h('p', { class: 'hint', 'aria-live': 'polite' });
  const check = h('button', {
    type: 'button', class: 'btn small',
    onclick: async () => {
      const { bad, seedOk } = await view.onAudit(e);
      line.textContent = bad.length || !seedOk ? `合わないところがあります：${[...bad.map((id) => `${e.parts.find((p) => p.pid === id)?.who}の封`), seedOk ? null : '乱数の種'].filter(Boolean).join('、')}`
        : '封と乱数の種は、すべて記録のとおりです。行動は、明かされる前から書き換えられていません。';
    },
  }, '封と乱数の種を検算する');
  return h('article', { class: 'entry clash' },
    h('h3', {}, `対決　第${e.turn}巡`),
    clashBody(e),
    e.ended ? h('p', { class: 'clash-end' }, ENDED[e.ended]) : null,
    h('details', { class: 'record' }, h('summary', {}, '判定の記録'),
      e.parts.filter((p) => p.resultText || p.again).map((p) => h('p', {}, h('b', {}, `${p.silent ? '巡の終わり' : p.who}　`), p.resultText, p.again ? `（異議：${p.again.map((x) => e.parts.find((q) => q.pid === x.by)?.who).join('・')}。最初の裁定は ${ruling(p.first)}、裁定し直しは ${p.again.map((x) => ruling(x.adj)).join('、')}）` : null)),
      changesLine(e.effects),
      h('div', { class: 'row-actions' }, check), line));
}
/** 裁定の技能と修正値を短く。 */
function ruling(adj) {
  const r = adj.check ?? adj.attack ?? adj.spell ?? adj.power ?? {};
  const skill = r.skill ?? r.school ?? r.weapon;
  const label = view.rules.skills.get(skill)?.name ?? view.rules.equipment.get(skill)?.name ?? ATTR[skill] ?? '';
  return `${label}${r.modifier ? signed(r.modifier) : '（修正なし）'}`;
}

/** 起きた変化のうち、PCに分かるもの。 */
function changesLine(effects) {
  const seen = (effects?.applied ?? []).map(effectText).filter(Boolean);
  return seen.length ? h('p', {}, `変わったこと：${seen.join('、')}`) : null;
}

/** 変化を短い文にする。物語の進み具合（フラグ）は、GMだけが知ることなので空にする。 */
function effectText(e) {
  if ('revealClue' in e) return '手がかりを得た';
  const to = e.to ? `${view.s.pcs?.[e.to]?.name ?? e.to}が` : '';
  if ('giveItem' in e) return `${to}${view.rules.equipment.get(e.giveItem)?.name ?? e.giveItem}を${e.back ? '取り戻した' : `手に入れた${e.worn ? `（${wornText(view.rules.equipment.get(e.giveItem))}）` : ''}`}`;
  if ('handItem' in e) return `${view.rules.equipment.get(e.handItem)?.name ?? e.handItem}を${view.s.pcs?.[e.to]?.name ?? e.to}に渡した`;
  if ('handMoney' in e) return `${coins(view.s.world, e.handMoney)}を${view.s.pcs?.[e.to]?.name ?? e.to}に渡した`;
  if ('takeItem' in e) return `${view.rules.equipment.get(e.takeItem)?.name ?? e.takeItem}を失った`;
  const npc = (id) => view.s.scenario.npcs.find((n) => n.id === id);
  if ('npcAttitude' in e) return `${npc(e.npcAttitude)?.name}の態度：${attitudeName(npc(e.npcAttitude), e.value)}`;
  if ('npcLeaves' in e) return `${view.s.scenario.npcs.find((n) => n.id === e.npcLeaves)?.name}が去った`;
  if ('money' in e) return `${to}${coins(view.s.world, Math.abs(e.money))}を${e.money > 0 ? '受け取った' : '払った'}`;
  return '';
}

/** 転生技能の残り回数と、いま残っている反動。 */
export function powerRows() {
  const pc = view.s.pc;
  const rows = (pc.reincarnation ?? []).map((e) => {
    const def = view.rules.reincarnation.get(e.id);
    if (!def) return null;
    const limited = ['power', 'reroll', 'evade', 'rewind'].flatMap((t) => ownedEffect(view.rules, { reincarnation: [e] }, t))[0]?.eff;
    const left = limited ? usesLeft(pc, e.id, limited) : null;
    const cost = limited ? costLine({ ...limited, uses: null }, view.s.world) : '';
    return h('li', { class: left === 0 ? 'closed' : '' }, h('details', {},
      h('summary', {}, def.name, left !== null ? h('span', { class: `pill ${left ? 'good' : ''}` }, `残り${left}回`) : null, cost ? h('span', { class: 'meta' }, cost) : null),
      h('p', { class: 'hint' }, def.description, silverNote(view.s.world, def.description))));
  }).filter(Boolean);
  const luck = ownedEffect(view.rules, { traits: pc.traits }, 'reroll').map(({ def, eff }) => h('li', {}, def.name, ' ', h('span', { class: `pill ${usesLeft(pc, def.id, eff) ? 'good' : ''}` }, `残り${usesLeft(pc, def.id, eff)}回`)));
  const by = gmUses(view.rules, pc).map((x) => h('li', {}, x.name, ' ', h('span', { class: `pill ${x.left ? 'good' : ''}` }, `${x.span}は残り${x.left}回`)));
  return [...rows, ...luck, ...by];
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

