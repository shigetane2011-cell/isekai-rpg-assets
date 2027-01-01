// 冒険の一覧：誘われている卓、はじめての人の入口、続きから、新しい冒険、これまでの冒険。
import { h, twoStepButton } from '../dom.mjs';
import { makerSeen } from '../adapters/store.mjs';
import { incidentsOf, incidentIdsOf } from '../../engine/incident.mjs';
import { thumbImg, characterArt } from '../art.mjs';
import { unsavedSheet } from '../charcreator/main.mjs';
import { renderTables } from './room.mjs';
import { DEFAULT_WORLD, WEIGHT } from '../catalog.mjs';

const RESUME = 3; // 「続きから」に大きく出す数
const MANY = 10; // 残りのポイントがこれより多ければ、割り振りの途中とみなして知らせる
const FRESH = 14 * 86400000; // これより長く動きのない卓は、「仲間を集めています」と大きく出さない
/** 一度に出す札の数。これより多ければ、はじめの何枚かと、いま選んでいるものだけを出す。 */
const room = () => (matchMedia('(max-width: 640px)').matches ? 3 : 5);

const btn = (label, onclick, attrs = {}) => h('button', { type: 'button', class: 'btn', onclick, ...attrs }, label);
const blue = (on, size = '') => `btn${size}${on ? ' primary' : ''}`;
const pill = (text, tone = '') => h('span', { class: `pill ${tone}` }, text);
/** 途中で折り返さない、ひとまとまりの文。狭い画面でも、言葉の切れ目で折り返す。 */
const seg = (text) => h('span', { class: 'seg' }, text);
const segs = (...texts) => h('span', {}, texts.map(seg));
const facts = (...xs) => xs.filter(Boolean).flatMap((t, i) => (i ? [' ／ ', seg(t)] : [seg(t)]));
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

const newest = (a, b) => String(b.at ?? '').localeCompare(String(a.at ?? ''));
/** その卓の、自分の席。なければ undefined。 */
const mySeat = (st, card) => Object.entries(card.people ?? {}).find(([, p]) => p?.by?.includes(st.store.tables?.me.id));

/** 自分の冒険（ひとり旅と、自分の席のある卓）を、同じ形にそろえて新しい順に。 */
function myAdventures(st) {
  const solo = st.sessions.map((x) => ({
    id: x.id, table: false, pcId: x.pcId, who: x.pcName || '名前なし', title: x.scenarioTitle, scenarioId: x.scenarioId, status: x.status, ending: x.ending, unwritten: x.unwritten,
    place: x.place, time: x.time, art: x.art, last: x.last, at: x.updatedAt, turn: false,
    sample: x.pcId === null, orphan: !!x.pcId && !st.readFailed && !st.characters.some((c) => c.id === x.pcId),
  }));
  const tables = st.tables.rows.flatMap((c) => {
    const [seat, me] = mySeat(st, c) ?? [];
    return seat ? [{ id: c.id, table: true, who: nameOf(me), title: c.title, status: c.status, ending: c.ending, place: c.location, art: c.cover, last: c.last, at: c.updatedAt, turn: !!c.waiting?.includes(seat) }] : [];
  });
  return [...solo, ...tables].sort(newest);
}

/** 途中で抜けた卓。自分の席はもうないので、登録票に残った記録から見つける。何人も抜けた卓なら、最後に抜けた人の分。 */
function partedTables(st) {
  return st.tables.rows.filter((c) => !mySeat(st, c)).flatMap((c) => {
    const [x] = st.characters.flatMap((ch) => (ch.chronicle ?? []).filter((r) => r.sid === c.id).map((r) => ({ pcId: ch.id, who: nameOf(ch), at: r.at, id: c.id, table: true, parted: true, title: c.title }))).sort(newest);
    return x ? [x] : [];
  });
}

/** そのキャラクターの冒険か。卓の札と前の版の一覧には登録票のidがないので、残った記録か名前で見分ける。 */
const isOf = (x, ch) => (x.pcId ? x.pcId === ch.id : (!!x.table && !!ch.chronicle?.some((r) => r.sid === x.id)) || (x.who === nameOf(ch) && (x.pcId === undefined || !ch.id)));
/** そのキャラクターの、終わっていない冒険。 */
export const goingOn = (st, ch) => (ch ? myAdventures(st).filter((x) => x.status !== 'ended' && isOf(x, ch)) : []);

/** 終わったのに（途中で抜けたのに）、まだ成長ポイントを受け取っていない冒険か。登録票から消した人の分は、受け取れないので数えない。 */
function unpaid(st, x) {
  const ch = (x.parted || x.status === 'ended') && st.characters.find((c) => c.id && isOf(x, c));
  return !!ch && !(ch.history ?? []).some((r) => r.sid === x.id);
}

/**
 * 一覧に出すものを振り分ける。lead は、いちばん押してほしいもの（青いボタンを付けるのは、ここだけ）：
 *   'start' 新しい冒険　'invite' 誘われている卓　'welcome' 入口　そのほかは、続きからの行のid
 */
function survey(st) {
  const mine = myAdventures(st);
  const parted = partedTables(st);
  const live = mine.filter((x) => x.status !== 'ended');
  const done = [...mine.filter((x) => x.status === 'ended'), ...parted].sort(newest);
  const owed = st.gm?.available ? done.filter((x) => unpaid(st, x)).slice(0, RESUME) : []; // AIを使えない間は、受け取りようがない
  const own = st.readFailed || st.characters.some((c) => !c._sample);
  const newcomer = !own && !live.length && !mine.some((x) => x.table);
  const theirs = st.tables.rows.filter((c) => !mySeat(st, c));
  const seats = theirs.filter((c) => c.status !== 'ended' && namesOf(c).length < (c.players?.max ?? 4));
  const left = (c) => parted.some((x) => x.id === c.id);
  const invite = st.tables.canWrite === false ? null : seats.find((c) => c.status === 'lobby' && !left(c) && Date.now() - new Date(c.updatedAt ?? 0) < FRESH) ?? null;
  const last = [...owed.slice(0, 1), ...live.slice(0, 1)].sort(newest)[0];
  return {
    live, done, owed, own, newcomer, invite, seats: seats.filter((c) => c !== invite), full: theirs.filter((c) => !seats.includes(c) && !left(c)),
    lead: st.touched ? 'start' : invite ? 'invite' : last?.id ?? (newcomer ? 'welcome' : 'start'),
  };
}

/** 見出しに出す文。 */
export function lobbyHead(st) {
  const { newcomer, live } = survey(st);
  if (newcomer) return { title: '転生者の卓', lead: 'AIのゲームマスターと進める、異世界転生の物語。' };
  return { title: '冒険', lead: live.length ? '途中の冒険を続けるか、新しい冒険を始めます。' : 'だれで、どのシナリオを遊ぶかを選びます。' };
}

// ---------- 誘われている卓、入口、続きから ----------

/** 仲間を集めている、ほかの人の卓。誘われて開いた人が、まず押すもの。 */
function inviteCall(st, act, c, primary) {
  const sample = st.characters.find((x) => x._sample && (x.worldId ?? DEFAULT_WORLD) === c.worldId);
  const someone = st.characters.some((x) => !x._sample);
  return h('section', { class: 'sheet invite-call table-item', id: 'invite-call', 'aria-label': '仲間を募集している卓' },
    thumbImg(c.cover),
    h('div', { class: 'invite-text' },
      h('h2', {}, segs(`${nameOf(c.people?.[c.host] ?? Object.values(c.people ?? {}).find(Boolean))}が、`, '仲間を集めています')),
      h('h3', {}, `『${c.title}』`),
      h('p', { class: 'meta' }, facts(c.worldTitle, `いま${namesOf(c).length}人（${c.players?.max ?? 4}人まで）`, c.pvp && c.pvp !== 'off' ? '参加者どうしで争えます' : '')),
      c.summary ? h('p', {}, c.summary) : null,
      h('p', { class: 'hint' }, `加わるキャラクターは、次の画面で選びます。${someone ? '' : sample ? `まだいなければ、見本の${nameOf(sample)}でも加われます。` : 'まだいなければ、そこから作れます。'}`),
      h('div', { class: 'row-actions' }, btn('この卓に加わる', () => act.enterTable(c.id), { class: blue(primary, ' large'), id: 'btn-join' }))));
}

function welcome(st, act, primary) {
  const draft = unsavedSheet();
  const way = (label, note, onclick, main = false) => h('div', { class: 'entry-way' }, btn(label, onclick, { class: blue(main && primary, ' large') }), h('p', { class: 'hint' }, note));
  return h('section', { class: 'sheet welcome', 'aria-label': 'はじめての方へ' },
    thumbImg('hero_reborn'),
    h('h2', {}, 'はじめての方へ'),
    h('p', {}, '別の世界に生まれ変わった主人公になって、冒険をするページです。', h('br'), 'したいことを文章で書くと、AIがその結果と物語の続きを語ります。ルールを知らなくても遊べます。'),
    draft ? h('div', { class: 'draft-note' },
      h('p', {}, h('b', {}, `「${draft.name}」が作りかけです。`), '登録票で保存すると、この人で冒険に出られます。'),
      btn('登録票で続ける', act.openSheet, { class: blue(primary), id: 'btn-draft' })) : null,
    st.starters?.length ? h('div', { class: 'starters' },
      h('h3', {}, '用意した主人公で、すぐ遊ぶ'),
      st.starters.length > 2 ? h('p', { class: 'hint' }, h('a', { href: '#own-hero', onclick: (e) => { e.preventDefault(); document.getElementById('own-hero').scrollIntoView({ block: 'start' }); } }, '自分で作る人は、こちら')) : null,
      h('div', { class: 'starter-list' }, st.starters.map((x) => starter(x, act))),
      h('p', { class: 'hint' }, '途中でやめても、続きから遊べます。用意した主人公には、冒険で得た物や成長は残りません。')) : null,
    h('div', { class: 'entry-own', id: 'own-hero' }, h('h3', {}, '自分の主人公を作る'),
      h('div', { class: 'entry-ways' },
        way(segs('転生ガチャで', '主人公を作る'), 'どんな人に生まれ変わるかを、くじで引きます。能力や持ち物は、AIに決めてもらえます。', act.gacha, !draft),
        way('自分で考えて作る', '白紙の登録票に、名前や能力をひとつずつ書きこみます。', act.blank))));
}

/** すぐ遊べる世界の札。世界、主人公、最初の話を1枚で見せる。狭い画面では、主人公の紹介は最初の一文だけを出し、続きを畳んでおく。 */
function starter({ hero, world, story }, act) {
  const concept = String(hero.concept ?? '');
  const first = matchMedia('(max-width: 960px)').matches ? concept.match(/^(?:「[^」]*」|[^「。])*。/)?.[0] ?? concept : concept;
  const rest = concept.slice(first.length).trim();
  return h('article', { class: 'starter' },
    thumbImg(world.backgrounds?.[0] ?? story.cover),
    h('div', { class: 'starter-text' },
      h('p', { class: 'pills' }, WEIGHT[world.weight] ? pill(WEIGHT[world.weight]) : null, h('span', { class: 'meta' }, world.genre)),
      h('h4', {}, world.title),
      h('p', {}, story.summary),
      h('div', { class: 'starter-hero' }, thumbImg(characterArt(hero, world)), h('p', {}, h('b', {}, hero.name), first),
        rest ? h('details', { 'data-key': `hero-${world.id}` }, h('summary', {}, '続きを読む'), h('p', {}, rest)) : null)),
    btn(`${hero.name}で遊ぶ`, () => act.trySample(world.id), { id: `btn-try-${world.id}` }));
}

const STATE = { lobby: ['仲間を集めている', 'good'], down: ['倒れている', 'bad'] };

function resumeItem(act, x, main) {
  const [label, tone] = STATE[x.status] ?? [];
  const pills = [x.turn ? pill('あなたの番', 'warn') : null, label ? pill(label, tone) : null, x.table ? pill('みんなの卓') : null, x.sample ? pill('見本の人') : null, x.orphan ? pill('登録票なし（記録は残りません）') : null].filter(Boolean);
  return h('article', { class: `resume-item${x.table ? ' table-item' : ''}` },
    thumbImg(x.art) ?? initial(x.who),
    h('div', { class: 'resume-text' },
      h('h3', {}, x.who, h('span', {}, `『${x.title}』`)),
      pills.length ? h('p', { class: 'pills' }, pills) : null,
      h('p', { class: 'meta' }, facts(x.place, x.time, when(x.at))),
      x.last ? h('p', { class: 'last-line' }, x.last) : null),
    h('div', { class: 'row-actions' },
      btn('続ける', () => act.open(x), { class: blue(main), 'aria-label': `${x.who}の『${x.title}』を続ける` }),
      x.table ? null : twoStepButton('削除', '本当に削除', () => act.removeSession(x.id))));
}

const WRAPPING = 'まとめています…';

/** 終わった（途中で抜けた）のに、まだ成長ポイントを受け取っていない冒険。 */
function owedItem(st, act, x, main) {
  const busy = st.wraps.has(x.id);
  return h('article', { class: 'owed-item' },
    h('div', { class: 'resume-text' },
      h('h3', {}, x.who, h('span', {}, `『${x.title}』`)),
      h('p', { class: 'meta' }, facts(x.parted ? '途中で抜けた冒険' : x.ending ? `結末「${x.ending}」` : '終わった冒険', when(x.at))),
      h('p', {}, busy ? segs(WRAPPING, '終わると、成長ポイントと記録が登録票に入ります。') : x.unwritten ? segs('最後の場面が、', 'まだ書かれていません。', '開くと、GMに書いてもらえます。') : segs('成長ポイントを、', 'まだ受け取っていません。'))),
    btn(busy ? '開く' : '開いて受け取る', () => act.receive(x), { class: blue(main && !busy), 'aria-label': `${x.who}の『${x.title}』を${busy ? '開く' : '開いて受け取る'}` }));
}

function resume(st, act, { live, owed, lead }) {
  if (!live.length && !owed.length) return null;
  const item = (x) => resumeItem(act, x, x.id === lead);
  const rest = live.slice(RESUME);
  return h('section', { class: 'sheet resume', id: 'resume', 'aria-label': '続きから' },
    h('h2', {}, '続きから'),
    owed.map((x) => owedItem(st, act, x, x.id === lead)),
    live.slice(0, RESUME).map(item),
    rest.length ? h('details', { 'data-key': 'resume-rest' }, h('summary', {}, `ほかの途中の冒険（${rest.length}）`), rest.map(item)) : null);
}

/** 見本の人で遊び始めたあとも、自分の人を作る道を残しておく。 */
const ownCall = (act) => h('section', { class: 'sheet own-call' },
  h('p', {}, h('b', {}, '次は、自分のキャラクターで。'), '冒険で得た物や成長を、次の冒険へ持っていけます。'),
  btn('転生ガチャで自分の主人公を作る', act.gacha, { id: 'btn-own' }));

// ---------- 新しい冒険 ----------

/** 絵のない人の札に、絵の代わりに出す頭文字。 */
const initial = (name) => h('span', { class: 'thumb initial', 'aria-hidden': 'true' }, [...name][0]);

/** 使っていないポイントの印。冒険でもらった分だけなら「成長ポイント」と呼ぶ。まだ冒険をしていない人の、作るときの端数には何も言わない。 */
function pointsMark(st, i) {
  const left = st.unspent.get(i) ?? 0;
  const grown = (st.characters[i].history ?? []).reduce((n, x) => n + (Number(x.points) || 0), 0);
  return left > 0 && left <= grown ? pill(`成長ポイント${left}`, 'good') : left > (grown ? 0 : MANY) ? pill(`残り${left}pt`, 'warn') : null;
}

const artOf = (st, ch) => characterArt(ch, st.worlds.get(ch.worldId ?? DEFAULT_WORLD));

function characterPick(st, act, i, unsaved, alike) {
  const ch = st.characters[i];
  const issues = st.issues.get(i) ?? [];
  const radio = h('input', { type: 'radio', name: 'pick-char', id: `pc-${i}`, checked: st.pickChar === i });
  radio.addEventListener('change', () => act.pickCharacter(i));
  const world = st.worlds.get(ch.worldId ?? DEFAULT_WORLD);
  const on = goingOn(st, ch)[0];
  const dirty = !!ch.id && unsaved?.id === ch.id;
  const points = ch._sample || dirty ? null : pointsMark(st, i); // 直している間は、保存してある分の残りを言っても合わない
  // その場でできること。札の中では、どちらか1つだけ
  const step = points ? btn('ポイントを使う', () => act.spend(ch), { class: 'btn small', id: `btn-spend-${i}`, 'aria-label': `${nameOf(ch)}のポイントを使う` })
    : dirty ? btn('保存して使う', act.saveAndUse, { class: 'btn small', id: 'btn-save-use' }) : null;
  const marks = [ch._sample ? pill('見本の人') : null, on ? pill(`冒険の途中（${on.title}）`, 'warn') : null, points, dirty ? pill('保存していない変更があります', 'warn') : null].filter(Boolean);
  return h('label', { class: `pick${st.pickChar === i ? ' selected' : ''}`, for: `pc-${i}` },
    thumbImg(artOf(st, ch)) ?? initial(nameOf(ch)),
    alike ? h('span', { class: 'pick-mark', 'aria-hidden': 'true' }, [...nameOf(ch)][0]) : null,
    h('span', { class: 'pick-title' }, radio, nameOf(ch)),
    marks.length ? h('span', { class: 'pills' }, marks, step) : null,
    h('span', { class: 'meta' }, facts(world?.title, ch.chronicle?.length ? `冒険${ch.chronicle.length}回。前回は「${ch.chronicle.at(-1).title}」` : null)),
    ch.concept ? h('span', { class: 'pick-desc' }, ch.concept.length > 60 ? `${ch.concept.slice(0, 59)}…` : ch.concept) : null,
    issues.length ? h('span', { class: 'pick-warn' }, `${issues[0]}${issues.length > 1 ? `（ほかに${issues.length - 1}件）` : ''}`) : null);
}

function characters(st, act, newcomer) {
  const unsaved = unsavedSheet();
  const n = st.characters.length;
  const most = room();
  const shown = [...st.characters.keys()].filter((i) => n <= most || st.allChars || i < most - 1 || i === st.pickChar || (unsaved?.id && st.characters[i].id === unsaved.id));
  const arts = shown.map((i) => artOf(st, st.characters[i]));
  return h('div', {},
    h('h3', {}, 'キャラクター'),
    h('div', { class: 'picks' },
      unsaved && !unsaved.id && !newcomer ? h('div', { class: 'pick draft' }, initial(unsaved.name),
        h('span', { class: 'pick-title' }, `作りかけの「${unsaved.name}」`),
        h('span', { class: 'pick-desc' }, 'まだ保存していません。登録票で保存すると、ここで選べます。'),
        h('span', {}, btn('登録票で続ける', act.openSheet, { class: 'btn small', id: 'btn-draft' }))) : null,
      shown.map((i, k) => characterPick(st, act, i, unsaved, !!arts[k] && arts.indexOf(arts[k]) !== arts.lastIndexOf(arts[k]))),
      shown.length < n ? btn(`ほかの人も見る（${n - shown.length}人）`, act.showAllChars, { class: 'btn more' }) : null,
      btn('＋ 新しいキャラクターを作る', act.newCharacter, { class: 'btn add', id: 'btn-new-char' })));
}

/** 前に遊んだことのあるシナリオか。見本の人には記録が残らないので、終わった冒険の一覧からも探す。 */
const playedBy = (st, ch, id) => !!ch?.chronicle?.some((r) => r.scenarioId === id) || myAdventures(st).some((x) => x.status === 'ended' && x.scenarioId === id && isOf(x, ch));

/** この人の続きの話、まだ遊んでいないもの、ほかの人の続きの話、遊んだもの、の順に。 */
export function scenarioOrder(st, ch) {
  const rank = (sc) => (playedBy(st, ch, sc.id) ? 3 : !sc.sequel?.pcId ? 1 : sc.sequel.pcId === ch?.id ? 0 : 2);
  return [...st.scenarios].sort((a, b) => rank(a) - rank(b));
}

/** だれの続きの話か。その人が登録票にいれば、いまの名前で呼ぶ。 */
const sequelName = (st, q) => st.characters.find((c) => c.id && c.id === q.pcId)?.name || q.pcName || '名前なし';
const sequelPill = (st, q) => (q?.pcId || q?.pcName ? pill(`${sequelName(st, q)}の続きの話`) : null);

/** 札の中に置く、直す画面への道。 */
const mend = (text, label, onclick, id) => h('span', { class: 'mend' }, h('span', {}, text), btn(label, onclick, { class: 'btn small', id }));
const FAULTS = (n) => `直したほうがよい所が${n}件あります。`;
const UNSAVED = '保存していない変更があります。いま遊べるのは、保存してある版です。';

function scenarioPick(st, act, sc, ch, world) {
  const incident = incidentNames(world, incidentIdsOf(world, sc));
  const radio = h('input', { type: 'radio', name: 'pick-sc', id: `sc-${sc.id}`, checked: st.pickScenario === sc.id });
  radio.addEventListener('change', () => act.pickScenario(sc.id));
  const { min, max } = sc.players;
  const go = () => act.mendScenario(sc.worldId, sc.id); // 舞台の世界が消えていても開ける
  return h('label', { class: `pick wide-pick${st.pickScenario === sc.id ? ' selected' : ''}`, for: `sc-${sc.id}` },
    thumbImg(sc.cover),
    h('span', { class: 'pick-title' }, radio, sc.title),
    h('span', { class: 'pills' }, playedBy(st, ch, sc.id) ? pill('遊んだ', 'good') : null, sequelPill(st, sc.sequel), h('span', { class: 'meta' }, max > min ? `${min}〜${max}人` : `${max}人`)),
    incident ? h('span', { class: 'meta' }, `起きている異変：${incident}`) : null,
    makerSeen.has(sc.id) ? h('span', { class: 'pick-warn' }, '制作者として中身を見たシナリオです') : null,
    h('span', { class: 'pick-desc' }, sc.summary),
    st.drafts.scenario.some((x) => x.base === sc.id) ? mend(UNSAVED, '保存しに行く', go, `btn-mend-${sc.id}`) : sc.faults ? mend(FAULTS(sc.faults), '見に行く', go, `btn-mend-${sc.id}`) : null);
}

const incidentNames = (world, ids) => incidentsOf(world).filter((x) => ids.includes(x.id)).map((x) => x.name).join('＋');

/** まだ保存していないシナリオの下書き。 */
const draftPick = (st, act, x, world, primary) => h('div', { class: 'pick draft' },
  h('span', { class: 'pick-title' }, `下書きの『${x.data.title || '題名のないシナリオ'}』`),
  sequelPill(st, x.data.sequel) ? h('span', { class: 'pills' }, sequelPill(st, x.data.sequel)) : null,
  h('span', { class: 'pick-desc' }, 'まだ保存していません。保存すると、ここで選べます。'),
  h('span', {}, btn('下書きを開く', () => act.mendScenario(world.id, x.key), { class: blue(primary, ' small') })));

/** 前の冒険の続きの話を作る札。again は、遊び終えたシナリオを選んでいるとき（もう一度遊ぶより、続きを勧める）。 */
function nextStory(st, act, ch, world, primary, again) {
  const last = world ? lastStory(st, ch, world) : null; // 世界が見つからなければ、続きは作れない
  if (!last) return null;
  const make = (label, cls) => btn(label, () => act.nextStory(ch, last, world.id), { class: cls, id: 'btn-next-story' });
  const box = (...body) => h('div', { class: `next-story${again ? ' main' : ''}` }, body);
  // もう作ってあれば、並びの先頭に出ている。もう1本作る道は、小さく残す
  const mine = (sc) => sc.sequel?.pcId === ch.id && sc.sequel.title === last.title;
  const made = st.scenarios.find((sc) => mine(sc) && !playedBy(st, ch, sc.id));
  const draft = st.drafts.scenario.find((x) => !x.base && mine(x.data));
  if (made || draft) {
    const more = make(again ? 'もう1本作る' : `「${last.title}」の続きを、もう1本作る`, 'btn small');
    return !again ? h('div', { class: 'row-actions' }, more) : box(h('p', {}, `続きの話『${made?.title ?? (draft.data.title || '題名のないシナリオ')}』${made ? 'ができています。' : 'の下書きがあります。'}`),
      h('div', { class: 'row-actions' }, made ? btn('この話を選ぶ', () => act.pickScenario(made.id), { class: blue(primary), id: 'btn-sequel' }) : btn('下書きを開く', () => act.mendScenario(world.id, draft.key), { class: blue(primary) }), more));
  }
  const promise = last.threads?.[0];
  return box(h('p', {}, h('b', {}, `「${last.title}」の続きを遊ぶ`)),
    h('p', { class: 'hint' }, `${nameOf(ch)}が会った人や残した約束${promise ? `（${promise}）` : ''}を引き継いだ、新しいシナリオをAIに作ってもらえます。`),
    make('この続きの話を作る', blue(primary && again)));
}

/** 続きを作るもとの記録。遊び終えたシナリオを選んでいれば、その回の。 */
const lastStory = (st, ch, world) => ch?.chronicle?.findLast((r) => r.scenarioId === st.pickScenario) ?? ch?.chronicle?.findLast((r) => r.worldId === world?.id);

/** 舞台の世界に、保存していない変更や、点検で見つかった問題があるとき。 */
function worldMend(st, act, world) {
  const go = () => act.mendWorld(world.id);
  const note = (text, label) => h('div', { class: 'world-mend' }, mend(`世界「${world.title}」に、${text}`, label, go, 'btn-mend-world'));
  return st.drafts.world.some((x) => x.base === world.id) ? note(UNSAVED, '保存しに行く') : world.faults ? note(FAULTS(world.faults), '見に行く') : null;
}

function scenarios(st, act, ch, world, primary) {
  const order = scenarioOrder(st, ch);
  const most = room();
  const shown = order.filter((sc, i) => order.length <= most || st.allScenarios || i < most - 1 || sc.id === st.pickScenario);
  const drafts = world ? st.drafts.scenario.filter((x) => !x.base && x.data.worldId === world.id) : [];
  const swapped = st.want && !st.need && world && st.want.worldId !== world.id && order.length > 0;
  const make = (label, cls) => btn(label, () => act.makeScenario(world.id), { class: cls, id: 'btn-make-scenario' });
  return [
    h('h3', {}, 'シナリオ', world ? h('span', { class: 'meta' }, world.title) : null),
    world ? worldMend(st, act, world) : null,
    swapped ? h('p', { class: 'hint', id: 'swapped' }, '世界が違うので、シナリオを選び直しました。') : null,
    order.length || drafts.length ? h('div', { class: 'picks' },
      drafts.map((x, i) => draftPick(st, act, x, world, primary && !order.length && !i)),
      shown.map((sc) => scenarioPick(st, act, sc, ch, world)),
      shown.length < order.length ? btn(`ほかのシナリオも見る（${order.length - shown.length}本）`, act.showAllScenarios, { class: 'btn more' }) : null) : null,
    !world || order.length ? null : drafts.length ? h('div', { class: 'row-actions' }, make('別のシナリオをAIに作ってもらう', 'btn small'))
      : h('div', { class: 'next-story' }, h('p', {}, 'この世界のシナリオは、まだありません。'), make(segs('この世界のシナリオを', 'AIに作ってもらう'), blue(primary)))];
}

/** 始める前に知っておくとよいことを、ボタンのそばに出す。 */
function beforeStart(st, act, ch, world, primary) {
  const issues = st.issues.get(st.pickChar) ?? [];
  const name = nameOf(ch);
  const note = (text, button = null, id = null) => h('div', { class: 'start-note', id }, h('p', { class: 'hint' }, text), button);
  const fix = (id = null) => btn('登録票を開いて直す', () => act.fix(ch), { class: blue(primary, ' small'), id });
  if (!ch) return [note('キャラクターを選ぶと始められます。', null, 'start-why')];
  if (!world) return [note(`「${name}」の世界が見つかりません。登録票で世界を選び直すと始められます。`, fix(), 'start-why')];
  if (issues.length) return [note(`「${name}」は、このままでは冒険に出られません（${issues[0]}）。`, ch._sample ? null : fix('btn-fix-sheet'), 'start-why')];
  const sc = st.scenarios.find((x) => x.id === st.pickScenario);
  if (!sc) {
    return [note(st.drafts.scenario.some((x) => !x.base && x.data.worldId === world.id) ? '下書きのシナリオを保存すると、始められます。'
      : `「${world.title}」のシナリオがまだないので、始められません。シナリオを作ると、ここで選べるようになります。`, null, 'start-why')];
  }
  // だれかの続きの話を、別の人で遊ぼうとしているとき
  const heir = sc.sequel?.pcId && sc.sequel.pcId !== ch.id ? st.characters.findIndex((c) => c.id === sc.sequel.pcId) : -1;
  // 想定と違う異変の話でも遊べる。食い違いだけ知らせる
  const happening = incidentIdsOf(world, sc);
  const meant = ch.incident && happening.length && !happening.includes(ch.incident) ? incidentNames(world, [ch.incident]) : '';
  return [
    ch._sample ? note(`${name}は見本の人なので、冒険で得た物や成長は残りません。途中でやめても、続きから遊べます。`) : null,
    unsavedSheet()?.id === (ch.id ?? '') ? note(`「${name}」の登録票に、保存していない変更があります。このまま始めると、その変更は入りません。`) : null,
    heir >= 0 ? note(`この話は、${sequelName(st, sc.sequel)}の${sc.sequel.title ? `『${sc.sequel.title}』` : '前の冒険'}の続きです。`, btn(`${sequelName(st, sc.sequel)}に替える`, () => act.pickCharacter(heir), { class: 'btn small', id: 'btn-heir' })) : null,
    meant ? note(`このキャラクターは「${meant}」に関わる人として作られています。このシナリオで起きているのは「${incidentNames(world, happening)}」です。そのままでも遊べます（GMが、知られていない例外として扱います）。`, null, 'incident-gap') : null,
  ];
}

/** 選んだ内容で始めるところ。ひとりで始めるか、卓を立てて仲間を待つか。 */
function startBox(st, act, ch, world, primary, again) {
  const sc = st.scenarios.find((x) => x.id === st.pickScenario);
  const blocked = !ch || (st.issues.get(st.pickChar) ?? []).length > 0 || !sc;
  const T = st.store.tables;
  return h('div', { class: 'start-box', id: 'start-box' },
    blocked ? null : h('p', { class: 'start-who' }, '遊ぶキャラクター：', h('b', {}, nameOf(ch))),
    beforeStart(st, act, ch, world, primary),
    again ? h('p', { class: 'hint' }, 'もう一度遊ぶと、前に遊んだときの出来事は、なかったこととして始まります。') : null,
    h('div', { class: 'row-actions' },
      btn(blocked ? '冒険を始める' : segs('ひとりで', `『${sc.title}』を`, again ? 'もう一度遊ぶ' : '始める'), act.startSession, { class: blue(primary && !blocked && !(again && lastStory(st, ch, world)), again ? '' : ' large'), id: 'btn-start', disabled: blocked || !!st.starting }),
      T && st.tables.canWrite !== false ? btn('みんなで遊ぶ卓を立てる', act.startTable, { id: 'btn-table', disabled: blocked || !!st.starting }) : null),
    h('p', { class: 'hint' }, T ? segs('卓を立てると、友だちを招いて一緒に遊べます。', tableLine(st)) : 'ほかの人と遊ぶ卓は、claude.ai でこのページを開いたときに使えます。'),
    !st.gm?.available ? h('p', { class: 'hint' }, `いまはGMのAIを使えません。${st.gm?.reason ?? ''}冒険を始めて画面を見ることはできます。`) : null);
}

function newAdventure(st, act, { newcomer, lead }) {
  const ch = st.characters[st.pickChar];
  const world = ch ? st.worlds.get(ch.worldId ?? DEFAULT_WORLD) : null;
  const { need } = st;
  const primary = lead === 'start' && !need;
  const again = !!st.pickScenario && playedBy(st, ch, st.pickScenario);
  const next = nextStory(st, act, ch, world, primary, again);
  const start = startBox(st, act, ch, world, primary, again);
  return h('section', { class: 'sheet new-adventure', id: 'new-adventure' },
    h('h2', {}, '新しい冒険'),
    need ? h('div', { class: 'next-story main need' },
      h('p', {}, `『${need.title}』の舞台は「${need.world.title}」です。この世界のキャラクターがまだいないので、先に作ってください。`),
      btn('この世界のキャラクターを作る', () => act.createFor(need.world), { class: 'btn primary', id: 'btn-need' })) : null,
    h('div', { class: 'choose' }, characters(st, act, newcomer), h('div', {}, scenarios(st, act, ch, world, primary), again ? [next, start] : [start, next])));
}

/** 開いている卓がないときの1行。 */
const tableLine = (st) => (st.tables.loading ? 'いまある卓を確かめています…' : st.tables.rows.some((c) => c.status !== 'ended') ? '' : 'いま開いている卓はありません。');

// ---------- これまでの冒険 ----------

function pastRow(st, act, x) {
  const owed = unpaid(st, x);
  const busy = st.wraps.has(x.id);
  return h('div', { class: 'lib-item' },
    h('div', { class: 'who' }, h('b', {}, `${x.who}『${x.title}』`),
      h('span', {}, [x.parted ? '途中で抜けた' : x.ending ? `結末「${x.ending}」` : '終わり', when(x.at)].filter(Boolean).join(' ／ ')),
      owed || x.table || x.sample ? h('span', { class: 'pills' }, busy ? pill(WRAPPING) : owed ? pill('成長ポイントを受け取っていません', 'warn') : null, x.table ? pill('みんなの卓') : null, x.sample ? pill('見本の人') : null) : null),
    h('div', { class: 'row-actions' },
      btn(busy ? '開く' : owed ? '開いて受け取る' : '読み返す', () => (owed ? act.receive(x) : act.open(x)), { class: 'btn small' }),
      x.table || busy ? null : twoStepButton('削除', '本当に削除', () => act.removeSession(x.id)))); // まとめている間に消すと、済んだときの保存で戻ってくる
}

const past = (st, act, done) => (done.length ? h('details', { class: 'sheet shelf', 'data-key': 'past' },
  h('summary', {}, `これまでの冒険（${done.length}）`),
  h('div', { class: 'library' }, done.map((x) => pastRow(st, act, x)))) : null);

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

/** 冒険の一覧。st は画面の状態（main.mjs の st）、act は操作（main.mjs の lobbyAct）。 */
export function renderLobby(st, act) {
  const s = survey(st);
  const { error, stale, canWrite } = st.tables;
  const tables = st.store.tables && (s.seats.length || error || stale || canWrite === false)
    ? h('section', { class: 'sheet' }, renderTables(st.store.tables, { ...st.tables, rows: s.seats }, act.enterTable)) : null;
  const door = s.newcomer ? welcome(st, act, s.lead === 'welcome') : [resume(st, act, s), s.own ? null : ownCall(act)];
  return h('div', { class: 'hall' },
    st.lobbyMsg ? h('p', { class: `status${st.lobbyBad ? ' error' : ''}` }, st.lobbyMsg) : null,
    st.readFailed ? h('p', { class: 'status error' }, '保存したキャラクターや冒険を読み込めませんでした。消えてはいません。少し待ってから、ページを開き直してください。') : null,
    s.invite ? inviteCall(st, act, s.invite, s.lead === 'invite') : null,
    door, tables,
    newAdventure(st, act, s),
    past(st, act, s.done),
    others(act, s.full));
}
