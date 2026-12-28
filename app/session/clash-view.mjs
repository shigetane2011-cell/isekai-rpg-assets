// PC同士の対決の画面：卓の設定、対決を始めるボタン、段階ごとの欄、契約の返事。進行は table.mjs と clash.mjs が持つ。
import { h, twoStepButton, notify } from '../dom.mjs';
import { ownedEffect, usesLeft } from '../../engine/powers.mjs';
import { pvpHere, clashIn } from '../../engine/resolve.mjs';
import { sealersOf, votersOf, forecast } from '../../engine/pvp.mjs';
import { adjLine, bubble } from './view.mjs';

const btn = (label, onclick, cls = 'btn small', disabled = false) => h('button', { type: 'button', class: cls, onclick, disabled }, label);
const nameOf = (t, id) => t.raw.pcs[id]?.name || '名前なし';
const names = (t, ids) => ids.map((id) => nameOf(t, id)).join('・');

// ---------- 卓の設定 ----------

const MODE = { off: 'なし', zones: 'シナリオが決めた場所でだけ', always: 'どこでも' };
const pvpLabel = (p) => `${MODE[p.mode]}${p.mode === 'off' ? '' : p.nonLethal ? '（殺さない）' : '（死ぬこともある）'}`;

/** 控室：PC同士で争えるかを、卓を立てた人が決める。ほかの人には、決まった内容だけを見せる。 */
export function pvpPanel(t) {
  const p = t.pvp();
  const own = t.raw.scenario.pvp ?? {};
  if (!t.isHost()) return h('div', { class: 'sec' }, h('h3', {}, 'PC同士の争い'), h('p', {}, pvpLabel(p)), p.mode === 'off' ? null : h('p', { class: 'hint' }, HOW));
  const modes = ['off', ...(own.zones?.length ? ['zones'] : []), 'always'];
  const sel = h('select', { id: 'pvp-mode', disabled: !!t.busy }, modes.map((m) => h('option', { value: m, selected: p.mode === m }, `${MODE[m]}${m === (own.mode ?? 'off') ? '（シナリオの指定）' : ''}`)));
  const soft = h('input', { type: 'checkbox', id: 'pvp-soft', checked: p.nonLethal, disabled: !!t.busy });
  const save = () => t.setPvp({ mode: sel.value, zones: own.zones ?? [], nonLethal: soft.checked });
  sel.addEventListener('change', save);
  soft.addEventListener('change', save);
  return h('div', { class: 'sec' },
    h('div', { class: 'field' }, h('label', { for: 'pvp-mode' }, 'PC同士の争い'), sel),
    p.mode === 'off' ? h('p', { class: 'hint' }, 'PCがほかのPCに手を出す行動は、できないことになります。') : [
      h('label', { class: 'check', for: 'pvp-soft' }, soft, '殺さない（PCに倒されたPCは、気絶で止まる）'),
      h('p', { class: 'hint' }, HOW)],
    h('p', { class: 'hint' }, '冒険が始まると、変えられません。'));
}
const HOW = '争うときは「対決」になります。全員が行動を伏せて書き、同時に明かすので、後出しはできません。GMの裁定には、サイコロを振る前に異議を出せます。';

// ---------- 始める ----------

/** 争ってよい場所で、自分の番のときに出すボタン。 */
export function duelButton(t, declare) {
  return t.whyNoClash() ? null : twoStepButton('対決を始める', '本当に始める（全員が行動を伏せて書きます）', declare, 'btn');
}
export const duelHint = (t) => (pvpHere(t.raw) && !t.whyNoClash()
  ? h('p', { class: 'hint duel-hint' }, 'ここでは、仲間に手を出せます。手を出すなら、行動は書かずに先に「対決を始める」を押してください。') : null);

/** 自分に持ちかけられた、破れない契約。 */
export function offerBox(t) {
  const offers = (t.raw.offers ?? []).filter((o) => o.to === t.myPid);
  return offers.length ? offers.map((o) => h('div', { class: 'offer' },
    h('p', {}, h('b', {}, `${nameOf(t, o.from)}から「${o.power}」：`), `「${o.text || '（約束の中身は、本人に確かめてください）'}」`),
    h('p', { class: 'hint' }, '同意すると、2人とも背けなくなります（背くには、意志−6の判定に成功しなければなりません）。'),
    h('div', { class: 'row-actions' }, twoStepButton('同意する', '本当に同意する', () => t.answer(o, true)), btn('断る', () => t.answer(o, false), 'btn small', !!t.busy)))) : null;
}

// ---------- 対決の欄 ----------

const STEPS = [['seal', '伏せて書く'], ['open', '開く'], ['judge', '裁定を確かめる'], ['roll', '解決']];

export function clashPanel(t, ctx) {
  const c = t.raw.clash;
  const need = t.clashNeeds();
  const id = t.myPid;
  const step = c.phase === 'choose' ? 'judge' : c.phase;
  const busy = t.busy?.live;
  const body = busy ? null : { seal: sealBody, open: openBody, judge: judgeBody, choose: judgeBody, roll: judgeBody }[c.phase](t, ctx, need, c);
  const work = t.othersWork();
  const idle = !need.waiting.length && !t.busy && !work;
  const others = need.waiting.filter((x) => x !== id);
  const mayskip = others.length && !t.busy && !work && t.canSkip() && !need.waiting.includes(id) && (!need.ai || ctx.gm?.available);
  return h('div', { class: `act-box clash ${c.phase}` },
    h('div', { class: 'clash-head' }, h('b', {}, `対決　第${c.turn}巡`),
      h('ol', { class: 'steps-line' }, STEPS.map(([k, label]) => h('li', { class: k === step ? 'now' : '', 'aria-current': k === step ? 'step' : null }, label)))),
    body,
    others.length && !busy ? h('p', { class: 'hint' }, `${names(t, others)}を待っています。`) : null,
    idle && need.ai && !ctx.gm?.available ? h('p', { class: 'hint' }, 'GMのAIを使える人の端末が、続きを進めます。') : null,
    t.error ? h('p', { class: 'status error' }, t.error) : null,
    h('div', { class: 'row-actions' },
      t.error ? btn('もう一度試す', () => t.retry(), 'btn small primary') : null,
      mayskip ? twoStepButton(c.phase === 'seal' ? '待たずに締め切る' : `${names(t, others)}を待たずに進める`, SKIP[c.phase], () => t.skip(), 'btn small') : null));
}
const SKIP = {
  seal: '本当に締め切る（書いていない人は身を守るだけになります）', open: '本当に進める（開いていない人は身を守るだけになります）',
  judge: '本当に進める（返事のない人は、承認したことになります）', choose: '本当に進める（最初の案になります）', roll: '本当に進める',
};

function sealBody(t, ctx, need, c) {
  const id = t.myPid;
  const inIt = sealersOf(t.rules, t.raw);
  const status = h('ul', { class: 'sealed-by' }, inIt.map((x) => h('li', { class: `pill ${t.hasSealed(x) ? 'good' : ''}` }, `${nameOf(t, x)}：${t.hasSealed(x) ? '出した' : '書いている'}`)));
  if (!inIt.includes(id)) return [h('p', {}, 'あなたは、この争いに加わっていない。'), status];
  if (t.hasSealed(id)) {
    const open = t.mySealed();
    return [
      h('div', { class: 'sent' }, h('span', { class: 'act-label' }, '伏せて出した行動'),
        h('p', { class: 'you' }, open ? (open.hold ? '何もせず、身を守る' : open.text) : 'この端末には、出した行動の控えがありません。書いた端末で開くか、書き直して出し直してください。')),
      h('div', { class: 'row-actions' }, btn('書き直す', () => t.unseal(), 'btn small', !!t.busy), status)];
  }
  const pc = t.raw.pcs[id];
  const foes = clashIn(t.raw).filter((x) => x.id !== id);
  const ta = h('textarea', { id: 'act', rows: 3, maxlength: 600, placeholder: `例：${nameOf(t, foes[0]?.id)}の手首を狙って、武器を払う` });
  if (t.prefilled !== c.no) { t.prefilled = c.no; t.rerolls = new Set(); ta.value = t.clashDraft(); }
  const send = (hold) => {
    const text = hold ? '' : ta.value.trim();
    if (!hold && !text) { ta.focus(); notify('行動が空です。書いてから出すか、「何もせず身を守る」を選んでください。', true); return; }
    ctx.seal({ text, hold, reroll: hold ? [] : [...t.rerolls] });
  };
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); send(false); } });
  const luck = ownedEffect(t.rules, pc, 'reroll').map(({ def, eff }) => ({ def, left: usesLeft(pc, def.id, eff) })).filter((x) => x.left > 0);
  const hints = [...foes.slice(0, 2).map((x) => `${nameOf(t, x.id)}に斬りかかる`), `${nameOf(t, foes[0]?.id)}のしようとしていることを止める`, 'この争いから身を引く'];
  return [
    h('div', { class: 'act-top' }, h('label', { for: 'act', class: 'act-label' }, `${nameOf(t, id)}の行動（まだ誰にも見えません）`)),
    ta,
    h('div', { class: 'filters quick' }, hints.map((x) => h('button', { type: 'button', class: 'filter', onclick: () => { ta.value = x; ta.focus(); } }, x))),
    luck.length ? h('div', { class: 'reroll-picks' }, luck.map(({ def, left }) => {
      const cb = h('input', { type: 'checkbox', id: `rr-${def.id}`, checked: t.rerolls.has(def.id) });
      cb.addEventListener('change', () => { if (cb.checked) t.rerolls.add(def.id); else t.rerolls.delete(def.id); });
      return h('label', { class: 'check', for: `rr-${def.id}` }, cb, `失敗したら「${def.name}」を使う（残り${left}回）`);
    })) : null,
    h('div', { class: 'row-actions' }, btn('伏せて出す', () => send(false), 'btn primary', !!t.busy), btn('何もせず身を守る', () => send(true), 'btn', !!t.busy), status)];
}

function openBody(t, ctx, need) {
  return h('p', { class: 'phase' }, need.waiting.includes(t.myPid) ? (t.mySealed() ? '行動を開いています…' : 'この端末には、出した行動の控えがありません。書いた端末でこの卓を開いてください。')
    : need.waiting.length ? '全員の行動が開くのを待っています…' : 'GMが全員の行動を裁定しています…');
}

/** 裁定の一覧。関わる人は、承認するか異議を出す。技能が食い違ったものは、行動した側が選ぶ。 */
function judgeBody(t, ctx, need, c) {
  const id = t.myPid;
  const asked = c.phase === 'judge' && need.waiting.includes(id);
  const left = asked ? t.objectionsLeft() : 0;
  const picking = c.phase === 'choose' && need.waiting.includes(id);
  const cards = Object.entries(c.acts).map(([pid, a]) => {
    const mayObject = asked && !!a.adj && votersOf(t.raw, pid, a).includes(id);
    const on = t.objecting.has(pid);
    const cb = mayObject ? h('input', { type: 'checkbox', id: `obj-${pid}`, checked: on, disabled: t.voting || (!on && t.objecting.size >= left) }) : null;
    cb?.addEventListener('change', () => { if (cb.checked) t.objecting.add(pid); else t.objecting.delete(pid); ctx.render(); });
    return h('li', { class: `ruling${on ? ' objecting' : ''}` },
      bubble({ who: nameOf(t, pid), pid, action: a.missing ? '（封を開かなかったので、身を守る）' : a.hold ? '（何もせず、身を守る）' : a.text }),
      a.options ? (pid === id && picking ? choices(t, pid, a) : h('p', { class: 'hint' }, '2つの裁定が食い違いました。行動した人が選びます。')) : ruled(t, pid, a.adj),
      a.again && !a.options ? h('p', { class: 'hint' }, objectionLine(t, a)) : null,
      cb ? h('label', { class: 'check', for: `obj-${pid}` }, cb, 'この裁定に異議を出す') : null);
  });
  const n = t.objecting.size;
  return [
    asked ? h('p', {}, 'サイコロは、まだ振っていません。裁定に納得できるか、確かめてください。') : null,
    h('ul', { class: 'plain rulings' }, cards),
    asked ? [
      h('div', { class: 'row-actions' }, btn(t.voting ? 'GMが、もう一度裁定しています…' : n ? `異議を${n}件出す` : 'この裁定で進める', () => t.vote([...t.objecting]), 'btn primary', t.voting || !!t.busy)),
      h('p', { class: 'hint' }, `異議を出すと、GMがもう一度、前の裁定を見ずに裁定します。修正値は2つの平均になり、やり方が食い違えば、行動した人が選びます。残り${left}回。`)] : null,
    c.phase === 'roll' ? h('p', { class: 'phase' }, need.waiting.length ? '全員の乱数の種が揃うのを待っています…' : 'サイコロを振っています…') : null,
    c.phase === 'judge' && !asked && need.waiting.length === 0 ? h('p', { class: 'phase' }, '裁定が決まりました…') : null];
}

/** 裁定の1行と、判定の前に分かる目標値。 */
function ruled(t, pid, adj) {
  if (!adj) return null;
  const f = forecast(t.rules, t.raw, pid, adj);
  return [adjLine(adj), f ? h('p', { class: 'odds' }, '目標 ', h('b', { class: 'num' }, f.effective), ' 以下', f.against ? ['　相手の守り ', h('b', { class: 'num' }, f.against)] : null) : null];
}

const choices = (t, pid, a) => h('div', { class: 'choices' },
  h('p', {}, '2つの裁定が食い違いました。どちらで進めるかを選んでください。'),
  a.options.map((adj, i) => h('div', { class: 'choice' }, ruled(t, pid, adj), btn('この裁定にする', () => t.choose(i), 'btn small primary', !!t.busy))));

const signed = (v) => (v > 0 ? `+${v}` : `${v}`);
const modOf = (adj) => (adj?.check ?? adj?.attack ?? adj?.spell ?? (adj?.kind === 'power' ? adj.power : null))?.modifier ?? 0;
/** 異議で、裁定がどう変わったか。 */
export function objectionLine(t, a) {
  const by = a.again.map((x) => nameOf(t, x.by)).join('・');
  if (a.picked !== undefined) return `${by}の異議で裁定が2つになり、行動した側が選びました。`;
  return `${by}の異議で裁定し直し、修正値を平均しました（${[a.first, ...a.again.map((x) => x.adj)].map((x) => signed(modOf(x))).join('、')} → ${signed(modOf(a.adj))}）。`;
}
