// 複数人の卓の、始まる前の画面：卓の一覧、加わる欄、控室。
import { h, $, twoStepButton } from '../dom.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { sharedWorldId } from './table.mjs';
import { pvpPanel, pvpLine } from './clash-view.mjs';
import { DEFAULT_WORLD } from '../catalog.mjs';

const btn = (label, onclick, cls = 'btn small', disabled = false) => h('button', { type: 'button', class: cls, onclick, disabled }, label);
const nameOf = (pc) => pc?.name || '名前なし';
const day = (iso) => (iso ? new Date(iso).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '');

// ---------- 卓の一覧 ----------

const STATUS = { lobby: ['仲間を募集中', 'good'], active: ['進行中', ''], down: ['全員が倒れている', 'bad'], ended: ['終了', ''] };

export function renderTables(T, { rows, loading, stale, error, canWrite }, open) {
  const sec = (...body) => h('div', { class: 'sec' }, h('h2', {}, 'みんなの卓'), ...body);
  if (!T) return sec(h('p', { class: 'hint' }, '複数人の卓は、claude.ai でこのページを開いたときに使えます。'));
  const items = rows.map((c) => {
    const people = Object.entries(c.people ?? {}).filter(([, p]) => p);
    const seat = people.find(([, p]) => p.by?.includes(T.me.id))?.[0];
    const max = c.players?.max ?? 4;
    return { c, people, seat, max, turn: !!seat && !!c.waiting?.includes(seat), room: c.status !== 'ended' && people.length < max && canWrite !== false };
  });
  // 自分の番の卓、自分の席のある卓、仲間を募集中の卓、そのほか、の順
  const rank = (x) => (x.turn ? 0 : x.seat ? 1 : x.c.status === 'lobby' && x.room ? 2 : 3);
  const row = ({ c, people, seat, max, turn, room }) => {
    const [label, tone] = STATUS[c.status] ?? ['', ''];
    return h('div', { class: 'lib-item table-item' },
      h('div', { class: 'who' }, h('b', {}, c.title), h('span', {}, `${c.worldTitle}　${people.map(([, p]) => p.name || '名前なし').join('・')}（${people.length}/${max}人）`),
        h('span', { class: 'pills' }, turn ? h('span', { class: 'pill warn' }, 'あなたの番') : null, h('span', { class: `pill ${tone}` }, c.ending ? `終了：${c.ending}` : label),
          c.pvp && c.pvp !== 'off' ? h('span', { class: 'pill' }, '参加者どうしで争える') : null, h('span', { class: 'meta' }, day(c.updatedAt)))),
      h('div', { class: 'row-actions' }, btn(c.status === 'ended' ? '読む' : seat ? '続ける' : room ? 'のぞく・加わる' : 'のぞく', () => open(c.id))));
  };
  const going = items.filter((x) => x.c.status !== 'ended').sort((a, b) => rank(a) - rank(b)); // 同じ順位の中では、届いた順（新しい順）のまま
  const ended = items.filter((x) => x.c.status === 'ended');
  return sec(
    canWrite === false ? h('p', { class: 'status' }, 'このページを「閲覧」で開いているため、卓を読むことだけができます。加わるには、ページの持ち主に「編集者」として招待してもらってください。') : null,
    error ? h('p', { class: 'status error' }, '卓の一覧を読み込めませんでした。ページを開き直してください。')
      : stale ? h('p', { class: 'status' }, 'まだ一覧を確かめられません。つながり次第、表示します。') : null,
    h('div', { class: 'library' }, going.length ? going.map(row) : h('p', { class: 'empty' }, loading ? '読み込み中…' : ended.length ? '続いている卓はありません。' : 'まだ卓はありません。キャラクターとシナリオを選んで「みんなで遊ぶ卓を立てる」を押すと、ここに並びます。')),
    ended.length ? h('details', { class: 'record', 'data-key': 'ended-tables' }, h('summary', {}, `終わった卓（${ended.length}）`), h('div', { class: 'library' }, ended.map(row))) : null);
}

// ---------- 加わる ----------

export function joinPanel(t, ctx) {
  const max = t.raw.scenario.players?.max ?? 4;
  const seated = Object.values(t.seats).filter((x) => !x.left);
  const world = t.raw.world;
  const fits = ctx.characters.map((ch, i) => ({ ch, i })).filter(({ ch }) => {
    const id = ch.worldId ?? DEFAULT_WORLD;
    return id === world.id || sharedWorldId(id, t.me.id) === world.id;
  });
  // 抜けた人が戻るときは、抜けたときのキャラクターを初めに選んでおく
  const keyOf = (ch) => ch.id ?? '見本';
  const pick = fits.find((x) => keyOf(x.ch) === ctx.joinPick) ?? fits.find((x) => t.leftPid && x.ch.id && x.ch.id === t.raw.pcs[t.leftPid].id) ?? fits[0];
  const issues = pick ? ctx.issues.get(pick.i) ?? [] : [];
  const left = max - seated.length;
  const claims = Object.entries(t.seats).filter(([, x]) => !x.left);
  return h('div', { class: 'sec join' },
    h('h2', {}, t.leftPid ? 'もう一度加わる' : 'この卓に加わる', left > 0 ? h('span', { class: 'pill good' }, `空き${left}席`) : null),
    left <= 0 ? h('p', { class: 'hint' }, `この冒険は${max}人までです。いまは満席なので、読むことだけができます。`) : [
      fits.length ? h('div', { class: 'picks' }, fits.map(({ ch, i }) => {
        const radio = h('input', { type: 'radio', name: 'join-char', id: `join-${i}`, checked: pick.i === i });
        radio.addEventListener('change', () => ctx.pickJoin(keyOf(ch)));
        return h('label', { class: `pick${pick.i === i ? ' selected' : ''}`, for: `join-${i}` }, thumbImg(characterArt(ch, world)),
          h('span', { class: 'pick-title' }, radio, nameOf(ch), ch._sample ? h('span', { class: 'meta' }, '見本') : null),
          h('span', { class: 'pick-desc' }, (ch.concept || '').slice(0, 60)));
      })) : h('p', { class: 'hint' }, `「${world.title}」のキャラクターが、まだ登録票にありません。`),
      issues.length ? h('p', { class: 'pick-warn' }, `${issues[0]}${issues.length > 1 ? `（ほかに${issues.length - 1}件）` : ''}。登録票で直してください`) : null,
      h('div', { class: 'row-actions' },
        pick ? btn(t.joining ? '加わっています…' : `${nameOf(pick.ch)}で加わる`, () => ctx.join(pick.ch), 'btn primary', issues.length > 0 || ctx.homing || t.joining) : null,
        btn('この世界のキャラクターを作る', () => ctx.createFor(world), pick ? 'btn' : 'btn primary'))],
    t.error ? h('p', { class: 'status error' }, t.error) : null,
    claims.length ? h('details', { class: 'record' }, h('summary', {}, '前に加わったのに、席が見つからないとき'),
      h('p', { class: 'hint' }, '別の端末やブラウザで開くと、別の人として扱われることがあります。自分のキャラクターを選んで名乗り直してください。'),
      h('div', { class: 'row-actions' }, claims.map(([id, x]) => twoStepButton(`${nameOf(x.pc)}は自分です`, `本当に${nameOf(x.pc)}の参加者ですか`, () => t.claim(id), 'btn small', t.joining)))) : null);
}

/** 登録票でこの卓に加わるキャラクターを作っている間、登録票の上に出しておく戻り道。 */
export function backToTable(title, back) {
  $('#back-table')?.remove();
  const bar = h('div', { id: 'back-table', class: 'create-only' }, h('span', {}, `「${title ?? '卓'}」に加わるキャラクターを作っています。保存したら、卓に戻って加わってください。`),
    btn('卓に戻る', () => { bar.remove(); back(); }));
  $('#view-create').before(bar);
}

// ---------- 控室 ----------

const invite = () => [
  h('ol', { class: 'steps' },
    h('li', {}, 'claude.ai のこのページの共有メニューで、相手のメールアドレスを', h('b', {}, '「編集者」として招待'), 'します。同じ組織の人なら「共同作業者」でもかまいません。'),
    h('li', {}, h('b', {}, '公開リンクは作らないでください。'), '作ると、組織の外の人は読むことしかできなくなります。'),
    h('li', {}, '相手は claude.ai にサインインしてこのページを開き、「冒険」の「みんなの卓」からこの卓を選んで加わります。')),
  h('p', { class: 'hint' }, 'GMを動かすClaudeの利用枠は、行動した人のアカウントから使われます。使えない人も、行動を書けば、ほかの参加者が解決を進められます。')];

/** 冒険が始まる前の画面（読み込み中・片づけ済みも）。 */
export function renderRoom(t, ctx) {
  const back = h('div', { class: 'row-actions' }, btn('冒険の一覧に戻る', ctx.back, 'btn'));
  const plain = (text, error = false) => h('section', { class: 'sheet' }, h('div', { class: 'sec' }, h('p', { class: error ? 'status error' : 'hint' }, text), back));
  if (t.gone) return plain('この卓は片づけられました。');
  if (!t.raw || !t.card) return t.error ? plain(t.error, true) : plain(t.stale ? 'まだ卓を読み込めません。つながり次第、表示します。' : '卓を読み込んでいます…');
  const seats = Object.entries(t.seats).filter(([, x]) => !x.left).sort((a, b) => a[1].joinedAt.localeCompare(b[1].joinedAt));
  const { world, scenario } = t.raw;
  const max = scenario.players?.max ?? 4;
  const host = t.isHost();
  const seated = !!t.mySeat;
  const hostName = nameOf(t.seats[t.card.host]?.pc);
  const alone = seats.length < 2;
  const error = t.error ? h('p', { class: 'status error' }, t.error) : null;
  const step = (n, title, ...body) => h('div', { class: 'sec prep' }, h('h2', {}, h('span', { class: 'prep-no num' }, n), title), ...body);
  const start = (label, cls) => btn(t.busy ? '準備しています…' : label, () => t.start(), cls, !!t.busy);
  return h('div', { class: 'lobby room' },
    h('section', { class: 'sheet' },
      seated && !host ? h('div', { class: 'joined' }, h('p', {}, h('b', {}, `加わりました。${hostName}が始めるのを待っています。`)), pvpLine(t, t.mySeat), h('p', { class: 'hint' }, '始まると、この画面のまま冒険に切り替わります。')) : null,
      seated ? null : joinPanel(t, ctx),
      step(1, seated ? '仲間を招く' : '仲間を集める',
        h('h3', {}, `集まった仲間（${seats.length}/${max}人）`),
        h('ul', { class: 'plain seats' }, seats.map(([id, x]) => h('li', {}, thumbImg(characterArt(x.pc, world)),
          h('div', {}, h('b', {}, nameOf(x.pc)), id === t.card.host ? h('span', { class: 'pill' }, '卓を立てた人') : null, id === t.mySeat ? h('span', { class: 'pill good' }, 'あなた') : null,
            x.peeked ? h('span', { class: 'pill warn' }, '制作者として中身を見た人') : null,
            h('p', { class: 'hint' }, (x.pc.concept || '').slice(0, 80))),
          id === t.mySeat ? (host ? null : twoStepButton('抜ける', '本当に抜ける', () => t.leave(id), 'btn small', !!t.busy))
            : host ? twoStepButton('外す', '本当に外す', () => t.leave(id), 'btn small', !!t.busy) : null))),
        seated && seats.length < max ? h('details', { class: 'record invite', 'data-key': alone ? 'invite' : 'invite-more', open: host && alone }, h('summary', {}, '仲間の招き方'), invite()) : null),
      step(2, '決めごと', pvpPanel(t)),
      step(3, '始める',
        host ? [
          alone ? h('p', {}, '仲間を待っています。1人で始めることもできます。') : null,
          error,
          t.pvpWas() ? pvpLine(t) : null,
          h('div', { class: 'row-actions' }, start(alone ? '1人で冒険を始める' : 'この顔ぶれで冒険を始める', alone ? 'btn' : 'btn primary')),
          max > 1 ? h('p', { class: 'hint' }, '始めた後からでも、席が空いていれば加われます。') : null]
          : seated ? [
            h('p', {}, `${hostName}が始めます。`), error,
            h('details', { class: 'record', 'data-key': 'start-for' }, h('summary', {}, `${hostName}が来られないとき`),
              h('div', { class: 'row-actions' }, twoStepButton('自分が代わりに始める', '本当に始める', () => t.start())))]
            : h('p', {}, `${hostName}が始めます。始まった後からでも、席が空いていれば加われます。`))),
    h('section', { class: 'sheet' },
      h('div', { class: 'sec' },
        h('h2', {}, scenario.title),
        h('p', {}, scenario.summary),
        h('h3', {}, world.title),
        world.activeIncidents?.length ? h('p', {}, `起きている異変：${world.activeIncidents.map((x) => x.name).join('＋')}`) : null,
        h('p', { class: 'hint' }, world.summary)),
      h('div', { class: 'sec' }, h('div', { class: 'row-actions' },
        btn('冒険の一覧に戻る', ctx.back, 'btn'),
        host ? twoStepButton('卓を片づける', '本当に片づける（記録も消えます）', ctx.removeTable) : null))));
}
