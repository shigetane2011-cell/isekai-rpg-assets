// PC同士の対決の画面：卓の設定、対決を始めるボタン、段階ごとの欄、契約の返事、記録の結論の1行。進行は table.mjs と clash.mjs が持つ。
import { h, twoStepButton, notify } from '../dom.mjs';
import { ownedEffect, usesLeft } from '../../engine/powers.mjs';
import { pvpHere, clashIn } from '../../engine/resolve.mjs';
import { sealersOf, votersOf, forecast } from '../../engine/pvp.mjs';
import { adjLine, bubble, rollChips } from './view.mjs';
import { minus } from './outcome.mjs';
import { writeArea, moreButton, writeIn, draftOf, keepDraft, giveBack } from './actbox.mjs';
import { pvpLabel, wasLabel, modeName } from './clash.mjs';
import { awayText } from './here.mjs';

const btn = (label, onclick, cls = 'btn small', disabled = false) => h('button', { type: 'button', class: cls, onclick, disabled }, label);
const nameOf = (t, id) => t.raw.pcs[id]?.name || '名前なし';
const names = (t, ids) => ids.map((id) => nameOf(t, id)).join('と');

// ---------- 卓の設定 ----------

/** いまの決めごとの1行。もう加わっている人がいる間に変わっていれば、何から変わったかを色を付けて残す。seat は、見ている人の席。 */
export function pvpLine(t, seat) {
  const was = t.pvpWas(seat);
  return h('p', { class: `rule-line${was ? ' changed' : ''}` }, '参加者どうしの争い：', h('b', {}, pvpLabel(t.pvp())),
    was ? h('span', {}, `${seat ? `${was.by}が、あなたが加わったあとに` : '仲間が加わったあとに、'}「${wasLabel(was, t.pvp())}」から変えました。`) : null);
}

/** 控室の「決めごと」：参加者どうしで争えるかを、卓を立てた人が決める。ほかの人には、決まった内容だけを見せる。 */
export function pvpPanel(t) {
  const p = t.pvp();
  const own = t.raw.scenario.pvp ?? {};
  if (!t.isHost()) return [pvpLine(t, t.mySeat), p.mode === 'off' ? null : h('p', { class: 'hint' }, HOW)];
  const modes = ['off', ...(own.zones?.length ? ['zones'] : []), 'always'];
  const sel = h('select', { id: 'pvp-mode', disabled: !!t.busy }, modes.map((m) => h('option', { value: m, selected: p.mode === m }, `${modeName(m)}${m === (own.mode ?? 'off') ? '（シナリオの指定）' : ''}`)));
  const soft = h('input', { type: 'checkbox', id: 'pvp-soft', checked: p.nonLethal, disabled: !!t.busy });
  const save = () => t.setPvp({ mode: sel.value, zones: own.zones ?? [], nonLethal: soft.checked });
  sel.addEventListener('change', save);
  soft.addEventListener('change', save);
  return [
    h('div', { class: 'field' }, h('label', { for: 'pvp-mode' }, '参加者どうしの争い'), sel),
    p.mode === 'off' ? h('p', { class: 'hint' }, 'ほかの参加者に手を出す行動は、できないことになります。') : [
      h('label', { class: 'check', for: 'pvp-soft' }, soft, '殺さない（倒されても、気絶で止まる）'),
      h('p', { class: 'hint' }, HOW)],
    h('p', { class: 'hint' }, '冒険が始まると、変えられません。')];
}
const HOW = '争うときは「対決」になります。全員が行動を伏せて書き、同時に明かすので、後出しはできません。GMの裁定には、サイコロを振る前に異議を出せます。';

// ---------- 始める ----------

/** 争ってよい場所で、自分の番のときに出すボタン。 */
export function duelButton(t, declare) {
  return t.whyNoClash() ? null : twoStepButton('対決を始める', '本当に始める（全員が行動を伏せて書きます）', declare, 'btn', !!t.busy);
}
/** 争える場所に初めて来たときの案内。1度行動したら、もう出さない。 */
const HINTED = 'isekai-trpg.duel-hint';
let hinted = false;
try { hinted = !!localStorage.getItem(HINTED); } catch { /* 覚えられなければ、開くたびに1度出るだけ */ }
export function duelHint(t) {
  return !hinted && pvpHere(t.raw) && !t.whyNoClash()
    ? h('p', { class: 'hint duel-hint' }, 'ここでは、ほかの参加者に手を出せます。そのときは、行動を書く前に「対決を始める」を押してください。') : null;
}
export function duelHinted(t) {
  if (hinted || !pvpHere(t.raw)) return;
  hinted = true;
  try { localStorage.setItem(HINTED, '1'); } catch { /* 同上 */ }
}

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
const END = 'だれも手を出さない巡があれば終わります。「身を引く」が成功すれば、先に抜けられます。';

/** 待っている相手の名前。1人なら、離れているかどうかも添える。 */
export const waitText = (t, ids) => `${names(t, ids)}を待っています${ids.length === 1 && t.hereOf(ids[0])?.on === 'away' ? `（${awayText(t.hereOf(ids[0]))}）` : ''}。`;

/** 対決の間の、いまの状況。text＝いまどうなっているか、more＝自分がすること、mine＝自分の返事を待っているか。 */
export function clashNow(t) {
  const c = t.raw.clash;
  const id = t.myPid;
  const { waiting } = t.clashNeeds();
  const mine = waiting.includes(id);
  const others = waiting.filter((x) => x !== id);
  if (t.voting) return { text: 'GMが、もう一度裁定しています…' };
  if (t.busy) return { text: t.busy.waiting ? 'ほかの端末の処理が終わるのを待っています…' : `${t.busy.label}…` };
  const work = t.othersWork();
  if (work) return { text: `${work.label}…` };
  if (mine) {
    if (c.phase === 'seal') return { text: 'あなたの番です。', more: '行動を書いて、伏せて出してください。', mine };
    if (c.phase === 'judge') return { text: 'あなたの番です。', more: '裁定を確かめてください。サイコロは、まだ振っていません。', mine };
    if (c.phase === 'choose') return { text: 'あなたの番です。', more: 'どちらの裁定で進めるかを選んでください。', mine };
    return { text: t.mySealed() ? '行動を開いています…' : 'この端末には、出した行動の控えがありません。書いた端末でこの卓を開いてください。' };
  }
  if (others.length) {
    const done = { seal: t.hasSealed(id) ? '行動は出しました。' : '', judge: '返事は済みました。' }[c.phase] ?? '';
    return { text: `${votersIn(t).includes(id) || c.phase === 'seal' ? done : ''}${waitText(t, others)}` };
  }
  return { text: { seal: '全員が出しました。まもなく開きます…', open: 'GMが全員の行動を裁定しています…', judge: '裁定が決まりました…', choose: '裁定が決まりました…', roll: 'サイコロを振っています…' }[c.phase] };
}
/** 裁定の返事を求められた人。 */
export const votersIn = (t) => Object.entries(t.raw.clash.acts ?? {}).flatMap(([pid, a]) => votersOf(t.raw, pid, a));

/** 対決の欄。head は、いまの状況と相談への切り替え（party.mjs）。 */
export function clashPanel(t, ctx, head) {
  const c = t.raw.clash;
  const need = t.clashNeeds();
  const id = t.myPid;
  const step = c.phase === 'choose' ? 'judge' : c.phase;
  const busy = t.busy?.live;
  const body = busy ? null : { seal: sealBody, judge: judgeBody, choose: judgeBody, roll: judgeBody }[c.phase]?.(t, ctx, need, c);
  const work = t.othersWork();
  const idle = !need.waiting.length && !t.busy && !work;
  const others = need.waiting.filter((x) => x !== id);
  const mayskip = others.length && !t.busy && !work && t.canSkip() && !need.waiting.includes(id) && (!need.ai || ctx.gm?.available);
  // 書く番なら、前の巡の結果を読み終えるまでは、ふだんの行動の欄と同じように1行に畳む（actbox.mjs）
  const writing = !busy && c.phase === 'seal' && need.waiting.includes(id);
  return h('div', { class: `act-box clash ${c.phase}${writing ? ' writing' : ''}`, 'data-error': t.error ? '' : null },
    writing ? moreButton() : null,
    head,
    h('div', { class: 'clash-head' }, h('b', {}, `対決　第${c.turn}巡`), ctx.chip,
      h('ol', { class: 'steps-line' }, STEPS.map(([k, label]) => h('li', { class: k === step ? 'now' : '', 'aria-current': k === step ? 'step' : null }, label)))),
    h('p', { class: 'hint clash-rule' }, END),
    body,
    idle && need.ai && !ctx.gm?.available ? h('p', { class: 'hint' }, 'GMのAIを使える人の端末が、続きを進めます。') : null,
    t.error ? h('p', { class: 'status error' }, t.error) : null,
    t.error || mayskip ? h('div', { class: 'row-actions' },
      t.error ? btn('もう一度試す', () => t.retry(), 'btn small primary') : null,
      mayskip ? twoStepButton(c.phase === 'seal' ? '待たずに締め切る' : `${names(t, others)}を待たずに進める`, SKIP[c.phase], () => t.skip(), 'btn small') : null) : null);
}
const SKIP = {
  seal: '本当に締め切る（書いていない人は身を守るだけになります）', open: '本当に進める（開いていない人は身を守るだけになります）',
  judge: '本当に進める（返事のない人は、承認したことになります）', choose: '本当に進める（最初の案になります）', roll: '本当に進める',
};

function sealBody(t, ctx, need, c) {
  const id = t.myPid;
  const inIt = sealersOf(t.rules, t.raw);
  // だれが出し終えたか。まだの人は、書いているのか、画面の前にいないのかも見せる
  const stateOf = (x) => { const on = t.hereOf(x); return t.hasSealed(x) ? '出した' : x === id ? 'まだ' : on?.on === 'typing' ? '書いています' : on?.on === 'away' ? awayText(on) : 'まだ'; };
  const status = h('ul', { class: 'sealed-by' }, inIt.map((x) => h('li', { class: `pill ${t.hasSealed(x) ? 'good' : t.hereOf(x)?.on === 'typing' && x !== id ? 'warn' : ''}` }, `${nameOf(t, x)}：${stateOf(x)}`)));
  if (!inIt.includes(id)) return [h('p', {}, 'あなたは、この争いに加わっていない。'), status];
  if (t.hasSealed(id)) {
    const open = t.mySealed();
    return [
      h('div', { class: 'sent' }, h('span', { class: 'act-label' }, '伏せて出した行動'),
        h('p', { class: 'you' }, open ? (open.hold ? '何もせず、身を守る' : open.text) : 'この端末には、出した行動の控えがありません。書いた端末で開くか、書き直して出し直してください。')),
      h('div', { class: 'row-actions' }, btn('書き直す', () => ctx.rewrite(open?.text ?? '', () => t.unseal()), 'btn small', !!t.busy), status)];
  }
  const pc = t.raw.pcs[id];
  const foes = clashIn(t.raw).filter((x) => x.id !== id);
  if (t.rerollsFor !== c.no) Object.assign(t, { rerollsFor: c.no, rerolls: new Set() });
  const aside = t.setAside();
  if (aside && draftOf(t.sid).aside !== aside.id) { giveBack(t.sid, aside.text); keepDraft(t.sid, { aside: aside.id }); }
  const ta = writeArea(t.sid, `例：${nameOf(t, foes[0]?.id)}の手首を狙って、武器を払う`, () => send(false), 3);
  const send = (hold) => {
    const text = hold ? '' : ta.value.trim();
    if (!hold && !text) { ta.focus(); notify('行動が空です。書いてから出すか、「身を守るだけ」を選んでください。', true); return; }
    ctx.seal({ text, hold, reroll: hold ? [] : [...t.rerolls] });
  };
  // 書いた文があれば、そのやり方で身を引く
  const quit = () => {
    const text = ta.value.trim().replace(/[。\s]+$/, '').slice(0, 570);
    ctx.seal({ text: `${text ? `${text}。そのすきに、` : ''}この争いから身を引く`, hold: false, reroll: [...t.rerolls] });
  };
  const luck = ownedEffect(t.rules, pc, 'reroll').map(({ def, eff }) => ({ def, left: usesLeft(pc, def.id, eff) })).filter((x) => x.left > 0);
  const hints = [...foes.slice(0, 2).map((x) => [`${nameOf(t, x.id)}に斬りかかる`]), ...(foes[0] ? [[`${nameOf(t, foes[0].id)}を止める`, `${nameOf(t, foes[0].id)}のしようとしていることを止める`]] : [])];
  return [
    h('div', { class: 'act-top' }, h('label', { for: 'act', class: 'act-label' }, `${nameOf(t, id)}の行動（まだ誰にも見えません）`)),
    ta,
    h('div', { class: 'filters quick' }, hints.map(([label, text = label]) => h('button', { type: 'button', class: 'filter', onclick: () => writeIn(t.sid, text) }, label))),
    luck.length ? h('div', { class: 'reroll-picks' }, luck.map(({ def, left }) => {
      const cb = h('input', { type: 'checkbox', id: `rr-${def.id}`, checked: t.rerolls.has(def.id) });
      cb.addEventListener('change', () => { if (cb.checked) t.rerolls.add(def.id); else t.rerolls.delete(def.id); });
      return h('label', { class: 'check', for: `rr-${def.id}` }, cb, `失敗したら「${def.name}」を使う（残り${left}回）`);
    })) : null,
    h('div', { class: 'row-actions send' }, btn('伏せて出す', () => send(false), 'btn primary', !!t.busy),
      twoStepButton('身を引く', '本当に身を引く（判定があります）', quit, 'btn', !!t.busy),
      btn('身を守るだけ', () => send(true), 'btn', !!t.busy)),
    status];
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
      objected(t, c, pid),
      a.again && !a.options ? h('p', { class: 'hint' }, objectionLine(t, a)) : null,
      cb ? h('label', { class: 'check', for: `obj-${pid}` }, cb, 'この裁定に異議を出す') : null);
  });
  const n = t.objecting.size;
  return [
    h('ul', { class: 'plain rulings' }, cards),
    asked ? [
      h('div', { class: 'row-actions' }, btn(t.voting ? 'GMが、もう一度裁定しています…' : n ? `異議を${n}件出す` : 'この裁定で進める', () => t.vote([...t.objecting]), 'btn primary', t.voting || !!t.busy)),
      h('p', { class: 'hint' }, `異議を出すと、GMがもう一度、前の裁定を見ずに裁定します。修正値は2つの平均になり、やり方が食い違えば、行動した人が選びます。残り${left}回。`)] : null];
}

/** この裁定に、だれが異議を出したか。出した人の画面にも、相手の画面にも残す。 */
function objected(t, c, pid) {
  const list = c.phase === 'judge' ? t.objectorsOf(pid) : [];
  if (!list.length) return null;
  const who = list.map((x) => (x.id === t.myPid ? 'あなた' : nameOf(t, x.id))).join('と');
  return h('p', { class: 'objected' }, `${who}が異議を出しました。${list.every((x) => x.done) ? '' : 'GMが裁定し直しています…'}`);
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

// ---------- 記録：だれが、だれに、何をして、どうなったか ----------

const OLD_OUTCOME = { 成功: 'success', 失敗: 'failure', 命中: 'hit', 外れ: 'miss', 大失敗: 'fumble', 防がれた: 'defended', 抵抗された: 'resisted', 衝動に負けた: 'urge' };
/** 結果の要点。これを残していない前の記録は、判定の記録の文から成否だけを読む。 */
const gistOf = (p) => p.gist ?? { outcome: OLD_OUTCOME[/^結果: ([^ ]+)/.exec(p.resultText ?? '')?.[1]] ?? null, main: -1, foe: -1, hp: [], downs: [], notes: [] };
const foeOf = (adj) => adj?.attack?.target ?? adj?.check?.opponent?.npc ?? adj?.spell?.target ?? adj?.power?.target ?? adj?.power?.targets?.[0] ?? null;
const evenly = (p, g) => p.rolls[g.main]?.success && p.rolls[g.foe]?.success && p.rolls[g.main].margin === p.rolls[g.foe].margin;

/** サイコロ。競い合った2つは1つの枠に並べ、どちらが勝ったかを書く。 */
export function clashRolls(p) {
  const g = gistOf(p);
  const [a, b] = [p.rolls[g.main], p.rolls[g.foe]];
  if (!a || !b) return rollChips(p.rolls);
  const hit = ['success', 'hit'].includes(g.outcome);
  const [x, y] = p.adj?.attack ? (hit ? ['命中', '防げず'] : ['防がれた', '防いだ']) : !a.success && !b.success ? ['失敗', '失敗'] : evenly(p, g) ? ['互角', '互角'] : hit ? ['勝ち', '負け'] : ['負け', '勝ち'];
  const won = !a.success && !b.success ? [false, false] : [hit, !hit];
  const rest = (from, to) => { const list = p.rolls.slice(from, to).filter((r) => r !== a && r !== b); return list.length ? rollChips(list) : null; };
  return [rest(0, g.main), h('div', { class: 'versus' }, rollChips([{ ...a, out: x, won: won[0], critical: null }, { ...b, out: y, won: won[1], critical: null }])), rest(g.main)];
}

/** 結論の1行と、HPの動き。view は { s, rules }。 */
export function clashGist(p, { s, rules }) {
  const g = gistOf(p);
  const name = (id) => s.pcs?.[id]?.name || s.scenario.npcs.find((n) => n.id === id)?.name || '相手';
  const text = p.silent ? '' : gistText(p, g, name, { s, rules });
  const marks = [
    ...g.hp.map((x) => h('span', { class: `pill ${x.to < x.from ? 'bad' : 'good'}` }, `${name(x.pid)} HP ${minus(x.from)}→${minus(x.to)}`)),
    ...g.downs.map((x) => h('span', { class: 'pill bad' }, `${name(x.pid)}は${x.dead ? '命を落とした' : '気を失った'}`))];
  return text || marks.length ? h('p', { class: 'clash-gist' }, text ? h('b', {}, `${text}。`) : null, marks) : null;
}

function gistText(p, g, name, { s, rules }) {
  const { who, adj } = p;
  if (p.missing || p.hold) return ''; // 吹き出しに、身を守ったと書いてある
  if (['refuse', 'ooc'].includes(adj?.kind)) return `${who}の行動はできないことだったので、身を守るだけになった`;
  if (p.void) return `${who}の行動は起きなかった（${p.void}）`;
  if (g.outcome === 'urge') return `${who}は、しようとしたことができなかった`;
  const foe = foeOf(adj) && name(foeOf(adj));
  const won = ['success', 'hit'].includes(g.outcome);
  if (adj?.attack) {
    const weapon = rules.equipment.get(adj.attack.weapon)?.name ?? '攻撃';
    const scratch = p.gist && !g.rewound && s.pcs[adj.attack.target] && !g.hp.length ? 'が、傷は負わせられなかった' : ''; // 防具に止められた
    return won ? `${who}の${weapon}が${foe}に当たった${scratch}` : g.outcome === 'defended' ? `${foe}は${who}の${weapon}を防いだ` : `${who}の${weapon}は${foe}に当たらなかった`;
  }
  if (adj?.kind === 'power') {
    const power = `「${rules.reincarnation.get(adj.power.id)?.name}」`;
    return g.outcome === 'resisted' ? `${foe}は${who}の${power}をはねのけた` : !won ? `${who}の${power}はうまくいかなかった` : foe ? `${who}の${power}が${foe}に効いた` : `${who}は${power}を使った`;
  }
  if (adj?.spell) return g.outcome === 'resisted' ? `${foe}は${who}の魔法をはねのけた` : !won ? `${who}の魔法はうまくいかなかった` : foe ? `${who}の魔法が${foe}に効いた` : `${who}の魔法はうまくいった`;
  if (adj?.kind === 'contest' && foe) {
    const even = evenly(p, g) ? '互角で、' : '';
    const said = g.notes.find((x) => /奪った$|もう取れるところになかった$|しようとしていたことを止めた$/.test(x)); // 何を奪ったか・止めたかは、解決した側の文を使う
    const [win, lose] = {
      take: [said ?? `${who}は${foe}から奪い取った`, `${who}は${foe}から何も奪えなかった`],
      stop: [said ?? `${who}は${foe}の体勢を崩した`, `${who}は${foe}を止められなかった`],
      hinder: [`${who}は${foe}の体勢を崩した`, `${who}は${foe}の体勢を崩せなかった`],
      escape: [`${who}は、この対決から身を引いた`, `${who}は身を引けず、まだ対決の中にいる`],
    }[adj.check.aim] ?? [`${who}が${foe}に競り勝った`, `${who}は${foe}に競り勝てなかった`];
    return won ? win : `${even}${lose}`;
  }
  return won ? `${who}の行動はうまくいった` : `${who}の行動はうまくいかなかった`;
}
