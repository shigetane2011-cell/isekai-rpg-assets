// 複数人の卓の、進行中の画面：一行の欄、いまの状況の1行、相談、行動の欄。始まる前は room.mjs、進行そのものは table.mjs が持つ。
import { h, twoStepButton, notify, inView, askChoice } from '../dom.mjs';
import { derivedValues } from '../../engine/points.mjs';
import { partyOf, exitsOf } from '../../engine/resolve.mjs';
import { reachable } from '../../engine/steps.mjs';
import { bubble, actBody, clashBody } from './view.mjs';
import { minus } from './outcome.mjs';
import { draftOf, selfChip, closingCard } from './actbox.mjs';
import { joinPanel } from './room.mjs';
import { awayText } from './here.mjs';
import { duelButton, duelHint, offerBox, clashPanel, clashNow, votersIn, waitText } from './clash-view.mjs';

const btn = (label, onclick, cls = 'btn small', disabled = false) => h('button', { type: 'button', class: cls, onclick, disabled }, label);
const nameOf = (pc) => pc?.name || '名前なし';
const list = (names) => names.join('と');

// ---------- 卓ごとの、画面だけの覚え ----------

const SEEN = 'isekai-trpg.talk-seen'; // 相談をどこまで読んだか { 卓: { 席: 最後に読んだ発言の時刻 } }
const readSeen = () => { try { return JSON.parse(localStorage.getItem(SEEN)) ?? {}; } catch { return {}; } };

/** tab＝行動と相談のどちらを書くか　open＝番でないときに行動の欄を開いているか　news＝まだ見せていない出来事 { list: 記録の列, text: 知らせの文, el(): 最初の1件の要素 } */
export const uiOf = (t) => (t.ui ??= { tab: 'act', open: false, news: null, seen: readSeen()[t.sid] ?? {} });

const unread = (t) => (t.mySeat ? t.talkList().filter((m) => m.seat !== t.mySeat && m.at > (uiOf(t).seen[m.seat] ?? '')) : []);
function markSeen(t) {
  if (!unread(t).length) return;
  const { seen } = uiOf(t);
  for (const m of t.talkList()) seen[m.seat] = m.at;
  try { localStorage.setItem(SEEN, JSON.stringify(Object.fromEntries([...Object.entries(readSeen()).filter(([sid]) => sid !== t.sid), [t.sid, seen]].slice(-20)))); } catch { /* 覚えられなければ、次に開いたときに未読に戻るだけ */ }
}

/** 卓を開いている間、見ているか離れているかを知らせ、画面が動くたびに知らせの札を置き直す。返した関数で止める。 */
export function watchPage(t) {
  const look = () => t.here.tell(document.hidden ? 'away' : 'open');
  const quit = () => t.here.tell('away');
  const move = () => placeNews(t);
  document.addEventListener('visibilitychange', look);
  window.addEventListener('pagehide', quit);
  window.addEventListener('scroll', move, { passive: true });
  look();
  return () => {
    document.removeEventListener('visibilitychange', look);
    window.removeEventListener('pagehide', quit);
    window.removeEventListener('scroll', move);
  };
}

// ---------- いまの状況 ----------

/** いまの状況。text＝いまどうなっているか、more＝自分にできること、mine＝自分の番か。 */
export function nowOf(t) {
  const { s } = t;
  if (s?.status !== 'active') return null;
  const id = t.myPid;
  if (t.raw.clash && id) return clashNow(t);
  const nameBy = (x) => nameOf(s.pcs[x]);
  const own = id ? t.pending(id) : null;
  const mine = !!id && t.canAct(id);
  if (t.live) return { text: t.live.pid === id ? 'GMが、あなたの行動を裁いています…' : `この端末で、${nameBy(t.live.pid)}の行動を解決しています…` };
  if (t.busy) return { text: t.busy.waiting ? 'ほかの端末の処理が終わるのを待っています…' : `${t.busy.label}…` };
  const work = t.othersWork();
  if (work) {
    const text = work.pid ? `GMが、${work.pid === id ? 'あなた' : nameBy(work.pid)}の行動${work.shown ? 'の結果を書いて' : 'を裁いて'}います…` : `${work.label}…`;
    return { text, more: own && work.pid !== id ? 'あなたの行動は出してあります。' : mine && !own ? 'そのあいだに、あなたの行動も書けます。' : '', mine: mine && !own };
  }
  if (own && t.failed.has(own.id)) return { text: 'あなたの行動を解決できませんでした。', mine: true };
  if (own && mine) return { text: 'あなたの行動は出しました。' };
  const left = t.waiting();
  const others = left.filter((x) => x !== id);
  if (mine) {
    const last = t.shown.findLast((e) => e.pid === id);
    const skipped = last?.type === 'pass' && last.by ? `前の番は、${nameBy(last.by)}が先へ進めました。` : ''; // いない間に飛ばされた
    return { mine, text: 'あなたの番です。', more: skipped || (t.inFight() ? '' : others.length ? `${list(others.map(nameBy))}もまだです。どちらが先でもかまいません。` : partyOf(s).length > 1 ? 'あなたが行動すると、次へ進みます。' : '') };
  }
  if (!others.length) return null;
  const next = t.inFight() ? others.slice(0, 1) : others;
  const ready = next.filter((x) => t.pending(x));
  const typing = next.filter((x) => t.hereOf(x)?.on === 'typing');
  const text = ready.length === next.length ? `${list(ready.map(nameBy))}の行動は、もう書いてあります。` : typing.length ? `${list(typing.map(nameBy))}が書いています。` : waitText(t, next.filter((x) => !ready.includes(x)));
  return { text: `${own ? 'あなたの行動は出しました。' : ''}${text}`, more: '' };
}

/** ほかの端末が解決しているときの表示。サイコロまで済むと、描写より先に、行動の文と結果が届く（shown）。書いた行動は、仲間に隠したいことや仲間への攻撃かもしれないので、それまでは見せない。 */
export function othersLive(t) {
  const L = t.live ? null : t.othersWork();
  if (!L) return null;
  const x = L.shown;
  return h('article', { class: `entry live${x?.clash ? ' clash' : ''}`, 'aria-live': 'polite' },
    x ? (x.clash ? clashBody(x) : [bubble({ ...x, pid: L.pid, who: nameOf(t.s.pcs[L.pid]) }), actBody(x)]) : null,
    h('p', { class: 'phase' }, x ? 'GMが結果を描写しています…' : L.label.startsWith(`${L.by}の`) ? `${L.label}…` : `${L.label}…（${L.by}の端末）`));
}

// ---------- 行動の欄 ----------

/** 行動の欄。書ける・待っている・倒れている・まだ加わっていない、で変わる。 */
export function tableInput(t, ctx, actForm) {
  const { s } = t;
  const id = t.myPid;
  const ui = uiOf(t);
  const error = t.error ? h('p', { class: 'status error' }, t.error) : null;
  const box = (cls, line, ...body) => withTalk(t, ctx, h('div', { class: `act-box ${cls}` }, boxHead(t, ctx, line), ...body));
  if (!id) {
    if (!t.mySeat) return t.leftPid ? h('div', { class: 'act-box end' }, joinPanel(t, ctx)) : t.loading ? null : peekBar(t); // 席を読み終えるまでは、加わっているかが分からない
    if (t.raw.clash) return box('', { text: '一行が対決の最中です。終わったら合流します。' });
    return box('', { text: t.error ? '一行に加われませんでした。' : '一行に合流しています…' }, error, t.error ? h('div', { class: 'row-actions' }, btn('もう一度試す', () => t.retry(), 'btn primary')) : null);
  }
  if (s.status === 'down') {
    return box('down', { text: '一行の全員が倒れた。' }, error,
      h('div', { class: 'row-actions' }, btn('全員がHP1で目を覚ます', () => t.wake(id), 'btn primary', !!t.busy), ctx.endButton('down')));
  }
  const now = nowOf(t);
  if (t.raw.clash) return withTalk(t, ctx, clashPanel(t, { ...ctx, chip: chipOf(t, ctx) }, boxHead(t, ctx, now)));
  if (!t.standing(id)) {
    const dead = s.pcs[id].state.conditions.includes('dead');
    return box('down', now,
      h('p', {}, dead ? 'あなたは命を落とした。' : 'あなたは気を失っている。仲間が癒やすか、戦いが終わって巡が変わると目を覚ます。'),
      dead && t.inFight() ? h('p', { class: 'hint' }, '敵がいなくなれば、運命をやり直せます。') : null, error,
      dead && !t.inFight() ? h('div', { class: 'row-actions' }, btn('運命をやり直す（HP1で蘇る）', () => t.wake(id), 'btn primary', !!t.busy)) : null);
  }
  const own = t.pending(id);
  if (own && !t.busy?.live) return [offerBox(t), ending(t), withTalk(t, ctx, waitingBox(t, ctx, own, now))];
  const mine = t.canAct(id);
  const form = actForm({
    send: ctx.submit, label: mine ? '行動する' : '行動を書いておく', note: [boxHead(t, ctx, now), offerBox(t), ending(t), duelHint(t)],
    extra: mine ? [btn('様子を見る', () => ctx.pass(id), 'btn', !!t.busy), duelButton(t, ctx.declare)] : null,
  });
  // 番でない間は1行だけにして、話を読む場所を広く取る。書きかけがあれば閉じない
  if (!mine && !t.busy && !t.error && !ui.open && !draftOf(t.sid).text.trim()) {
    form.classList.add('shut');
    form.append(btn('次の行動を先に書いておく', () => { ui.open = true; ctx.render(); document.querySelector('#act')?.focus(); }, 'btn small act-open'));
  }
  return withTalk(t, ctx, form);
}

const ending = (t) => closingCard(t.s, { take: () => t.finish(), pass: () => t.goOnward(), busy: !!t.busy });
const chipOf = (t, ctx) => selfChip(t.rules, t.s.pc, ctx.openSelf);

/** 欄の頭：いまの状況の1行、行動・相談の切り替え、止まっている人の番を進めるボタン。 */
function boxHead(t, ctx, now) {
  const ui = uiOf(t);
  const fresh = unread(t);
  const turn = (tab) => () => {
    ui.tab = tab;
    if (tab === 'talk') markSeen(t);
    ctx.render();
    document.querySelector(tab === 'talk' ? '#say' : '#act')?.focus({ preventScroll: true });
  };
  const tab = (key, ...label) => h('button', { type: 'button', id: `tab-${key}`, class: 'box-tab', 'aria-pressed': ui.tab === key ? 'true' : 'false', onclick: turn(key) }, ...label);
  const last = ui.tab === 'talk' ? null : fresh.at(-1);
  return h('div', { class: 'box-head' },
    h('p', { class: `turn-line${now?.mine ? ' mine' : ''}` }, now?.text),
    now?.more ? h('p', { class: 'turn-more' }, now.more) : null,
    t.mySeat ? h('div', { class: 'box-tabs', role: 'group', 'aria-label': '書く欄の切り替え' }, tab('act', '行動'), tab('talk', '相談', fresh.length && ui.tab !== 'talk' ? h('span', { class: 'unread num', 'aria-label': `未読${fresh.length}件` }, fresh.length) : null)) : null,
    last ? h('button', { type: 'button', class: 'talk-new', onclick: turn('talk') }, h('b', {}, `${last.who}：`), last.text) : null,
    mateOps(t, ctx));
}

/** 行動の欄に、相談の欄を重ねる。どちらに切り替えても、もう一方の書きかけは残る。HPの札は、どの場面でも欄の上の方に置く。 */
function withTalk(t, ctx, box) {
  if (!t.mySeat) return box;
  const talking = uiOf(t).tab === 'talk';
  if (talking) { markSeen(t); box.classList.add('talking'); }
  const chip = box.querySelector('#btn-self');
  if (t.myPid && (talking || !chip)) box.querySelector('.box-tabs').before(chip ?? chipOf(t, ctx));
  box.append(h('div', { class: 'talk-box' }, talkList(t), sayRow(t)));
  box.addEventListener('input', (ev) => { if (ev.target.id === 'act') t.here.tell(ev.target.value.trim() ? 'typing' : 'open'); });
  return box;
}

/** ほかの人の番を先へ進めるボタン。離れている人の番を飛ばす、書いてある行動を代わりに解決する。 */
const opsOf = (t, ctx, id) => [
  t.mayTake(id) ? btn('解決を進める', () => ctx.resolve(id)) : null,
  t.maySkip(id) ? twoStepButton('手番を飛ばす', '本当に飛ばす', () => ctx.pass(id)) : null].filter(Boolean);
/** 狭い画面で、一行の欄まで送らなくても押せるように、行動の欄の頭にも1行で置く。 */
function mateOps(t, ctx) {
  if (!t.myPid || t.busy || t.othersWork()) return null;
  return partyOf(t.s).filter(({ id }) => id !== t.myPid).map(({ id, pc }) => {
    const ops = opsOf(t, ctx, id);
    return ops.length ? h('div', { class: 'mate-ops' }, h('span', {}, `${nameOf(pc)}の${t.mayTake(id) ? '行動' : '番'}が止まっています`), ops) : null;
  });
}

// ---------- 一行の全員が移る行動 ----------

const GOING = '(?:行|向か|入|戻|引き返|進|移|帰|出|上が|上る|登|下り|降り|渡|急|歩|走)(?!.{0,2}(?:ず|ない|なく))';
const plainWord = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 書いた行動が、ここから出る移動なら、その行き先の文。送る前に分かるのは、候補の文と「森へ行く」のような言い方だけ。行ったことのある場所なら、途中の場所を通って戻るときも見つける。 */
export function exitIn(s, text, log = []) {
  const been = new Set([s.scenario.start.locationId, ...log.flatMap((e) => [...(e.via ?? []), e.location])]);
  const back = reachable(s).filter((x) => x.path.length > 1 && been.has(x.id)).map((x) => s.scenario.locations.find((l) => l.id === x.path.at(-2)).exits.find((e) => e.to === x.id));
  return [...exitsOf(s).filter((x) => x.open), ...back].find(({ label }) => {
    const word = /([^のをてにへ、（）]+)(?:へ|に|まで|を)[^のをてにへ、（）]*(?:（[^）]*）)?$/.exec(label)?.[1]; // 「道標を辿って遺跡へ」なら「遺跡」
    return text.includes(label) || (word && !/(?:^|[ぁ-ん])(?:ほう|方|中|外|先|奥)$/.test(word) && new RegExp(`${plainWord(word)}(?:へ|に|まで|を)(?:$|[。！!]|[^。、]{0,4}${GOING})`).test(text));
  })?.label ?? null;
}
/** 移動は、1人が決めても一行の全員が移る。2人以上なら、送る前に1度確かめる。送ってよければ true。 */
export async function mayMove(t, ctx, text) {
  const mates = partyOf(t.s).filter((x) => x.id !== t.myPid);
  const to = mates.length ? exitIn(t.s, text, t.log) : null;
  if (!to) return true;
  const names = (xs) => list(xs.map((x) => nameOf(x.pc)));
  const idle = mates.filter((x) => t.canAct(x.id) && !t.pending(x.id));
  const pick = await askChoice({
    title: 'みんなで移ります。よいですか',
    body: [`「${to}」と、${names(mates)}も一緒に移ります。`, idle.length ? `${names(idle)}は、ここでまだ行動していません。` : null].filter(Boolean),
    options: [{ id: 'go', label: 'みんなで行く', primary: true }, { id: 'talk', label: '先に相談する' }],
  });
  if (pick === 'talk') { uiOf(t).tab = 'talk'; ctx.render(); document.querySelector('#say')?.focus({ preventScroll: true }); }
  return pick === 'go';
}

/** 自分の行動は書いてあり、まだ解決していない。 */
function waitingBox(t, ctx, move, now) {
  const failed = t.failed.get(move.id);
  const mine = t.canAct(t.myPid);
  const work = t.othersWork();
  const text = work || t.busy ? null : !mine ? '順番が来たら解決します。このページを閉じていても、ほかの参加者が進められます。'
    : !ctx.gm?.available ? 'この端末ではGMのAIを使えません。ほかの参加者が「解決を進める」を押すと進みます。'
      : failed ? 'もう一度試すか、ほかの参加者に進めてもらってください。' : '解決を始めます…';
  return h('div', { class: 'act-box sent-box' }, boxHead(t, ctx, now),
    h('div', { class: 'sent' }, h('div', { class: 'act-top' }, h('span', { class: 'act-label' }, '出した行動'), chipOf(t, ctx)), h('p', { class: 'you' }, move.text)),
    text ? h('p', { class: 'hint' }, text) : null,
    failed || t.error ? h('p', { class: 'status error' }, failed || t.error) : null,
    h('div', { class: 'row-actions' },
      failed && mine && ctx.gm?.available ? btn('もう一度試す', () => t.retry(), 'btn primary') : null,
      work?.pid === t.myPid ? null : btn('書き直す', () => ctx.rewrite(move.text), 'btn')));
}

// ---------- 記録の前に置くもの ----------

/** 読んでいる間に起きたことの知らせと、進行中の卓に席のない人が開いたときの、加わる欄。 */
export function tableTop(t, ctx) {
  const join = !t.loading && !t.mySeat && !t.leftPid && t.s.status !== 'ended';
  return [newsPill(t, ctx), join ? h('div', { class: 'join-top' }, joinPanel(t, ctx), h('p', { class: 'hint' }, 'このあとに、これまでの話が続きます。読んでから決めてもかまいません。')) : null];
}
function peekBar(t) {
  const empty = (t.raw.scenario.players?.max ?? 4) - Object.values(t.seats).filter((x) => !x.left).length;
  return h('div', { class: 'act-box peek' }, h('p', { class: 'turn-line' }, empty > 0 ? 'まだ加わっていません。' : '満席なので、読むことだけができます。'),
    empty > 0 ? btn('この卓に加わる', () => document.querySelector('.join-top')?.scrollIntoView({ block: 'start', behavior: 'instant' }), 'btn') : null);
}

/** 増えた出来事の言い方。 */
export function newsText(entries) {
  const acts = entries.filter((e) => e.who && ['action', 'ooc', 'refuse', 'pass'].includes(e.type));
  const who = list([...new Set(acts.map((e) => e.who))]);
  const clash = entries.findLast((e) => e.type === 'clash');
  const duel = entries.findLast((e) => e.duel)?.duel;
  const text = entries.some((e) => e.type === 'ending') ? '冒険が終わりました' : clash ? `対決の第${clash.turn}巡が終わりました` : duel ? `${duel}が対決を始めました` : acts.length < entries.length ? '新しい出来事があります'
    : acts.every((e) => ['ooc', 'refuse'].includes(e.type)) ? `GMが${who}に答えました` : `${who}の行動が終わりました`;
  return `${text}。読む`;
}

/** 離れた所を読んでいる間に増えた出来事。押すと、そこへ移る。 */
function newsPill(t, ctx) {
  const { news } = uiOf(t);
  if (!news) return null;
  const pill = h('button', { type: 'button', class: 'news', onclick: ctx.readNews }, news.text);
  requestAnimationFrame(() => placeNews(t, pill));
  return pill;
}
/** 知らせを、行動の欄のすぐ上に置く。もう見えている出来事なら消す。 */
function placeNews(t, pill = document.querySelector('.news')) {
  const el = t?.ui?.news && pill?.isConnected ? t.ui.news.el() : null;
  if (!el) return;
  const box = document.querySelector('.play-main > .act-box')?.getBoundingClientRect();
  const floor = box && box.top > 160 && box.top < innerHeight ? box.top : innerHeight - 8;
  const top = el.getBoundingClientRect().top;
  if (inView(el) && top < floor - 40) { t.ui.news = null; pill.remove(); return; }
  const col = document.querySelector('.play-main').getBoundingClientRect();
  pill.style.left = `${Math.round(col.left + col.width / 2)}px`;
  pill.style.bottom = `${Math.round(innerHeight - floor + 12)}px`;
  pill.dataset.way = top < 0 ? '↑' : '↓';
}

// ---------- 横の欄 ----------

/** 一行の1人分の様子 [札の文, 色]。 */
function stateOf(t, id, pc) {
  const { s } = t;
  const cond = pc.state.conditions ?? [];
  if (cond.includes('dead')) return ['死亡', 'bad'];
  if (cond.includes('unconscious')) return ['気絶', 'bad'];
  if (s.status !== 'active') return null;
  const own = id === t.myPid;
  const typing = !own && t.hereOf(id)?.on === 'typing';
  if (t.raw.clash) {
    const { phase, out } = t.raw.clash;
    if (out.includes(id)) return ['身を引いた', ''];
    if (!t.clashNeeds().waiting.includes(id)) return phase === 'seal' ? ['書き終えた', 'good'] : phase === 'judge' && votersIn(t).includes(id) ? ['裁定を確かめた', 'good'] : ['対決中', ''];
    return [{ seal: typing ? '書いています' : 'これから書く', judge: '裁定を確かめています', choose: '裁定を選んでいます' }[phase] ?? 'もうすぐ', 'warn'];
  }
  if (t.othersWork()?.pid === id || t.live?.pid === id) return ['解決しています', 'warn'];
  if (t.pending(id)) return ['行動を出した', 'good'];
  if (t.canAct(id)) return own ? ['あなたの番', 'warn'] : [typing ? '書いています' : t.inFight() ? '番が来ています' : 'まだ行動していない', 'warn'];
  return t.waiting().includes(id) ? ['順番待ち', ''] : ['行動済み', ''];
}

/** 横の欄：一行の顔ぶれと様子、相談、卓の操作。 */
export function partyPanel(t, ctx) {
  const { s } = t;
  const calm = t.myPid && !t.busy && !t.othersWork();
  const rows = partyOf(s).map(({ id, pc }) => {
    const d = derivedValues(t.rules, pc);
    const own = id === t.myPid;
    const state = stateOf(t, id, pc);
    const on = own ? null : t.hereOf(id);
    const pct = Math.max(0, Math.min(100, Math.round((pc.state.hp / Math.max(1, d.hp)) * 100)));
    const ops = calm && !own ? opsOf(t, ctx, id) : [];
    return h('li', { class: `mate${t.canAct(id) ? ' now' : ''}` },
      h('div', { class: 'mate-top' }, h('b', {}, nameOf(pc)), own ? h('span', { class: 'meta' }, 'あなた') : null, state ? h('span', { class: `pill ${state[1]}` }, state[0]) : null,
        !on || on.on === 'typing' ? null : h('span', { class: 'meta here' }, on.on === 'away' ? awayText(on) : '見ています')),
      h('div', { class: 'mate-hp' }, h('div', { class: 'bar', role: 'img', 'aria-label': `HP ${minus(pc.state.hp)}/${d.hp}` }, h('span', { class: pct <= 33 ? 'over' : '', style: `width:${pct}%` })), h('span', { class: 'meta num' }, `HP ${minus(pc.state.hp)}/${d.hp}`)),
      ops.length ? h('div', { class: 'row-actions' }, ops) : null);
  });
  const seats = Object.entries(t.seats).filter(([, x]) => !x.left);
  const host = t.isHost();
  // 番が来たばかりの人や、書いている人の番は、ふだんは飛ばせない。声をかけ合って飛ばすときのために、ここにだけ置く
  const skips = calm ? partyOf(s).filter(({ id }) => id !== t.myPid && t.canAct(id) && !t.pending(id) && !t.maySkip(id)) : [];
  return [h('div', { class: 'sec party' },
    h('h2', {}, '一行'),
    h('ul', { class: 'plain' }, rows),
    t.stale ? h('p', { class: 'hint' }, 'つながりが悪く、表示が古いかもしれません。') : null,
    t.mySeat || host ? h('details', { class: 'record', 'data-key': 'table-ops' }, h('summary', {}, 'この卓の操作'),
      h('div', { class: 'row-actions' },
        skips.map(({ id, pc }) => twoStepButton(`${nameOf(pc)}の番を飛ばす`, `${nameOf(pc)}を待たずに、本当に飛ばす`, () => ctx.pass(id))),
        t.mySeat && s.status !== 'ended' ? twoStepButton('一行から抜ける', '本当に抜ける', ctx.leave, 'btn small', !!t.busy) : null,
        host && s.status !== 'ended' ? seats.filter(([id]) => id !== t.mySeat).map(([id, x]) => twoStepButton(`${nameOf(x.pc)}を外す`, '本当に外す', () => t.leave(id), 'btn small', !!t.busy)) : null,
        host ? twoStepButton('卓を片づける', '本当に片づける（記録も消えます）', ctx.removeTable, 'btn small', !!t.busy) : null),
      t.busy ? h('p', { class: 'hint' }, `いまの${t.busy.live ? '行動' : '処理'}が終わると押せます。`) : null,
      host && t.notHome().length ? h('p', { class: 'hint', id: 'not-home' }, `${t.notHome().join('・')}は、この冒険の持ち物・お金・記録をまだ登録票に戻していません。${s.status === 'ended' ? '本人がこの卓を開くと戻ります。それまでは、片づけないでください。' : '終わる前に片づけると、戻らなくなります。'}`) : null,
      s.status !== 'ended' ? h('p', { class: 'hint' }, '途中で抜けても、そこまでの持ち物・お金・記録は登録票に戻ります。同じキャラクターで、また加われます。') : null) : null),
  sideTalk(t, ctx)];
}

// ---------- 相談 ----------

/** 横の欄の相談。書く欄は行動の欄の側にあるので、ここは読むだけ。冒険が終わったら、書く欄もここに置く。 */
function sideTalk(t, ctx) {
  const ended = t.s.status === 'ended';
  const fresh = unread(t);
  if (ended) markSeen(t);
  const box = talkList(t, new Set(fresh));
  // 広い画面で目の前に出ていれば、しばらくして読んだことにする
  if (fresh.length && !ended) requestAnimationFrame(() => { if (inView(box) && !document.hidden) setTimeout(() => { if (box.isConnected && unread(t).length) { markSeen(t); ctx.render(); } }, 6000); });
  return h('div', { class: `sec side-talk${t.mySeat && !ended ? ' wide-only' : ''}` },
    h('h3', {}, '相談'), box,
    !t.mySeat ? null : ended ? sayRow(t) : h('div', { class: 'row-actions' }, btn('相談を書く', () => { uiOf(t).tab = 'talk'; ctx.render(); document.querySelector('#say')?.focus({ preventScroll: true }); })));
}

function talkList(t, fresh = new Set()) {
  const items = t.talkList().slice(-40);
  if (!items.length) return h('p', { class: 'hint' }, '参加者どうしの打ち合わせに使えます。GMのAIには渡りません。');
  const box = h('ul', { class: 'plain talk' }, items.map((m) => h('li', { class: m.seat === t.mySeat ? 'mine' : [...fresh].some((x) => x.at === m.at && x.seat === m.seat) ? 'new' : '' }, h('b', {}, m.who), h('span', {}, m.text))));
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  return box;
}

function sayRow(t) {
  const send = () => {
    const el = document.querySelector('#say');
    const text = el?.value.trim();
    if (!text) { el?.focus(); notify('相談の欄が空です。伝えたいことを書いてから送ってください。'); return; }
    el.value = '';
    t.say(text);
  };
  const input = h('input', { type: 'text', id: 'say', maxlength: 300, placeholder: 'ほかの参加者に伝えること', 'aria-label': '相談の発言', autocomplete: 'off' });
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); send(); } });
  return h('div', { class: 'say' }, input, btn('送る', send, 'btn'));
}
