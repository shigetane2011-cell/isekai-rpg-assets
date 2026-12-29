// 冒険の一覧：はじめての人の入口、続きから、新しい冒険、これまでの冒険。
import { h, twoStepButton } from '../dom.mjs';
import { makerSeen } from '../adapters/store.mjs';
import { incidentsOf, incidentIdsOf } from '../../engine/incident.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { unsavedSheet } from '../charcreator/main.mjs';
import { renderTables } from './room.mjs';

const DEFAULT_WORLD = 'astra';
const RESUME = 3; // 「続きから」に大きく出す数
const FOLD = 5; // キャラクターがこれより多ければ、はじめは FOLD - 1 人だけを出す
const MANY = 10; // 残りのポイントがこれより多ければ、割り振りの途中とみなして知らせる

const btn = (label, onclick, attrs = {}) => h('button', { type: 'button', class: 'btn', onclick, ...attrs }, label);
const pill = (text, tone = '') => h('span', { class: `pill ${tone}` }, text);
/** 途中で折り返さない、ひとまとまりの文。 */
const seg = (text) => h('span', { class: 'seg' }, text);
/** 「ミレイで『星落ちの祭壇』を始める」。狭い画面でも、言葉の切れ目で折り返す。 */
const startLabel = (ch, sc, again) => h('span', {}, seg(`${nameOf(ch)}で`), seg(`『${sc.title}』を`), seg(again ? 'もう一度遊ぶ' : '始める'));
const nameOf = (x) => x?.name || '名前なし';

/** 「今日 14:05」「昨日 21:30」「12/27」。 */
function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((day(new Date()) - day(d)) / 86400000);
  const time = d.toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit' });
  return ago === 0 ? `今日 ${time}` : ago === 1 ? `昨日 ${time}` : d.toLocaleDateString('ja-JP', { ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), month: 'numeric', day: 'numeric' });
}

// ---------- 冒険の並び ----------

/** その卓の、自分の席。なければ undefined。 */
const mySeat = (st, card) => Object.entries(card.people ?? {}).find(([, p]) => p?.by?.includes(st.store.tables?.me.id));

/** 自分の冒険（ひとり旅と、自分の席のある卓）を、同じ形にそろえて新しい順に。 */
function myAdventures(st) {
  const solo = st.sessions.map((x) => ({
    id: x.id, table: false, pcId: x.pcId, who: x.pcName || '名前なし', title: x.scenarioTitle, scenarioId: x.scenarioId, status: x.status, ending: x.ending,
    place: x.place, time: x.time, art: x.art, last: x.last, at: x.updatedAt, turn: false,
  }));
  const tables = st.tables.rows.flatMap((c) => {
    const [seat, me] = mySeat(st, c) ?? [];
    return seat ? [{ id: c.id, table: true, who: nameOf(me), title: c.title, status: c.status, ending: c.ending, place: c.location, art: c.cover, last: c.last, at: c.updatedAt, turn: !!c.waiting?.includes(seat) }] : [];
  });
  return [...solo, ...tables].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
}

/** そのキャラクターの冒険か。卓の札と前の版の一覧には登録票のidがないので、名前で見分ける。 */
const isOf = (x, ch) => (x.pcId ? x.pcId === ch.id : x.who === nameOf(ch) && (x.pcId === undefined || !ch.id));
/** そのキャラクターの、終わっていない冒険。 */
export const goingOn = (st, ch) => (ch ? myAdventures(st).filter((x) => x.status !== 'ended' && isOf(x, ch)) : []);

/** 終わったのに、まだ成長ポイントを受け取っていない冒険か。登録票から消した人の分は、受け取れないので数えない。 */
function unpaid(st, x) {
  const ch = x.status === 'ended' && st.characters.find((c) => c.id && isOf(x, c));
  return !!ch && !(ch.history ?? []).some((r) => r.sid === x.id);
}

/** 保存したキャラクターも、途中の冒険も、自分の席のある卓もない人。 */
const isNewcomer = (st) => !st.readFailed && !st.characters.some((c) => !c._sample) && !myAdventures(st).some((x) => x.table || x.status !== 'ended');

/** 見出しに出す文。 */
export function lobbyHead(st) {
  if (isNewcomer(st)) return { title: '転生者の卓', lead: 'AIのゲームマスターと進める、異世界転生の物語。' };
  return { title: '冒険', lead: myAdventures(st).some((x) => x.status !== 'ended') ? '途中の冒険を続けるか、新しい冒険を始めます。' : 'だれで、どのシナリオを遊ぶかを選びます。' };
}

// ---------- 入口と、続きから ----------

function welcome(st, act, primary) {
  const draft = unsavedSheet();
  const way = (label, note, onclick, main = false) => h('div', { class: 'way' }, btn(label, onclick, { class: `btn${main && primary ? ' primary' : ''}` }), h('p', { class: 'hint' }, note));
  return h('section', { class: 'sheet welcome', 'aria-label': 'はじめての方へ' },
    thumbImg('hero_reborn'),
    h('h2', {}, 'はじめての方へ'),
    h('p', {}, '別の世界に生まれ変わった主人公になって、冒険をするページです。', h('br'), 'したいことを文章で書くと、AIがその結果と物語の続きを語ります。ルールを知らなくても遊べます。'),
    draft ? h('div', { class: 'draft-note' },
      h('p', {}, h('b', {}, `「${draft.name}」が作りかけです。`), '登録票で保存すると、この人で冒険に出られます。'),
      btn('登録票で続ける', act.openSheet, { class: `btn${primary ? ' primary' : ''}`, id: 'btn-draft' })) : null,
    h('div', { class: 'ways' },
      way(['転生ガチャで主人公を作る', seg('（おすすめ）')], 'どんな人に生まれ変わるかを、くじで引きます。能力や持ち物は、AIに決めてもらえます。', act.gacha, !draft),
      way('見本のユウトですぐ遊ぶ', '薬草にくわしいユウトで、「星落ちの祭壇」を始めます。お試しなので、記録は残りません。', act.trySample),
      way('自分で考えて作る', '白紙の登録票に、名前や能力をひとつずつ書きこみます。', act.blank)));
}

const STATE = { lobby: ['仲間を集めている', 'good'], down: ['倒れている', 'bad'] };

function resumeItem(act, x, main) {
  const [label, tone] = STATE[x.status] ?? [];
  return h('article', { class: `resume-item${x.table ? ' table-item' : ''}` },
    thumbImg(x.art) ?? initial(x.who),
    h('div', { class: 'resume-text' },
      h('h3', {}, x.who, h('span', {}, `『${x.title}』`)),
      x.turn || label || x.table ? h('p', { class: 'pills' }, x.turn ? pill('あなたの番', 'warn') : null, label ? pill(label, tone) : null, x.table ? pill('みんなの卓') : null) : null,
      h('p', { class: 'meta' }, [x.place, x.time, when(x.at)].filter(Boolean).flatMap((t, i) => (i ? [' ／ ', seg(t)] : [seg(t)]))),
      x.last ? h('p', { class: 'last-line' }, x.last) : null),
    h('div', { class: 'row-actions' },
      btn('続ける', () => act.open(x), { class: `btn${main ? ' primary' : ''}`, 'aria-label': `${x.who}の『${x.title}』を続ける` }),
      x.table ? null : twoStepButton('削除', '本当に削除', () => act.removeSession(x.id))));
}

function resume(act, live, primary) {
  const item = (x, i) => resumeItem(act, x, primary && i === 0);
  const rest = live.slice(RESUME);
  return h('section', { class: 'sheet resume', id: 'resume', 'aria-label': '続きから' },
    h('h2', {}, '続きから'),
    live.slice(0, RESUME).map(item),
    rest.length ? h('details', { 'data-key': 'resume-rest' }, h('summary', {}, `ほかの途中の冒険（${rest.length}）`), rest.map((x) => item(x, RESUME))) : null);
}

// ---------- 新しい冒険 ----------

/** 絵のない人の札に、絵の代わりに出す頭文字。 */
const initial = (name) => h('span', { class: 'thumb initial', 'aria-hidden': 'true' }, [...name][0]);

/** 使っていないポイントの印。冒険でもらった分だけなら「成長ポイント」と呼ぶ。まだ冒険をしていない人の、作るときの端数には何も言わない。 */
function pointsMark(st, i) {
  const left = st.unspent.get(i) ?? 0;
  const grown = (st.characters[i].history ?? []).reduce((n, x) => n + (Number(x.points) || 0), 0);
  return left > 0 && left <= grown ? pill(`成長ポイント${left}`, 'good') : left > (grown ? 0 : MANY) ? pill(`残り${left}pt`, 'warn') : null;
}

function characterPick(st, act, i, unsaved) {
  const ch = st.characters[i];
  const issues = st.issues.get(i) ?? [];
  const radio = h('input', { type: 'radio', name: 'pick-char', id: `pc-${i}`, checked: st.pickChar === i });
  radio.addEventListener('change', () => act.pickCharacter(i));
  const world = st.worlds.get(ch.worldId ?? DEFAULT_WORLD);
  const on = goingOn(st, ch)[0];
  const dirty = !!ch.id && unsaved?.id === ch.id;
  const marks = [ch._sample ? pill('お試し（記録は残りません）') : null, on ? pill(`冒険の途中（${on.title}）`, 'warn') : null, pointsMark(st, i), dirty ? pill('保存していない変更があります', 'warn') : null].filter(Boolean);
  return h('label', { class: `pick${st.pickChar === i ? ' selected' : ''}`, for: `pc-${i}` },
    thumbImg(characterArt(ch, world)) ?? initial(nameOf(ch)),
    h('span', { class: 'pick-title' }, radio, nameOf(ch)),
    marks.length ? h('span', { class: 'pills' }, marks) : null,
    dirty ? h('span', {}, btn('保存して使う', act.saveAndUse, { class: 'btn small', id: 'btn-save-use' })) : null,
    h('span', { class: 'meta' }, [world?.title, ch.chronicle?.length ? `冒険${ch.chronicle.length}回。前回は「${ch.chronicle.at(-1).title}」` : null].filter(Boolean).join(' ／ ')),
    ch.concept ? h('span', { class: 'pick-desc' }, ch.concept.length > 60 ? `${ch.concept.slice(0, 59)}…` : ch.concept) : null,
    issues.length ? h('span', { class: 'pick-warn' }, `${issues[0]}${issues.length > 1 ? `（ほかに${issues.length - 1}件）` : ''}`) : null);
}

function characters(st, act) {
  const unsaved = unsavedSheet();
  const n = st.characters.length;
  // 多いときは、はじめの何人かと、いま選んでいる人だけを出す
  const shown = st.characters.map((_, i) => i).filter((i) => n <= FOLD || st.allChars || i < FOLD - 1 || i === st.pickChar);
  return h('div', {},
    h('h3', {}, 'キャラクター'),
    h('div', { class: 'picks' },
      unsaved && !unsaved.id && !isNewcomer(st) ? h('div', { class: 'pick draft' }, initial(unsaved.name),
        h('span', { class: 'pick-title' }, `作りかけの「${unsaved.name}」`),
        h('span', { class: 'pick-desc' }, 'まだ保存していません。登録票で保存すると、ここで選べます。'),
        h('span', {}, btn('登録票で続ける', act.openSheet, { class: 'btn small', id: 'btn-draft' }))) : null,
      shown.map((i) => characterPick(st, act, i, unsaved))),
    shown.length < n ? h('div', { class: 'row-actions' }, btn(`ほかの人も見る（${n - shown.length}人）`, act.showAll, { class: 'btn small' })) : null);
}

/** 前に遊んだことのあるシナリオか。見本の人には記録が残らないので、終わった冒険の一覧からも探す。 */
const playedBy = (st, ch, id) => !!ch?.chronicle?.some((r) => r.scenarioId === id) || myAdventures(st).some((x) => x.status === 'ended' && x.scenarioId === id && isOf(x, ch));

/** 遊んだことのないシナリオを先に。 */
export function scenarioOrder(st, ch) {
  const played = (sc) => Number(playedBy(st, ch, sc.id));
  return [...st.scenarios].sort((a, b) => played(a) - played(b));
}

function scenarioPick(st, act, sc, ch, world) {
  const incident = incidentNames(world, incidentIdsOf(world, sc));
  const radio = h('input', { type: 'radio', name: 'pick-sc', id: `sc-${sc.id}`, checked: st.pickScenario === sc.id });
  radio.addEventListener('change', () => act.pickScenario(sc.id));
  const { min, max } = sc.players;
  return h('label', { class: `pick wide-pick${st.pickScenario === sc.id ? ' selected' : ''}`, for: `sc-${sc.id}` },
    thumbImg(sc.cover),
    h('span', { class: 'pick-title' }, radio, sc.title),
    h('span', { class: 'pills' }, playedBy(st, ch, sc.id) ? pill('遊んだ', 'good') : null, h('span', { class: 'meta' }, max > min ? `${min}〜${max}人` : `${max}人`)),
    incident ? h('span', { class: 'meta' }, `起きている異変：${incident}`) : null,
    makerSeen.has(sc.id) ? h('span', { class: 'pick-warn' }, '制作者として中身を見たシナリオです') : null,
    h('span', { class: 'pick-desc' }, sc.summary));
}

const incidentNames = (world, ids) => incidentsOf(world).filter((x) => ids.includes(x.id)).map((x) => x.name).join('＋');

/** 同じ人で、前の冒険の続きの話を作る札。 */
function nextStory(act, ch, world) {
  const last = ch?.chronicle?.findLast((r) => r.worldId === world?.id);
  if (!last) return null;
  const promise = last.threads?.[0];
  return h('div', { class: 'next-story' },
    h('p', {}, h('b', {}, `「${last.title}」の続きを遊ぶ`)),
    h('p', { class: 'hint' }, `${nameOf(ch)}が会った人や残した約束${promise ? `（${promise}）` : ''}を引き継いだ、新しいシナリオをAIに作ってもらえます。`),
    btn('この続きの話を作る', () => act.nextStory(ch, last, world.id), { id: 'btn-next-story' }));
}

function scenarios(st, act, ch, world, primary) {
  const played = !!st.pickScenario && playedBy(st, ch, st.pickScenario);
  return h('div', {},
    h('h3', {}, 'シナリオ', world ? h('span', { class: 'meta' }, `　${world.title}`) : null),
    st.scenarios.length ? h('div', { class: 'picks' }, scenarioOrder(st, ch).map((sc) => scenarioPick(st, act, sc, ch, world)))
      : world ? h('div', { class: 'next-story' },
        h('p', {}, 'この世界のシナリオは、まだありません。'),
        btn('この世界のシナリオをAIに作ってもらう', () => act.makeScenario(world.id), { class: `btn${primary ? ' primary' : ''}`, id: 'btn-make-scenario' })) : null,
    played ? h('p', { class: 'hint' }, 'もう一度遊ぶと、前に遊んだときの出来事は、なかったこととして始まります。') : null,
    nextStory(act, ch, world));
}

/** 始める前に知っておくとよいことを、ボタンのそばに出す。 */
function beforeStart(st, act, ch, world) {
  const issues = st.issues.get(st.pickChar) ?? [];
  const name = nameOf(ch);
  const note = (text, button = null, attrs = {}) => h('div', { class: 'start-note', ...attrs }, h('p', { class: 'hint' }, text), button);
  if (!ch) return [note('キャラクターを選ぶと始められます。', null, { id: 'start-why' })];
  if (!world) return [note(`「${name}」の世界が見つかりません。登録票で世界を選び直すと始められます。`, btn('登録票を開いて直す', () => act.fix(ch), { class: 'btn small' }), { id: 'start-why' })];
  if (issues.length) {
    return [note(`「${name}」は、このままでは冒険に出られません（${issues[0]}）。`, ch._sample ? null : btn('登録票を開いて直す', () => act.fix(ch), { class: 'btn small', id: 'btn-fix-sheet' }), { id: 'start-why' })];
  }
  if (!st.scenarios.length) return [note(`「${world.title}」のシナリオがまだないので、始められません。シナリオを作ると、ここで選べるようになります。`, null, { id: 'start-why' })];
  const left = st.unspent.get(st.pickChar) ?? 0;
  // 想定と違う異変の話でも遊べる。食い違いだけ知らせる
  const happening = incidentIdsOf(world, st.scenarios.find((x) => x.id === st.pickScenario) ?? null);
  const meant = ch.incident && happening.length && !happening.includes(ch.incident) ? incidentNames(world, [ch.incident]) : '';
  return [
    !ch._sample && pointsMark(st, st.pickChar) ? note(`「${name}」には、使っていないポイントが${left}あります。`, btn('登録票でポイントを使う', () => act.spend(ch), { class: 'btn small', id: 'btn-spend' })) : null,
    unsavedSheet()?.id === (ch.id ?? '') ? note(`「${name}」の登録票に、保存していない変更があります。このまま始めると、その変更は入りません。`) : null,
    meant ? note(`このキャラクターは「${meant}」に関わる人として作られています。このシナリオで起きているのは「${incidentNames(world, happening)}」です。そのままでも遊べます（GMが、知られていない例外として扱います）。`, null, { id: 'incident-gap' }) : null,
  ];
}

function newAdventure(st, act, primary) {
  const ch = st.characters[st.pickChar];
  const world = ch ? st.worlds.get(ch.worldId ?? DEFAULT_WORLD) : null;
  const sc = st.scenarios.find((x) => x.id === st.pickScenario);
  const blocked = !ch || (st.issues.get(st.pickChar) ?? []).length > 0 || !sc;
  const again = sc && playedBy(st, ch, sc.id);
  const { need } = st;
  const T = st.store.tables;
  return h('section', { class: 'sheet new-adventure', id: 'new-adventure' },
    h('h2', {}, '新しい冒険'),
    need ? h('div', { class: 'next-story need' },
      h('p', {}, `『${need.title}』の舞台は「${need.world.title}」です。この世界のキャラクターがまだいないので、先に作ってください。`),
      btn('この世界のキャラクターを作る', () => act.createFor(need.world), { class: 'btn primary', id: 'btn-need' })) : null,
    h('div', { class: 'choose' }, characters(st, act), scenarios(st, act, ch, world, primary && !need)),
    beforeStart(st, act, ch, world),
    h('div', { class: `start-bar${primary && !blocked ? ' stick' : ''}` },
      btn(blocked ? '冒険を始める' : startLabel(ch, sc, again), act.startSession, { class: `btn${primary && !need && !blocked ? ' primary' : ''}`, id: 'btn-start', disabled: blocked || !!st.starting })),
    T && st.tables.canWrite !== false ? h('div', { class: 'start-note' },
      h('p', { class: 'hint' }, `友だちと遊ぶなら、このキャラクターとシナリオで卓を立てて、仲間を待ちます。${tableLine(st)}`),
      btn('みんなで遊ぶ卓を立てる', act.startTable, { id: 'btn-table', disabled: blocked || !!st.starting })) : null,
    T ? null : h('p', { class: 'hint' }, 'ほかの人と遊ぶ卓は、claude.ai でこのページを開いたときに使えます。'),
    !st.gm?.available ? h('p', { class: 'hint' }, `いまはGMのAIを使えません。${st.gm?.reason ?? ''}冒険を始めて画面を見ることはできます。`) : null);
}

/** 開いている卓がないときの1行。 */
const tableLine = (st) => (st.tables.loading ? 'いまある卓を確かめています…' : st.tables.rows.some((c) => c.status !== 'ended') ? '' : 'いま開いている卓はありません。');

// ---------- これまでの冒険 ----------

function pastRow(st, act, x) {
  const owed = unpaid(st, x);
  return h('div', { class: 'lib-item' },
    h('div', { class: 'who' }, h('b', {}, `${x.who}『${x.title}』`),
      h('span', {}, [x.ending ? `結末「${x.ending}」` : '終わり', when(x.at)].filter(Boolean).join(' ／ ')),
      owed || x.table ? h('span', { class: 'pills' }, owed ? pill('成長ポイントを受け取っていません', 'warn') : null, x.table ? pill('みんなの卓') : null) : null),
    h('div', { class: 'row-actions' },
      btn(owed ? '開いて受け取る' : '読み返す', () => act.open(x), { class: 'btn small' }),
      x.table ? null : twoStepButton('削除', '本当に削除', () => act.removeSession(x.id))));
}

function past(st, act, done) {
  if (!done.length) return null;
  const owed = done.filter((x) => unpaid(st, x)).length;
  return h('details', { class: 'sheet shelf', 'data-key': 'past' },
    h('summary', {}, `これまでの冒険（${done.length}）`, owed ? pill('成長ポイントを受け取っていない冒険があります', 'warn') : null),
    h('div', { class: 'library' }, done.map((x) => pastRow(st, act, x))));
}

/** 加われないほかの人の卓（満席・終わったもの）。読むことはできる。 */
function others(act, rows) {
  if (!rows.length) return null;
  return h('details', { class: 'sheet shelf', 'data-key': 'others' },
    h('summary', {}, `ほかの人の卓（${rows.length}）`),
    h('div', { class: 'library' }, rows.map((c) => h('div', { class: 'lib-item' },
      h('div', { class: 'who' }, h('b', {}, `『${c.title}』`), h('span', {}, [namesOf(c).join('・'), c.ending ? `結末「${c.ending}」` : '満席', when(c.updatedAt)].filter(Boolean).join(' ／ '))),
      h('div', { class: 'row-actions' }, btn('読む', () => act.open({ id: c.id, table: true }), { class: 'btn small' }))))));
}
const namesOf = (c) => Object.values(c.people ?? {}).filter(Boolean).map(nameOf);

/**
 * 冒険の一覧。st は画面の状態（main.mjs の st）、act は操作（main.mjs の lobbyAct）。
 * 青いボタンは1つだけ：新しい冒険を選び始めたら（st.touched）「始める」、そうでなければ「続ける」か入口のいちばん上。
 */
export function renderLobby(st, act) {
  const mine = myAdventures(st);
  const live = mine.filter((x) => x.status !== 'ended');
  const newcomer = isNewcomer(st);
  const primary = st.touched || (!newcomer && !live.length);
  const theirs = st.tables.rows.filter((c) => !mySeat(st, c));
  const open = theirs.filter((c) => c.status !== 'ended' && namesOf(c).length < (c.players?.max ?? 4));
  const { error, stale, canWrite } = st.tables;
  return h('div', { class: 'hall' },
    st.lobbyMsg ? h('p', { class: `status${st.lobbyBad ? ' error' : ''}` }, st.lobbyMsg) : null,
    st.readFailed ? h('p', { class: 'status error' }, '保存したキャラクターや冒険を読み込めませんでした。消えてはいません。少し待ってから、ページを開き直してください。') : null,
    newcomer ? welcome(st, act, !primary) : null,
    live.length ? resume(act, live, !primary) : null,
    st.store.tables && (open.length || error || stale || canWrite === false) ? h('section', { class: 'sheet' }, renderTables(st.store.tables, { ...st.tables, rows: open }, act.enterTable)) : null,
    newAdventure(st, act, primary),
    past(st, act, mine.filter((x) => x.status === 'ended')),
    others(act, theirs.filter((c) => !open.includes(c))));
}
