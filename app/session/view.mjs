// 冒険の画面の部品：裁定の1行、結論と変わったこと、場所の札、記録の1件。1人用と複数人の卓で共通。サイコロの札は rolls.mjs。
// ここに出すのは、PCが知り得ることだけ。フラグ・採用しなかった提案・まだ見つけていない道など、GMだけの情報は出さない
// （シナリオを作った人が開いても同じ。中身を確かめるのは工房の「制作者として」の表示）。
// 描く前に useView で「いまの状態・記録・ルール・自分のPC」を渡しておく。
import { h } from '../dom.mjs';
import { wide, focus, faceImg, thumbImg, characterArt, endingArt } from '../art.mjs';
import { coins, moneyWent } from '../../engine/gear.mjs';
import { wornText, partyOf } from '../../engine/resolve.mjs';
import { stepsOf } from '../../engine/steps.mjs';
import { nameNow } from '../../engine/chronicle.mjs';
import { sceneOf } from '../../engine/improv.mjs';
import { rollList } from './rolls.mjs';
import { openingLines } from './opening.mjs';
import { attitudeName } from './outcome.mjs';
import { clashRolls, clashGist } from './clash-view.mjs';

// onTell は、届かなかった描写だけを頼み直す操作。firstRoll は、この冒険で初めてサイコロを振った記録（そこにだけ読み方をそえる）
const none = { me: null, onReveal: null, onDuel: null, onAudit: null, onTell: null, onReopen: null, firstRoll: null };
const view = { s: null, log: [], rules: null, ...none };
export const useView = (v) => Object.assign(view, none, v);

const ATTR = { st: '筋力', dx: '敏捷', iq: '知力', ht: '体力', will: '意志', per: '知覚' };
const signed = (n) => (n < 0 ? `−${-n}` : `+${n}`);
/** シナリオの人物の、いまの呼び名（まだ名前の出ていない人は、名乗る前の呼び方）。人物でなければ undefined。 */
const npcName = (id) => { const def = view.s.scenario.npcs.find((n) => n.id === id); return def && nameNow(def, view.log, view.me); };
/** 記録の文を、画面の言葉に直す。1人用なら「PC」を「あなた」にする（GMに渡す文と同じものを使っているため）。 */
const plain = (e, text) => {
  const t = String(text ?? '').replace(/決定的成功/g, '大成功').replace(/致命的失敗/g, '大失敗');
  return e.who ? t : t.replace(/[A-Za-z]PC|PC(?=[のにはがをだ])/g, (m) => (m === 'PC' ? 'あなた' : m));
};

export const rollChips = (rolls, first = false) => rollList(view.s, rolls, first);

/** 行動の結論と、それで変わったこと（outcome.mjs が作ったもの）。 */
function resultBox(outcome) {
  if (!outcome?.lines.length && !outcome?.chips.length) return null;
  return h('div', { class: 'result' },
    outcome.lines.map((x) => h('p', { class: `verdict ${x.tone}` }, x.t)),
    outcome.chips.length ? h('ul', { class: 'changes', 'aria-label': '変わったこと' }, outcome.chips.map((x) => h('li', { class: x.tone }, x.t))) : null);
}

/** 本文のあとに出す、話の中で変わったこと。書きとめた手がかりは、いま読んだばかりなので畳んでおく。 */
function afterBox(after = []) {
  const [told, noted] = [after.filter((x) => !x.noted), after.filter((x) => x.noted)];
  return [
    told.length ? h('ul', { class: 'changes after-told', 'aria-label': '話の中で変わったこと' }, told.map((x) => h('li', { class: x.tone }, x.t))) : null,
    noted.length ? h('details', { class: 'noted' }, h('summary', {}, `手がかりを${noted.length > 1 ? `${noted.length}つ` : ''}書きとめた`), h('ul', { class: 'plain' }, noted.map((x) => h('li', {}, x.t)))) : null];
}

/** 場所が変わったことを知らせる札。その場所の絵の帯に、名前と時を重ねる。 */
function placeCard(place) {
  if (!place) return null;
  const art = view.s.scenario.locations.find((l) => l.id === place.id)?.background;
  return h('div', { class: 'place-card', ...(art ? { style: `background-image:url("${wide(art)}");background-position:${focus(art)}` } : {}) },
    h('p', {}, h('b', {}, place.name), place.when ? h('span', {}, place.when) : null));
}

const AIM = { hinder: '勝てば体勢を崩す', stop: '勝てば相手の行動を止める', draw: '勝てば注意を引きつける', take: '勝てば奪う', escape: '勝てば争いから身を引く' };

export function adjLine(adj) {
  if (!adj) return null;
  if (['refuse', 'ooc'].includes(adj.kind)) return h('p', { class: 'adj' }, `GMの裁定：できない（${adj.reason || adj.question || '理由なし'}）`);
  const steps = stepsOf(adj).map(rulingLine).filter((x, i, all) => x && x !== all[i - 1]); // 続けて通り抜けた移動は、1つにまとめる
  return h('p', { class: 'adj' }, `GMの裁定：${steps.join(' → ')}`);
}

/** 裁定の1段を、ひと息で読める言葉にする。 */
function rulingLine(adj) {
  const parts = [];
  const foe = [adj.attack?.target, adj.check?.opponent?.npc, adj.spell?.target, adj.power?.target, ...(adj.power?.targets ?? [])].filter((id) => view.s.pcs?.[id]).map((id) => view.s.pcs[id].name || '名前なし');
  const mod = (x) => (x.modifier ? `修正 ${signed(x.modifier)}${x.modifierReason ? `（${x.modifierReason}）` : ''}` : null);
  const own = [view.s.pc, ...Object.values(view.s.pcs ?? {})].flatMap((x) => x?.customSkills ?? []); // 前世の知識の技能は、その人だけが持つ
  const whom = (id) => npcName(id) ?? (view.s.pcs?.[id] ? view.s.pcs[id].name || '名前なし' : null);
  const name = (id) => view.rules.skills.get(id)?.name ?? ATTR[id] ?? own.find((x) => x.id === id)?.name ?? '技能';
  const used = (list) => (list ?? []).map((id) => id.split('#')[0]).map((id) => view.rules.traits.get(id)?.name ?? view.rules.reincarnation.get(id)?.name ?? view.rules.equipment.get(id)?.name).filter(Boolean).map((n) => `「${n}」`).join('');
  if (adj.check) parts.push(`${name(adj.check.skill)}で判定`, mod(adj.check), used(adj.check.appliedTraits), adj.check.patient ? `${whom(adj.check.patient) ?? '自分'}の手当て` : null);
  if (adj.attack) parts.push(`${view.rules.equipment.get(adj.attack.weapon)?.name}${adj.attack.thrown ? 'を投げる' : 'で攻撃'}`, mod(adj.attack), used(adj.attack.appliedTraits));
  if (adj.spell) parts.push(`${name(adj.spell.school)}（${view.rules.core.magic.scales.find((x) => x.id === adj.spell.scale)?.name}）`, mod(adj.spell), used(adj.spell.appliedTraits));
  if (adj.stance) parts.push(adj.stance === 'defend' ? '守りに徹する' : '狙いをつける');
  if (adj.attack?.maneuver?.startsWith('all_out')) parts.push('捨て身の攻撃（直後は防げない）');
  if (['vitals', 'head', 'limb'].includes(adj.attack?.location)) parts.push(`${view.rules.core.combat.hitLocations.find((x) => x.id === adj.attack.location).name}を狙う`);
  if (adj.kind === 'no_roll' && !adj.stance) parts.push(adj.equip && (adj.equip.on.length || adj.equip.off.length) ? '身に着ける物を替える' : '判定なし');
  if (adj.lift) parts.push('呪いを解こうとする（修正 −4）');
  if (adj.power) {
    const def = view.rules.reincarnation.get(adj.power.id);
    parts.unshift(`「${def?.name}」を使う`);
    if (adj.power.modifier) parts.push(mod(adj.power));
  }
  if (foe.length) parts.push(`相手は${[...new Set(foe)].join('と')}`);
  if (AIM[adj.check?.aim]) parts.push(AIM[adj.check.aim]);
  if (adj.kind === 'move') parts.push('移動');
  if (adj.kind === 'rest') parts.push(adj.rest?.kind === 'night' ? '一晩休む' : '少し休む');
  if (adj.kind === 'use_item') parts.push(`${whom(adj.item?.npc ?? adj.item?.target) ? `${whom(adj.item.npc ?? adj.item.target)}に` : ''}${view.rules.equipment.get(adj.item?.id)?.name}を使う`);
  if (adj.used?.length) parts.push(`${used(adj.used)}の力がはたらく`);
  if (adj.kind === 'trade') parts.push('売り買い', adj.trade.rate !== 1 ? `代金は${Math.round(Math.abs(adj.trade.rate - 1) * 100) / 10}割${adj.trade.rate < 1 ? '引き' : '増し'}` : null, adj.trade.reason);
  return parts.filter(Boolean).join('・');
}

export function paragraphs(text) {
  return String(text ?? '').split(/\n{2,}|\n/).filter((p) => p.trim()).map((p) => h('p', {}, p));
}

const entryCache = new WeakMap();
/** 記録の1件。同じ記録なら同じ要素を使い回す（開いた「判定の記録」が、描き直しで閉じないように）。 */
export function renderEntry(e) {
  const hit = entryCache.get(e);
  const key = `${view.me}:${secretFrom(e)}`;
  if (hit && hit.key === key && !e.untold && !['ending', 'intro'].includes(e.type)) return hit.el; // 頼み直せるかは変わるので、描写の届いていないものと、始まりと結末は作り直す
  const el = buildEntry(e);
  entryCache.set(e, { key, el });
  return el;
}

/** 自分のひそかな行動を知らせていない、一行のほかの人の名前。 */
const secretFrom = (e) => (e.visibility === 'actor' && e.who && e.pid === view.me ? partyOf(view.s).filter((x) => x.id !== view.me).map((x) => x.pc.name || '名前なし').join('と') : '');

/** 行動文の吹き出し。複数人の卓では名前を付け、ほかの人の行動は色を変える。 */
export const bubble = (e) => h('p', { class: `you${e.who && e.pid !== view.me ? ' other' : ''}` },
  h('span', { class: `who-tag${e.who ? ' name' : ''}` }, e.who ? `${e.who}${e.pid === view.me ? '（あなた）' : ''}` : 'あなた'), e.action);

/** この文で初めて会った人の顔と名前。顔の絵のある人だけ。 */
function meets(e) {
  const list = (e.meets ?? []).map((id) => view.s.scenario.npcs.find((n) => n.id === id)).filter((n) => n?.face);
  return list.length ? h('div', { class: 'meets' }, list.map((n) => h('figure', {}, faceImg(n), h('figcaption', {}, n.name)))) : null;
}

/** 始まりの文の上に置く、自分の姿と自分のこと、この話の入り口（狭い画面では、姿は出さない）。卓では、それぞれが自分の分を見る。 */
function opening() {
  const me = view.s.pcs ? view.s.pcs[view.me] : view.s.pc;
  const lines = openingLines(view.rules, view.s, me);
  return lines.length ? h('div', { class: 'who-why' }, me ? thumbImg(characterArt(me, view.s.world)) : null, lines.map((t) => h('p', {}, t))) : null;
}

function buildEntry(e) {
  if (e.type === 'intro') return h('article', { class: 'entry intro' }, opening(), meets(e), paragraphs(e.narration),
    view.onReopen ? h('div', { class: 'row-actions reopen' }, h('button', { type: 'button', class: 'btn small', id: 'btn-reopen', onclick: () => view.onReopen() }, view.s.bond ? '別の始まり方にする' : 'この主人公に合わせて書いてもらう'), h('span', { class: 'hint' }, '最初の行動を書くまでは、何度でも変えられます。')) : null);
  if (e.type === 'recap') return h('article', { class: 'entry recap' }, h('h3', {}, `これまでの話（「${e.title}」のあと）`), paragraphs(e.narration));
  if (e.type === 'system') return h('article', { class: 'entry system' }, paragraphs(e.narration));
  if (e.type === 'ending') {
    const scene = sceneOf(view.s);
    const ask = (text, primary) => (view.onEnding ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: `btn${primary ? '' : ' small'}`, id: 'btn-ending', onclick: () => view.onEnding() }, text)) : null);
    return h('article', { class: 'entry ending' }, endingBody(e),
      scene === 'wait' ? h('div', { class: 'untold' }, h('p', {}, '最後の場面は、まだ書かれていません。GMが、これまでに起きたことから書きます。'), e.untold ? h('p', { class: 'hint' }, e.untold) : null, ask('最後の場面を書いてもらう', true)) : null,
      scene === 'fixed' && view.onEnding ? h('div', { class: 'untold' }, h('p', { class: 'hint' }, 'この結末は、シナリオにはじめから用意してあった文です。したことと食い違っていたら、起きたことから書き直してもらえます。登録票の記録も、合わせて直ります。'), e.untold ? h('p', { class: 'hint' }, e.untold) : null, ask('結末を書き直してもらう')) : null);
  }
  if (e.type === 'pass') {
    return h('article', { class: 'entry system' }, h('p', {}, e.narration),
      e.rolls?.length ? rollChips(e.rolls) : null,
      e.outcome ? resultBox(e.outcome) : e.resultText ? h('p', { class: 'after' }, plain(e, e.resultText)) : null);
  }
  if (e.type === 'clash') return clashEntry(e);
  if (e.type === 'duel-ask') return duelAsk(e);
  const secret = e.visibility === 'actor' && e.who;
  if (secret && e.pid !== view.me && e.type === 'refuse') return h('article', { class: 'entry', hidden: true }); // 起きなかったことなので、何も知らせない
  if (secret && e.pid !== view.me) return h('article', { class: 'entry system' }, h('p', {}, `${e.who}は、ひそかに何かをした。`));
  const you = bubble(e);
  if (e.type === 'ooc') return h('article', { class: 'entry' }, you, h('p', { class: 'gm-ask' }, h('span', { class: 'who-tag' }, 'GM'), e.question || 'もう少し詳しく教えてください。'));
  if (e.type === 'refuse') return h('article', { class: 'entry' }, you, h('p', { class: 'gm-ask' }, h('span', { class: 'who-tag' }, 'GM'), e.reason || 'それはできません。'));
  return h('article', { class: 'entry' },
    you,
    secret ? h('p', { class: 'secret-note' }, h('span', {}, `中身は、あなただけに見えています。${secretFrom(e) ? `${secretFrom(e)}には「${e.who}は、ひそかに何かをした」とだけ出ます。` : ''}`),
      h('button', { type: 'button', class: 'btn small', onclick: () => view.onReveal?.(e.i) }, 'みんなに明かす')) : null,
    actBody(e),
    records(e) ? h('details', { class: 'record' }, h('summary', {}, '判定の記録'),
      h('ul', { class: 'plain' }, plain(e, e.resultText).split(' ／ ').map((t) => h('li', {}, t))),
      e.outcome ? null : changesLine(e.effects)) : null);
}

/** 結末の中身：絵、題、最後の場面。記録と、書いてもらっている途中の表示で共通。 */
export function endingBody(e) {
  const art = endingArt(view.s.world);
  return [h('div', { class: 'ending-art', style: `background-image:url("${wide(art)}");background-position:${focus(art)}` }), h('h3', {}, e.title ? `結末：${e.title}` : '結末'), paragraphs(e.narration)];
}

/** 行動1回の中身：裁定、サイコロ、結論と変わったこと、場所の札、描写。記録と、解決の途中の表示で共通。 */
export function actBody(e) {
  return [
    adjLine(e.adj),
    e.rolls?.length ? rollChips(e.rolls, view.firstRoll === undefined || e.i === view.firstRoll) : null,
    resultBox(e.outcome),
    placeCard(e.outcome?.place),
    e.narration ? h('div', { class: 'narration' }, meets(e), paragraphs(e.narration)) : null,
    afterBox(e.outcome?.after),
    e.untold ? h('div', { class: 'untold' },
      h('p', {}, `${e.narration ? 'GMの文章が途中で止まりました' : 'GMの文章が届きませんでした'}。行動の結果は、もう決まっています。`),
      h('p', { class: 'hint' }, e.untold),
      view.s.untold?.i === e.i && view.onTell ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn small', onclick: () => view.onTell() }, '描写だけもう一度頼む')) : null) : null];
}

/** 判定の記録に、結論と札のほかに読むものがあるか（「結果: 成功」だけなら出さない）。 */
const records = (e) => !e.outcome || !!e.rolls?.length || (e.resultText ?? '').includes(' ／ ');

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
      p.rolls.length ? clashRolls(p) : null,
      clashGist(p, view)))),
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
  if ('handItem' in e && e.from) return `${view.s.pcs?.[e.from]?.name ?? e.from}の${view.rules.equipment.get(e.handItem)?.name ?? e.handItem}を、${view.s.pcs?.[e.to]?.name ?? e.to}が受け取った`;
  if ('handItem' in e) return `${view.rules.equipment.get(e.handItem)?.name ?? e.handItem}を${view.s.pcs?.[e.to]?.name ?? e.to}に渡した`;
  if ('handMoney' in e) return `${coins(view.s.world, e.handMoney)}を${view.s.pcs?.[e.to]?.name ?? e.to}に渡した`;
  if (e.memento) return `${e.takeItem}を手放した`;
  if (e.rest) return `${e.was}を使った（残りは${e.rest}）`;
  if ('takeItem' in e) return `${view.rules.equipment.get(e.takeItem)?.name ?? e.takeItem}${e.used ? 'がなくなった' : 'を失った'}`;
  const npc = (id) => view.s.scenario.npcs.find((n) => n.id === id);
  if ('npcAttitude' in e) return e.afar ? '' : `${npcName(e.npcAttitude)}の態度：${attitudeName(npc(e.npcAttitude), e.value)}`;
  if ('npcLeaves' in e) return e.afar ? '' : `${npcName(e.npcLeaves)}が${e.dead ? '死んだ' : e.to ? 'この場を離れた' : '去った'}`;
  if ('held' in e) return e.held ? `${to}${e.held}` : `${to}自由に動けるようになった`;
  if ('time' in e) return `${e.time}になった`;
  if ('npcComes' in e) return `${npcName(e.npcComes)}が現れた`;
  if ('npcFollows' in e) return `${npcName(e.npcFollows)}が${e.value ? '一緒に来ることになった' : '離れた'}`;
  if ('money' in e) return `${to}${e.for ? `${e.for}：` : ''}${coins(view.s.world, Math.abs(e.money))}${moneyWent(e.money, e.for)}`;
  return '';
}
