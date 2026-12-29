// 複数人の卓の、進行中の画面：一行の欄、相談、手番の案内。始まる前は room.mjs、進行そのものは table.mjs が持つ。
import { h, twoStepButton, notify } from '../dom.mjs';
import { derivedValues } from '../../engine/points.mjs';
import { partyOf, pvpHere } from '../../engine/resolve.mjs';
import { bubble } from './view.mjs';
import { joinPanel } from './room.mjs';
import { duelButton, duelHint, offerBox, clashPanel } from './clash-view.mjs';

const btn = (label, onclick, cls = 'btn small', disabled = false) => h('button', { type: 'button', class: cls, onclick, disabled }, label);
const nameOf = (pc) => pc?.name || '名前なし';

// ---------- 進行中 ----------

const list = (names) => names.join('・');

/** いま誰の番か。 */
export function turnLine(t) {
  const left = t.waiting();
  if (!left.length) return null;
  const names = (ids) => list(ids.map((id) => nameOf(t.s.pcs[id])));
  const mine = t.myPid && t.canAct(t.myPid);
  const others = left.filter((id) => id !== t.myPid);
  let text;
  if (t.inFight()) text = mine ? 'あなたの番です。' : `戦いの最中です。いまは${names([left[0]])}の番です。`;
  else if (mine) text = others.length ? `あなたの番です（この巡でまだなのは、ほかに${names(others)}）。` : 'あなたの番です。行動すると、この巡が終わります。';
  else text = `${names(left)}の行動を待っています。`;
  if (!mine && t.myPid && t.standing(t.myPid)) text += '次の行動を先に書いておけます。';
  return h('p', { class: `turn-line${mine ? ' mine' : ''}` }, text);
}

/** ほかの端末が解決しているときの表示。 */
export function othersLive(t) {
  const L = t.live ? null : t.othersWork();
  if (!L) return null;
  // 争ってよい場所では、書いた行動が仲間への攻撃かもしれない。解決するまで見せない
  const move = L.pid && !pvpHere(t.raw) ? t.pending(L.pid) : null;
  return h('article', { class: 'entry live', 'aria-live': 'polite' },
    move && L.pid ? bubble({ action: move.text, pid: L.pid, who: nameOf(t.s.pcs[L.pid]) }) : null,
    h('p', { class: 'phase' }, L.label.startsWith(`${L.by}の`) ? `${L.label}…` : `${L.label}…（${L.by}の端末）`));
}

/** 行動欄。書ける・待っている・倒れている・まだ加わっていない、で変わる。 */
export function tableInput(t, ctx, actForm) {
  const { s } = t;
  const id = t.myPid;
  const error = t.error ? h('p', { class: 'status error' }, t.error) : null;
  if (!id) {
    if (t.mySeat && t.raw.clash) return h('div', { class: 'act-box' }, h('p', { class: 'turn-line' }, '一行が対決の最中です。終わったら合流します。'));
    if (t.mySeat) return h('div', { class: 'act-box' }, h('p', { class: 'turn-line' }, t.error ? '一行に加われませんでした。' : '一行に合流しています…'), error, t.error ? h('div', { class: 'row-actions' }, btn('もう一度試す', () => t.retry(), 'btn primary')) : null);
    return h('div', { class: 'act-box end' }, joinPanel(t, ctx), error);
  }
  if (s.status === 'down') {
    return h('div', { class: 'act-box down' }, h('p', {}, '一行の全員が倒れた。'), error,
      h('div', { class: 'row-actions' }, btn('全員がHP1で目を覚ます', () => t.wake(id), 'btn primary', !!t.busy)));
  }
  if (t.raw.clash) return clashPanel(t, ctx);
  if (!t.standing(id)) {
    const dead = s.pcs[id].state.conditions.includes('dead');
    return h('div', { class: 'act-box down' }, turnLine(t),
      h('p', {}, dead ? 'あなたは命を落とした。' : 'あなたは気を失っている。仲間が癒やすか、戦いが終わって巡が変わると目を覚ます。'),
      dead && t.inFight() ? h('p', { class: 'hint' }, '敵がいなくなれば、運命をやり直せます。') : null, error,
      dead && !t.inFight() ? h('div', { class: 'row-actions' }, btn('運命をやり直す（HP1で蘇る）', () => t.wake(id), 'btn primary', !!t.busy)) : null);
  }
  const own = t.pending(id);
  if (own && !t.busy?.live) return [offerBox(t), waitingBox(t, ctx, own, error)];
  const mine = t.canAct(id);
  return actForm({
    send: ctx.submit, label: mine ? '行動する' : '行動を書いておく', note: [offerBox(t), turnLine(t), duelHint(t)],
    extra: mine ? [btn('様子を見る', () => t.pass(id), 'btn', !!t.busy), duelButton(t, ctx.declare)] : null,
  });
}

/** 自分の行動は書いてあり、まだ解決していない。 */
function waitingBox(t, ctx, move, error) {
  const failed = t.failed.get(move.id);
  const mine = t.canAct(t.myPid);
  const other = t.othersWork();
  const text = other?.pid === t.myPid ? `${other.by}の端末が、あなたの行動を解決しています…`
    : other || t.busy?.waiting ? 'ほかの行動の解決が終わるのを待っています…'
      : !mine ? '順番が来たら解決します。このページを閉じていても、ほかの参加者が進められます。'
        : !ctx.gm?.available ? 'この端末ではGMのAIを使えません。ほかの参加者が「解決を進める」を押すのを待っています。'
          : failed ? '解決できませんでした。もう一度試すか、ほかの参加者に進めてもらってください。' : '解決を始めます…';
  const busy = other?.pid === t.myPid;
  return h('div', { class: 'act-box' }, turnLine(t),
    h('div', { class: 'sent' }, h('span', { class: 'act-label' }, '書いた行動'), h('p', { class: 'you' }, move.text)),
    h('p', { class: 'hint' }, text),
    failed || error ? h('p', { class: 'status error' }, failed || t.error) : null,
    h('div', { class: 'row-actions' },
      failed && mine && ctx.gm?.available ? btn('もう一度試す', () => t.retry(), 'btn primary') : null,
      busy ? null : btn('書き直す', () => ctx.rewrite(move.text), 'btn')));
}

/** 横の欄：一行の顔ぶれと、手番の状況。 */
export function partyPanel(t, ctx) {
  const { s } = t;
  const waiting = t.waiting();
  const work = t.othersWork();
  const duel = s.status === 'active' ? t.raw.clash : null;
  const late = duel ? t.clashNeeds().waiting : [];
  const rows = partyOf(s).map(({ id, pc }) => {
    const d = derivedValues(t.rules, pc);
    const own = id === t.myPid;
    const move = s.status === 'active' ? t.pending(id) : null;
    const can = t.canAct(id);
    const cond = pc.state.conditions ?? [];
    const state = cond.includes('dead') ? ['死亡', 'bad'] : cond.includes('unconscious') ? ['気絶', 'bad']
      : s.status !== 'active' ? null : duel ? (duel.out.includes(id) ? ['身を引いた', ''] : late.includes(id) ? [{ seal: '書いている', judge: '裁定を確認中', choose: '裁定を選択中' }[duel.phase] ?? '待っている', 'warn'] : ['対決中', 'bad']) : work?.pid === id || t.live?.pid === id ? ['解決中', 'warn'] : can ? [move ? '行動を書いた' : '手番', 'warn'] : move ? ['行動を書いた', ''] : waiting.includes(id) ? ['順番待ち', ''] : ['行動済み', ''];
    const pct = Math.max(0, Math.min(100, Math.round((pc.state.hp / Math.max(1, d.hp)) * 100)));
    const free = t.myPid && can && !own && !work && !t.busy;
    return h('li', { class: `mate${can ? ' now' : ''}` },
      h('div', { class: 'mate-top' }, h('b', {}, nameOf(pc)), own ? h('span', { class: 'meta' }, 'あなた') : null, state ? h('span', { class: `pill ${state[1]}` }, state[0]) : null),
      h('div', { class: 'bar', role: 'img', 'aria-label': `HP ${pc.state.hp}/${d.hp}` }, h('span', { class: pct <= 33 ? 'over' : '', style: `width:${pct}%` })),
      free && move && ctx.gm?.available ? btn('解決を進める', () => t.resolve(id), 'btn small primary') : null,
      free && !move ? twoStepButton('手番を飛ばす', '本当に飛ばす', () => t.pass(id)) : null);
  });
  const seats = Object.entries(t.seats).filter(([, x]) => !x.left);
  const host = t.isHost();
  return h('div', { class: 'sec party' },
    h('h2', {}, '一行'),
    h('ul', { class: 'plain' }, rows),
    t.stale ? h('p', { class: 'hint' }, 'つながりが悪く、表示が古いかもしれません。') : null,
    t.mySeat || host ? h('details', { class: 'record' }, h('summary', {}, 'この卓の操作'),
      h('div', { class: 'row-actions' },
        t.mySeat && s.status !== 'ended' ? twoStepButton('一行から抜ける', '本当に抜ける', () => t.leave(t.mySeat)) : null,
        host && s.status !== 'ended' ? seats.filter(([id]) => id !== t.mySeat).map(([id, x]) => twoStepButton(`${nameOf(x.pc)}を外す`, '本当に外す', () => t.leave(id))) : null,
        host ? twoStepButton('卓を片づける', '本当に片づける（記録も消えます）', ctx.removeTable) : null),
      host && t.notHome().length ? h('p', { class: 'hint', id: 'not-home' }, `${t.notHome().join('・')}は、この冒険の持ち物・お金・記録をまだ登録票に戻していません。${s.status === 'ended' ? '本人がこの卓を開くと戻ります。それまでは、片づけないでください。' : '終わる前に片づけると、戻らなくなります。'}`) : null,
      s.status !== 'ended' ? h('p', { class: 'hint' }, '途中で抜けても、そこまでの持ち物・お金・記録は登録票に戻ります。同じキャラクターで、また加われます。') : null) : null);
}

/** 横の欄：GMを通さない、参加者どうしの相談。 */
export function talkPanel(t) {
  const items = t.talkList().slice(-40);
  const send = () => {
    const el = document.querySelector('#say');
    const text = el?.value.trim();
    if (!text) { el?.focus(); notify('相談の欄が空です。伝えたいことを書いてから送ってください。'); return; }
    el.value = '';
    t.say(text);
  };
  const input = h('input', { type: 'text', id: 'say', maxlength: 300, placeholder: 'GMには伝わらない相談', 'aria-label': '相談の発言' });
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); send(); } });
  const box = h('ul', { class: 'plain talk' }, items.map((m) => h('li', { class: m.seat === t.mySeat ? 'mine' : '' }, h('b', {}, m.who), h('span', {}, m.text))));
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  return h('div', { class: 'sec' },
    h('h3', {}, '相談'),
    items.length ? box : h('p', { class: 'hint' }, '参加者どうしの打ち合わせに使えます。GMのAIには渡りません。'),
    t.mySeat ? h('div', { class: 'say' }, input, btn('送る', send)) : null);
}
