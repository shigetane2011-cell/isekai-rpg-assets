// 複数人の卓の画面：卓の一覧、控室、一行の欄、相談、手番の案内。進行そのものは table.mjs が持つ。
import { h, twoStepButton, notify } from '../dom.mjs';
import { derivedValues } from '../../engine/points.mjs';
import { partyOf, pvpHere } from '../../engine/resolve.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { sharedWorldId } from './table.mjs';
import { bubble } from './view.mjs';
import { pvpPanel, duelButton, duelHint, offerBox, clashPanel } from './clash-view.mjs';

const btn = (label, onclick, cls = 'btn small', disabled = false) => h('button', { type: 'button', class: cls, onclick, disabled }, label);
const nameOf = (pc) => pc?.name || '名前なし';
const day = (iso) => (iso ? new Date(iso).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '');

// ---------- 卓の一覧 ----------

const STATUS = { lobby: ['仲間を募集中', 'good'], active: ['進行中', ''], down: ['全員が倒れている', 'bad'], ended: ['終了', ''] };

export function renderTables(T, { rows, loading, stale, error, canWrite }, open) {
  const sec = (...body) => h('div', { class: 'sec' }, h('h2', {}, 'みんなの卓'), ...body);
  if (!T) return sec(h('p', { class: 'hint' }, '複数人の卓は、claude.ai でこのページを開いたときに使えます。'));
  const list = rows.map((c) => {
    const seat = Object.entries(c.people ?? {}).find(([, p]) => p?.by?.includes(T.me.id))?.[0];
    const names = Object.values(c.people ?? {}).filter(Boolean).map((p) => p.name || '名前なし');
    const [label, tone] = STATUS[c.status] ?? ['', ''];
    return h('div', { class: 'lib-item table-item' },
      h('div', { class: 'who' }, h('b', {}, c.title), h('span', {}, `${c.worldTitle}　${names.join('・')}（${names.length}/${c.players?.max ?? 4}人）`),
        h('span', { class: 'pills' }, h('span', { class: `pill ${tone}` }, c.ending ? `終了：${c.ending}` : label), seat && c.waiting?.includes(seat) ? h('span', { class: 'pill warn' }, 'あなたの番') : null, c.pvp && c.pvp !== 'off' ? h('span', { class: 'pill' }, 'PVPあり') : null, h('span', { class: 'meta' }, day(c.updatedAt)))),
      h('div', { class: 'row-actions' }, btn(seat ? '開く' : c.status === 'ended' ? '読む' : 'のぞく・加わる', () => open(c.id))));
  });
  return sec(
    canWrite === false ? h('p', { class: 'status' }, 'このページを「閲覧」で開いているため、卓を読むことだけができます。加わるには、ページの持ち主に「編集者」として招待してもらってください。') : null,
    error ? h('p', { class: 'status error' }, '卓の一覧を読み込めませんでした。ページを開き直してください。')
      : stale ? h('p', { class: 'status' }, 'まだ一覧を確かめられません。つながり次第、表示します。') : null,
    h('div', { class: 'library' }, list.length ? list : h('p', { class: 'empty' }, loading ? '読み込み中…' : 'まだ卓はありません。左でキャラクターとシナリオを選び、「みんなで遊ぶ卓を立てる」を押すと、ここに並びます。')));
}

// ---------- 加わる ----------

function joinPanel(t, ctx) {
  const max = t.raw.scenario.players?.max ?? 4;
  const seated = Object.values(t.seats).filter((x) => !x.left);
  const world = t.raw.world;
  const fits = ctx.characters.map((ch, i) => ({ ch, i })).filter(({ ch }) => {
    const id = ch.worldId ?? 'astra';
    return id === world.id || sharedWorldId(id, t.me.id) === world.id;
  });
  // 抜けた人が戻るときは、抜けたときのキャラクターを初めに選んでおく
  const keyOf = (ch) => ch.id ?? '見本';
  const pick = fits.find((x) => keyOf(x.ch) === ctx.joinPick) ?? fits.find((x) => t.leftPid && x.ch.id && x.ch.id === t.raw.pcs[t.leftPid].id) ?? fits[0];
  const issues = pick ? ctx.issues.get(pick.i) ?? [] : [];
  const claims = Object.entries(t.seats).filter(([, x]) => !x.left);
  return h('div', { class: 'sec join' },
    h('h2', {}, t.leftPid ? 'もう一度加わる' : 'この卓に加わる'),
    seated.length >= max ? h('p', { class: 'hint' }, `この冒険は${max}人までです。いまは満席なので、読むことだけができます。`) : [
      fits.length ? h('div', { class: 'picks' }, fits.map(({ ch, i }) => {
        const radio = h('input', { type: 'radio', name: 'join-char', id: `join-${i}`, checked: pick.i === i });
        radio.addEventListener('change', () => ctx.pickJoin(keyOf(ch)));
        return h('label', { class: `pick${pick.i === i ? ' selected' : ''}`, for: `join-${i}` }, thumbImg(characterArt(ch, world)),
          h('span', { class: 'pick-title' }, radio, nameOf(ch), ch._sample ? h('span', { class: 'meta' }, '見本') : null),
          h('span', { class: 'pick-desc' }, (ch.concept || '').slice(0, 60)));
      })) : h('p', { class: 'hint' }, `「${world.title}」のキャラクターが、まだ登録票にありません。`),
      issues.length ? h('p', { class: 'pick-warn' }, `${issues[0]}${issues.length > 1 ? `（ほかに${issues.length - 1}件）` : ''}。登録票で直してください`) : null,
      h('div', { class: 'row-actions' },
        pick ? btn('このキャラクターで加わる', () => t.join(pick.ch, ctx.characters), 'btn primary', issues.length > 0 || ctx.homing) : null,
        btn('この世界のキャラクターを作る', () => ctx.createFor(world), pick ? 'btn' : 'btn primary'))],
    claims.length ? h('details', { class: 'record' }, h('summary', {}, '前に加わったのに、席が見つからないとき'),
      h('p', { class: 'hint' }, '別の端末やブラウザで開くと、別の人として扱われることがあります。自分のキャラクターを選んで名乗り直してください。'),
      h('div', { class: 'row-actions' }, claims.map(([id, x]) => twoStepButton(`${nameOf(x.pc)}は自分です`, `本当に${nameOf(x.pc)}の参加者ですか`, () => t.claim(id))))) : null);
}

// ---------- 控室 ----------

const invite = () => h('div', { class: 'sec' },
  h('h2', {}, '仲間の招き方'),
  h('ol', { class: 'steps' },
    h('li', {}, 'claude.ai のこのページの共有メニューで、相手のメールアドレスを', h('b', {}, '「編集者」として招待'), 'します。同じ組織の人なら「共同作業者」でもかまいません。'),
    h('li', {}, h('b', {}, '公開リンクは作らないでください。'), '作ると、組織の外の人は読むことしかできなくなります。'),
    h('li', {}, '相手は claude.ai にサインインしてこのページを開き、「冒険」の「みんなの卓」からこの卓を選んで加わります。')),
  h('p', { class: 'hint' }, 'GMを動かすClaudeの利用枠は、行動した人のアカウントから使われます。使えない人も、行動を書けば、ほかの参加者が解決を進められます。'));

/** 冒険が始まる前の画面（読み込み中・片づけ済みも）。 */
export function renderRoom(t, ctx) {
  const back = h('div', { class: 'row-actions' }, btn('冒険の一覧に戻る', ctx.back, 'btn'));
  const plain = (text, error = false) => h('section', { class: 'sheet' }, h('div', { class: 'sec' }, h('p', { class: error ? 'status error' : 'hint' }, text), back));
  if (t.gone) return plain('この卓は片づけられました。');
  if (!t.raw || !t.card) return t.error ? plain(t.error, true) : plain(t.stale ? 'まだ卓を読み込めません。つながり次第、表示します。' : '卓を読み込んでいます…');
  const seats = Object.entries(t.seats).filter(([, x]) => !x.left).sort((a, b) => a[1].joinedAt.localeCompare(b[1].joinedAt));
  const { world, scenario } = t.raw;
  const host = t.isHost();
  const hostName = nameOf(t.seats[t.card.host]?.pc);
  return h('div', { class: 'lobby room' },
    h('section', { class: 'sheet' },
      h('div', { class: 'sec' },
        h('h2', {}, `集まった仲間（${seats.length}/${scenario.players?.max ?? 4}人）`),
        h('ul', { class: 'plain seats' }, seats.map(([id, x]) => h('li', {}, thumbImg(characterArt(x.pc, world)),
          h('div', {}, h('b', {}, nameOf(x.pc)), id === t.card.host ? h('span', { class: 'pill' }, '卓を立てた人') : null, id === t.mySeat ? h('span', { class: 'pill good' }, 'あなた') : null,
            x.peeked ? h('span', { class: 'pill warn' }, '制作者として中身を見た人') : null,
            h('p', { class: 'hint' }, (x.pc.concept || '').slice(0, 80))),
          id === t.mySeat ? (host ? null : twoStepButton('抜ける', '本当に抜ける', () => t.leave(id)))
            : host ? twoStepButton('外す', '本当に外す', () => t.leave(id)) : null))),
        t.error ? h('p', { class: 'status error' }, t.error) : null,
        t.mySeat ? h('div', { class: 'row-actions' },
          host ? btn(t.busy ? '準備しています…' : 'この顔ぶれで冒険を始める', () => t.start(), 'btn primary', !!t.busy)
            : twoStepButton('自分が代わりに始める', '本当に始める', () => t.start(), 'btn'),
          btn('一覧に戻る', ctx.back, 'btn')) : null,
        t.mySeat ? h('p', { class: 'hint' }, host ? '始めた後からでも、席が空いていれば加われます。' : `${hostName}が始めるのを待っています。始まると、この画面のまま冒険に切り替わります。`) : null),
      t.mySeat ? null : joinPanel(t, ctx)),
    h('section', { class: 'sheet' },
      h('div', { class: 'sec' },
        h('h2', {}, scenario.title),
        h('p', {}, scenario.summary),
        h('h3', {}, world.title),
        world.activeIncidents?.length ? h('p', {}, `起きている異変：${world.activeIncidents.map((x) => x.name).join('＋')}`) : null,
        h('p', { class: 'hint' }, world.summary)),
      pvpPanel(t),
      invite(),
      host ? h('div', { class: 'sec' }, h('div', { class: 'row-actions' }, twoStepButton('卓を片づける', '本当に片づける（記録も消えます）', ctx.removeTable, 'btn small'))) : null,
      t.mySeat ? null : h('div', { class: 'sec' }, back)));
}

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
