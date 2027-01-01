// 冒険の画面（1人用セッション）。
// 1回の行動の流れは turn.mjs、行動の欄は actbox.mjs、記録は log.mjs と view.mjs、横の欄は side.mjs、複数人の卓は table.mjs（進行）と party.mjs（画面）。
// 数値はすべてエンジンが決め、保存とAI呼び出しは app/adapters を通す。
import { h, $, ensureSeen, inView, askChoice, bringTo, notify, waitLine } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { listScenarios, getScenario, getWorld, listHeroes, backgrounds, DEFAULT_WORLD } from '../catalog.mjs';
import { createFor, openCharacter, startCreate, saveSheet, booted } from '../charcreator/main.mjs';
import { newScenarioFor, openScenario, scenarioState } from '../workshop/scenario.mjs';
import { openWorld, worldState } from '../workshop/world.mjs';
import { setHero } from '../hero.mjs';
import { go, setMark, currentView } from '../nav.mjs';
import { looksModern } from '../../engine/fate.mjs';
import { incidentIdsOf, withIncidents } from '../../engine/incident.mjs';
import { PAGE_ART, endingArt } from '../art.mjs';
import { validateCharacter, checkAs } from '../../engine/points.mjs';
import { checkRuleData, checkWorld, checkScenario } from '../../engine/validate.mjs';
import { rulesFor, initSession, currentLocation, wakeParty, hasHostile } from '../../engine/resolve.mjs';
import { takeOffer, passOffer, endHere, sceneOf } from '../../engine/improv.mjs';
import { coins, ledger } from '../../engine/gear.mjs';
import { createHome } from './homecoming.mjs';
import { pastOf, worldNews, lineOf, lastLine } from '../../engine/chronicle.mjs';
import { playTurn, tellAgain, tellOpening, plainOpening, canReopen, tellEnding, endEntry, summarize } from './turn.mjs';
import { wakeLine, foesLeft, firstMet } from './outcome.mjs';
import { openTable, createTable, writeError } from './table.mjs';
import { renderLobby, lobbyHead, goingOn, scenarioOrder } from './lobby.mjs';
import { renderRoom, backToTable } from './room.mjs';
import { partyPanel, othersLive, tableInput, tableTop, uiOf, nowOf, watchPage, newsText, mayMove } from './party.mjs';
import { duelHinted } from './clash-view.mjs';
import { useView, bubble, clashBody, actBody, endingBody, renderEntry, paragraphs } from './view.mjs';
import { actBox, closingCard, askEnd, watchBox, fitBox, foldBox, letGo, refocus, showEnd, writeIn, noteDraft, keepDraft, dropDraft, giveBack, recover } from './actbox.mjs';
import { logItems, logTop, soFar } from './log.mjs';
import { sideTop, selfPane, scenePane, worldPane } from './side.mjs';


const st = {
  ready: false,
  data: null,
  store: null,
  gm: null,
  scenarios: [],
  worlds: new Map(),   // id → ワールド（一覧の検証用）
  issues: new Map(),   // キャラクターの添字 → 作成ルール上の問題
  unspent: new Map(),  // キャラクターの添字 → 使っていないポイント
  // 一覧
  sessions: [],
  characters: [],
  pickChar: null,
  pickScenario: null,
  want: null,          // 本人が選んだシナリオ { id, worldId }。人を替えても、その世界で遊べるなら残す
  touched: false,      // 一覧で、新しい冒険のキャラクターかシナリオを選び始めたか
  allChars: false,     // キャラクターを全員出しているか
  allScenarios: false, // シナリオを全部出しているか
  drafts: { scenario: [], world: [] }, // 世界とシナリオの画面にある、保存していない下書きと変更
  need: null,          // 遊びたいシナリオの世界に、まだ誰もいない { world, title }
  readFailed: false,   // 保存したキャラクターか冒険を読めなかった
  lobbyMsg: '',
  lobbyBad: false,     // lobbyMsg が失敗の知らせか
  tables: { rows: [], loading: true, error: null, canWrite: null }, // 複数人の卓の一覧
  // 進行中
  table: null, // 複数人の卓を開いているとき、table.mjs の t
  joinPick: null,
  sid: null,
  s: null,
  rules: null,
  log: [],
  busy: false,
  ctl: null,
  live: null, // 処理中の表示 { action, phase, adj, rolls, outcome, narration }。描写だけを頼み直しているときは、その記録の番号 retell を持つ
  liveSince: 0, // 処理を始めた時刻（待っている秒数を出す）
  self: false, // 狭い画面で、自分の欄を下から出しているか
  error: '',
  home: null, // 終わった冒険の後始末 { key, trip, home }
  wraps: new Map(), // 冒険のid → まとめている最中のまま、画面を離れた後始末（st.home と同じ形）
  receive: null, // 成長ポイントを受け取りに開いた冒険のid。記録がそろったら、終わりの欄まで送る
  sentAt: 0, // 卓で行動を送った時刻
  follow: false, // 行動した後は、最後の記録を画面の上端に寄せて読ませる
  resume: null,
};

const root = () => $('#view-play');
const REROLL_LIMIT_MS = 90000; // 複数人の卓で、振り直すかを迷っていられる時間
let composing = false; // 日本語の変換中は、入力欄を作り直さない
let renderLater = false;

// ---------- 起動・一覧 ----------

export async function showPlay() {
  if (!st.ready) {
    root().replaceChildren(h('p', { class: 'hint' }, '読み込み中…'));
    try {
      const [{ data }, store, gm] = await Promise.all([loadRules(), createStore(), createGm()]);
      Object.assign(st, { data, store, gm, ready: true });
      root().addEventListener('compositionstart', () => { composing = true; });
      root().addEventListener('compositionend', () => { composing = false; if (renderLater) { renderLater = false; render(); } });
      watchBox();
      document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && st.self) showSelf(false); });
      watchTables();
    } catch (e) {
      root().replaceChildren(h('p', { class: 'status error' }, `読み込めませんでした：${e.message ?? e}`));
      return;
    }
  }
  if (st.resume) {
    const { sid, act, table } = st.resume;
    st.resume = null;
    if (table) await enterTable(sid); else await openSession(sid);
    if (st.s || st.table) { st.keepAct = act; const a = $('#act'); if (a && act) a.value = act; return; }
  }
  // 登録票へ持ち帰るところまで済んだ冒険は、ほかの画面から戻ってきたら、一覧から始める
  const finished = !st.table && !st.busy && st.s?.status === 'ended' && st.home?.home.done; // 最後の場面を書いてもらっている間は、そのまま待つ
  if ((!st.s && !st.table) || finished) { await openLobby(); if (finished) window.scrollTo({ top: 0, behavior: 'instant' }); return; }
  st.self = false;
  render();
  // 登録票でキャラクターを作って戻ってきたら、加わる欄の候補に出す
  if (st.table && !st.table.mySeat) { await loadCharacters(); render(); }
}

/** 帯の「冒険」をもう一度押したとき。冒険の一覧に戻る。 */
export async function playHome() {
  if (!st.ready || st.busy || st.live) return; // 行動の処理の途中では、離れない
  if (st.s || st.table) await openLobby();
}

/** ほかの画面から「このキャラクターで」「このシナリオで」遊びに来たとき。一覧で選んだ状態にする（始めるのは本人）。sample は、見本の人で遊ぶときの、その世界のid。 */
export async function playWith({ characterId = null, scenarioId = null, sample = null } = {}) {
  await go('play');
  if (!st.ready) return;
  if (st.busy || st.live) { notify('いまの行動の結果が出てから、もう一度押してください。'); return; }
  if (!(await openLobby())) return;
  const sc = scenarioId ? await getScenario(scenarioId) : null;
  const hero = characterId ?? sc?.sequel?.pcId; // だれかの続きの話なら、その人で
  let i = st.characters.findIndex((c) => (sample ? c._sample === sample : c.id && c.id === hero));
  if (i < 0 && sc) { // その舞台で遊べる人を選んでおく。いま選んでいる人が遊べるなら、そのまま
    const fits = [st.pickChar, ...st.characters.keys()].filter((k) => (st.characters[k]?.worldId ?? DEFAULT_WORLD) === sc.worldId);
    i = fits.find((k) => !st.issues.get(k)?.length) ?? fits[0] ?? -1;
    if (i < 0) {
      const world = await getWorld(sc.worldId);
      if (world) st.need = { world: withIncidents(world, incidentIdsOf(world, sc)), title: sc.title };
    }
  }
  Object.assign(st, { touched: true, want: sc ? { id: sc.id, worldId: sc.worldId } : null });
  await pickCharacter(i < 0 ? st.pickChar : i);
  // 狭い画面では、選んだ札が並んだ下に始めるボタンがあるので、そこまで送る
  if (matchMedia('(max-width: 960px)').matches && !st.need) bringTo($('#start-box'), 'end'); else bringTo($('#new-adventure'));
}

/** 登録票から、その人の途中の冒険の続きへ。x は { id, table }。 */
export async function resumeAdventure(x) {
  await go('play');
  if (!st.ready || (st.table?.sid ?? st.sid) === x.id) return; // もう開いていれば、そのまま見せる
  if (st.busy || st.live) { notify('いまの行動の結果が出てから、もう一度押してください。'); return; }
  if (await openLobby()) await lobbyAct.open(x);
}

/** 登録票で、キャラクターと一緒にその冒険も消すとき。開いたままなら、一覧に戻しておく。 */
export async function removeAdventure(store, id) {
  await store.sessions.remove(id);
  dropDraft(id);
  if (st.sid === id) await openLobby();
}

/** 開いている冒険と書きかけの行動文を引き継ぐ（ページの新しい版が届いたとき）。 */
export const playState = () => (st.table || st.sid ? { sid: st.table?.sid ?? st.sid, table: !!st.table, act: $('#act')?.value ?? '' } : null);
export function restorePlay(saved) {
  if (saved?.sid) st.resume = saved;
}

/** 冒険の一覧へ移る。冒険や卓から戻ったときは、一覧の先頭から見せる。書きかけの記録の手直しがあって、本人が残ると決めたら false。 */
async function openLobby(msg = '', bad = false) {
  if (st.home?.home.editing && !(await st.home.home.leave('冒険の一覧に戻る'))) return false;
  const from = st.s || st.table;
  st.table?.close();
  if (st.home?.home.wrapping) st.wraps.set(st.home.key, st.home); // まとめは続ける。開き直したら、同じものを見せる
  Object.assign(st, { table: null, sid: null, s: null, log: [], home: null, error: '', live: null, busy: false, unsaved: false, self: false, starting: false, touched: false, need: null, receive: null, lobbyMsg: msg, lobbyBad: bad });
  if (from) st.want = null;
  let failed = false;
  st.sessions = await st.store.sessions.list().catch(() => { failed = true; return []; });
  st.readFailed = !(await loadCharacters()) || failed;
  await pickCharacter(st.pickChar);
  if (from && currentView() === 'play') window.scrollTo({ top: 0, behavior: 'instant' });
  else ensureSeen($('.hall > .status'), bad, msg);
  if (!sheetRead) { // 登録票の読み込みが終わったら、「作りかけ」と「保存していない変更」の印を付け直す
    sheetRead = true;
    booted.then(() => st.store.characters.list()).catch(() => {}).then(() => { if (!st.s && !st.table) render(); });
  }
  return true;
}
let sheetRead = false;

/** 一覧の画面（lobby.mjs）に渡す操作。 */
const lobbyAct = {
  pickCharacter: (i) => { Object.assign(st, { touched: true, need: null }); pickCharacter(i); },
  pickScenario: (id) => { Object.assign(st, { touched: true, pickScenario: id, want: { id, worldId: st.characters[st.pickChar]?.worldId ?? DEFAULT_WORLD } }); render(); },
  showAllChars: () => { st.allChars = true; render(); },
  showAllScenarios: () => { st.allScenarios = true; render(); },
  open: (x) => (x.table ? enterTable(x.id) : openSession(x.id)),
  receive: (x) => { st.receive = x.id; return lobbyAct.open(x); },
  removeSession: async (id) => {
    try { await st.store.sessions.remove(id); } catch (e) { openLobby(`削除できませんでした：${e.message ?? e.code ?? e}`, true); return; }
    dropDraft(id);
    openLobby('削除しました。');
  },
  startSession: () => startSession(),
  startTable: () => startTable(),
  enterTable: (sid) => enterTable(sid),
  // 入口
  gacha: async () => { await go('create'); startCreate('gacha'); },
  blank: async () => { await go('create'); startCreate('blank'); },
  newCharacter: async () => {
    const how = await askChoice({
      title: '新しいキャラクターを作る',
      body: 'ガチャなら、生まれと力をくじで引いてから作ります。白紙なら、すべて自分で決められます。',
      options: [{ id: 'gacha', label: '転生ガチャで作る', primary: true }, { id: 'blank', label: '白紙から作る' }],
    });
    if (how) await lobbyAct[how]();
  },
  trySample: async (worldId) => {
    await pickCharacter(st.characters.findIndex((c) => c._sample === worldId));
    st.pickScenario = st.scenarios.find((x) => x.source === 'builtin')?.id ?? st.pickScenario;
    await startSession();
  },
  // 登録票とシナリオの画面へ
  openSheet: () => go('create'),
  fix: async (ch) => { await go('create'); openCharacter(ch.id); },
  spend: async (ch) => { await go('create'); openCharacter(ch.id, { tab: 'skills' }); },
  saveAndUse: async () => {
    const { id, end } = await saveSheet();
    if (end === 'failed') { notify('保存できませんでした。登録票を開いて確かめてください。', true); return; }
    if (!end) return; // 別の端末で直してあると分かって、やめた
    await loadCharacters();
    st.touched = true;
    await pickCharacter(st.characters.findIndex((c) => c.id === id));
    const name = st.characters[st.pickChar]?.name || '名前なし';
    notify(end === 'opened' ? `保存されているほうの「${name}」にしました。` : `「${name}」を保存しました。`);
  },
  mendScenario: (worldId, key) => openScenario(worldId, key),
  mendWorld: (id) => openWorld(id),
  createFor: async (world) => { await go('create'); createFor(world); },
  makeScenario: (worldId) => newScenarioFor({ worldId }),
  nextStory: (character, after, worldId) => newScenarioFor({ worldId, character, after }),
};

/** 登録票のキャラクターと、その世界を読む。保存した分を読めなければ false。 */
async function loadCharacters() {
  let ok = true;
  const [chars, samples, stories] = await Promise.all([
    st.store.characters.list().catch(() => { ok = false; return []; }),
    listHeroes().catch(() => []),
    listScenarios().catch(() => []),
  ]);
  // 前に選んでいた人を選んだままにする。そのあとで新しく保存した人がいれば、その人にする
  const known = new Set(st.characters.map((c) => c.id));
  const was = st.characters[st.pickChar];
  st.characters = [...chars, ...samples];
  const added = known.size ? st.characters.findIndex((c) => !known.has(c.id)) : -1;
  const again = was ? st.characters.findIndex((c) => (was._sample ? c._sample === was._sample : c.id === was.id)) : -1;
  // キャラクターごとの世界を読み、その世界のルールで作成ルール上の問題を数える
  // 世界は工房で手直しされているかもしれないので、開くたびに読み直す
  const issues = new Map();
  const unspent = new Map();
  const worlds = new Map();
  for (const [i, ch] of st.characters.entries()) {
    const wid = ch.worldId ?? DEFAULT_WORLD;
    if (!worlds.has(wid)) worlds.set(wid, await getWorld(wid));
    const world = worlds.get(wid);
    if (!world) { issues.set(i, ['世界が見つかりません']); continue; }
    const rules = rulesFor(st.data, world, null);
    const { errors, breakdown } = validateCharacter(rules, ch, checkAs(ch));
    const { money } = ledger(rules, ch);
    issues.set(i, money < 0 ? [...errors, `持ち物の代金が、所持金より${coins(world, -money)}多くなっています`] : errors);
    unspent.set(i, breakdown.unspent);
  }
  const ready = st.characters.findIndex((_, i) => !issues.get(i)?.length); // はじめは、すぐ出発できる人を選んでおく
  st.pickChar = [added, again, ready].find((i) => i >= 0) ?? 0;
  st.starters = samples.map((hero) => ({ hero, world: worlds.get(hero.worldId), story: stories.find((x) => x.source === 'builtin' && x.worldId === hero.worldId) })).filter((x) => x.world && x.story);
  Object.assign(st, { issues, unspent, worlds });
  return ok;
}

/** キャラクターを選ぶ。シナリオは、本人が選んだものがその世界で遊べればそのまま、そうでなければ、まだ遊んでいないものを選んでおく。 */
async function pickCharacter(i) {
  const ch = st.characters[i];
  st.pickChar = i;
  const list = ch ? await scenariosOf(ch.worldId ?? DEFAULT_WORLD) : [];
  if (st.pickChar !== i) return; // 読んでいる間に、別の人を選んだ
  st.scenarios = list;
  st.pickScenario = (list.find((x) => x.id === st.want?.id) ?? scenarioOrder(st, ch)[0])?.id ?? null;
  render();
}

/** その世界のシナリオ。自作のものには、点検で見つかった問題の数（faults）と、だれの続きの話か（sequel）を添える。 */
async function scenariosOf(wid) {
  const world = st.worlds.get(wid);
  const [rows, mine, ctx] = await Promise.all([listScenarios(wid), st.store.scenarios.list().catch(() => []), ruleCtx()]);
  if (world?.source === 'mine') world.faults = faults(checkWorld(ctx, world));
  return rows.map((row) => {
    const sc = row.source === 'mine' && mine.find((x) => x.id === row.id);
    return sc ? { ...row, sequel: sc.sequel, faults: faults(checkScenario(ctx, sc, world)) } : row;
  });
}
/** 点検で見つかった問題の数。同じ文の問題は、世界とシナリオの画面と同じように1つに数える。 */
const faults = ({ problems }) => new Set(problems.filter((x) => !x.blank).map((x) => x.text)).size;
let ctxOf = null;
const ruleCtx = () => (ctxOf ??= backgrounds().then((bgs) => checkRuleData(st.data, bgs).ctx));

/** 同じ人の冒険が途中なら、続きをするか、新しく始めるかを選んでもらう。新しく始めてよければ true。 */
async function mayBegin(ch) {
  const [on] = goingOn(st, ch);
  if (!on) return true;
  const pick = await askChoice({
    title: `「${ch.name || '名前なし'}」は、冒険の途中です`,
    body: [`『${on.title}』を${on.place ? `「${on.place}」まで` : '途中まで'}進めています。`, '新しく始めても、途中の冒険は消えません。'],
    options: [{ id: 'resume', label: '続きをする', primary: true }, { id: 'new', label: '新しく始める' }],
  });
  if (pick === 'resume') await lobbyAct.open(on);
  return pick === 'new';
}

// ---------- 複数人の卓 ----------

/** 卓の一覧を見張る（ページを開いている間、1回だけ張る）。 */
function watchTables() {
  const T = st.store.tables;
  if (!T) { st.tables.loading = false; return; }
  T.canWrite().then((ok) => { st.tables.canWrite = ok; });
  T.watchList((rows) => { st.tables.rows = rows; st.tables.loading = false; if (!st.table && !st.s) render(); },
    (x) => { Object.assign(st.tables, x); if (!st.table && !st.s) render(); });
}

async function startTable() {
  const ch = st.characters[st.pickChar];
  if (st.starting || !(await mayBegin(ch))) return;
  st.starting = true;
  render();
  try {
    const [world, scenario] = await Promise.all([getWorld(ch.worldId ?? DEFAULT_WORLD), getScenario(st.pickScenario)]);
    if (!world || !scenario) throw new Error('世界かシナリオが見つかりません');
    const { sid } = await createTable(st.store, { world, scenario, character: ch, characters: st.characters });
    st.starting = false;
    await enterTable(sid);
  } catch (e) {
    Object.assign(st, { starting: false, lobbyMsg: `卓を立てられませんでした：${writeError(e)}`, lobbyBad: true });
    render();
    ensureSeen($('.hall > .status'), true);
  }
}

async function enterTable(sid) {
  st.table?.close();
  Object.assign(st, { table: null, s: null, sid: null, log: [], home: null, follow: false, stage: null, sentAt: 0, joinPick: null, unsaved: false, error: '' });
  window.scrollTo({ top: 0, behavior: 'instant' });
  let opened = false; // 記録が全部そろって、読み始める所へ送ったか
  let stop = () => {};
  const t = openTable({
    store: st.store, data: st.data, gm: st.gm, sid,
    askReroll: (options, rolls, signal) => askReroll(options, rolls, signal, REROLL_LIMIT_MS),
    onClose: () => { stop(); setMark(''); },
    onChange: (x) => {
      const was = { log: st.log, live: st.live, told: toldLive(), end: atEnd() };
      syncTable(x);
      render();
      if (!opened) opened = openAt(x); else if (st.s) follow(x, was);
      setMark(nowOf(x)?.mine ? '● あなたの番' : '');
    },
    onLive: (x) => { syncTable(x); paintLive(); },
  });
  st.table = t;
  stop = watchPage(t);
  syncTable(t);
  render();
  if (!st.characters.length) { await loadCharacters(); render(); }
}

const seen = (e) => !renderEntry(e).hidden;
/** 解決の途中の行動が、もう画面に出ているか（待っている人には、サイコロが済むと出る）。 */
const toldLive = () => !!$('#log .entry.live .you');
/** 記録の1件の、いま画面にある要素。前の場所の分として畳まれていれば、その畳んだ札。 */
const placeOf = (e) => {
  const at = st.log.indexOf(e); // 結末のように、あとから書き直されて別のものに入れ替わった記録は、番号で探す
  const el = $(`#log [data-i="${at < 0 ? e.i : at}"]`) ?? renderEntry(e);
  return el.closest('details.past:not([open])') ?? el;
};
/** その記録の頭を、画面の上に寄せる。畳まれていれば開く。 */
function showEntry(e) {
  const past = placeOf(e);
  if (past.matches('details')) past.open = true;
  bringTo(placeOf(e));
}

/** 卓を開いて記録がそろったら（控室から始まったときも）、最後の出来事から見せる。まだ加わっていない人には、加わる欄のある先頭から。 */
function openAt(t) {
  if (!t.s || t.loading || t.log.length < (t.raw.logCount ?? 0)) return false;
  const list = st.log.filter(seen);
  const last = list.findLast((e) => !['system', 'pass'].includes(e.type)) ?? list.at(-1); // 「手番を飛ばした」などの1行だけのときは、その前の出来事から
  if (last && (t.mySeat || t.leftPid) && currentView() === 'play') placeOf(last).scrollIntoView({ block: 'start', behavior: 'instant' });
  return true;
}

/** 卓に変化があったとき、いま読んでいる所に合わせて画面を送る。was は変わる前の様子。 */
function follow(t, was) {
  const here = currentView() === 'play';
  const fresh = st.log.slice(was.log.length).filter(seen);
  const mine = Date.now() - st.sentAt < 5000; // 送った直後なら、記録の途中を見ていても結果のところへ送る
  const ending = fresh.find((e) => e.type === 'ending');
  if (ending && here) {
    uiOf(t).news = null;
    showEntry(ending);
    return;
  }
  if (fresh.length) {
    st.sentAt = 0;
    if (here && (was.end || mine)) readFrom(fresh[0], !!was.live || was.told);
    else {
      const { news } = uiOf(t);
      const list = [...(news?.list ?? []), ...fresh];
      uiOf(t).news = { list, text: newsText(list), el: () => placeOf(ending ?? list[0]), show: () => showEntry(ending ?? list[0]) };
      render();
    }
    return;
  }
  if (!here) return;
  // この端末で解決が始まったか、ほかの人の行動とサイコロが届いた
  if (t.live ? !was.live && (mine || was.end) : was.end && !was.told && toldLive()) { readFrom(null); return; }
  // 対決で裁定の返事を求められたら、その欄が見えるところまで送る。「解決しています」が消えてからでないと、行き過ぎる
  const stage = t.raw.clash ? `${t.raw.clash.no}:${t.raw.clash.phase}` : null;
  if (stage === st.stage || $('#log .entry.live')) return;
  st.stage = stage;
  if (!/judge|choose/.test(stage ?? '') || !t.myPid) return;
  if (uiOf(t).tab === 'talk' && !$('#say')?.value) { uiOf(t).tab = 'act'; render(); } // 相談を見ていたら、裁定の欄に戻す
  bringTo($('.act-box.clash'));
}

/** その出来事（なければ、いま解決している行動）の頭を、画面の上に寄せる。same は、解決の途中から見ていたものが記録に変わったとき。もう読み進めていたら動かさない。 */
function readFrom(e, same = false) {
  if (!st.follow) { st.follow = true; render(); }
  const el = e ? placeOf(e) : $('#log .entry.live');
  if (el && !(same && el.getBoundingClientRect().top < 0)) bringTo(el);
}

/** 記録の終わりまで読んでいるか（読み返している最中に、勝手に動かさない）。 */
function atEnd() {
  if (!st.s || currentView() !== 'play') return false;
  const box = $('.play-main > .act-box');
  if (box && getComputedStyle(box).position === 'static' && inView(box)) return true;
  const top = $('.bar').getBoundingClientRect().bottom;
  const floor = Math.min(innerHeight, box?.getBoundingClientRect().top ?? innerHeight);
  const live = $('#log .entry.live');
  if (live && inView(live) && live.getBoundingClientRect().top < floor) return true;
  const last = st.log.filter(seen).at(-1);
  const at = last && placeOf(last);
  const end = at && (at.lastElementChild ?? at).getBoundingClientRect().bottom;
  return !!end && end > top && end < floor + 40;
}

/** 画面の部品が見る値を、開いている卓に合わせる。 */
function syncTable(t) {
  Object.assign(st, { s: t.s, log: t.s ? t.shown : [], rules: t.rules, live: t.live, busy: !!t.busy?.live, error: t.error });
}

/** 行動の欄が空のまま送ろうとしたとき。 */
function needAction() {
  st.error = '行動が空です。何をするかを書いてから、もう一度押してください。';
  render();
  $('#act')?.focus();
  ensureSeen($('.act-box .status.error'), true);
}

/** 書いた行動を卓に出す。 */
async function submitToTable() {
  const input = $('#act');
  const text = input?.value.trim();
  if (!text) { needAction(); return; }
  const { table } = st;
  if (!(await mayMove(table, tableCtx(), text)) || st.table !== table) return;
  st.follow = true;
  st.sentAt = Date.now();
  const a = $('#act'); // 確かめている間に、描き直されていることがある
  if (a) a.value = '';
  letGo();
  uiOf(table).open = false;
  table.here.tell('open');
  duelHinted(table);
  await table.submit(text);
  if (table.error) giveBack(table.sid, text);
}

/** 対決を始める。欄に書いた文は、そのまま伏せて書く欄へ移る。text は、GMに差し戻された行動から始めるときの文。始められなければ、書いた文は残し、理由を欄に出す。 */
async function startDuel(text = '') {
  const { table } = st;
  if (table.busy) { notify('いまの処理が終わってから、もう一度押してください。'); return; }
  if (await table.declare() && text) giveBack(table.sid, text);
  ensureSeen($('.act-box .status.error'), true);
}

/** 卓の部品に渡す、画面側の値と操作。 */
const tableCtx = () => ({
  endButton,
  gm: st.gm,
  characters: st.characters, issues: st.issues,
  joinPick: st.joinPick, // 選んだキャラクターのid（見本は '見本'）
  pickJoin: (id) => { st.joinPick = id; render(); },
  join: (ch) => { st.table.join(ch, st.characters); window.scrollTo({ top: 0, behavior: 'instant' }); },
  homing: !!st.table?.leftPid && !!st.home && ['idle', 'busy'].includes(st.home.home.phase), // 抜けた人の持ち物を、登録票へ戻している最中か
  createFor: async (world) => {
    const { sid } = st.table;
    const title = st.table.card?.title ?? '卓';
    // 登録票で保存した人（id）を選んだ状態で、この卓に戻る
    const back = async (id = null) => {
      await go('play');
      if (st.table?.sid !== sid) await enterTable(sid);
      if (id) { st.joinPick = id; await loadCharacters(); }
      render();
    };
    backToTable(title, back);
    await go('create');
    createFor(world, { title, open: () => st.table?.sid === sid && !st.table.mySeat, back });
  },
  submit: submitToTable,
  resolve: (id) => { st.sentAt = Date.now(); st.table.resolve(id); },
  pass: (id) => { st.sentAt = Date.now(); st.table.pass(id); },
  readNews: () => { const { news } = uiOf(st.table); uiOf(st.table).news = null; st.follow = true; render(); news?.show(); },
  render,
  openSelf: () => showSelf(true),
  seal: async (x) => {
    const { table } = st;
    st.follow = true;
    st.sentAt = Date.now();
    letGo();
    table.here.tell('open');
    duelHinted(table);
    await table.seal(x);
    if (!x.hold && !table.error) keepDraft(table.sid, { text: '' }); // 締め切られて出せなかった文と、「身を守るだけ」で使わなかった文は、次の欄に残す
  },
  declare: () => startDuel(),
  /** 出した行動・伏せて出した行動を取り下げて、欄に戻す。 */
  rewrite: async (text, takeBack = () => st.table.withdraw()) => {
    const { table } = st;
    uiOf(table).open = true;
    await takeBack();
    if (table.error) return;
    giveBack(table.sid, text);
    $('#act')?.focus();
  },
  /** 一行から抜ける。抜けたら、持ち物の行き先と、このあとできることの欄を見せる。 */
  leave: async () => {
    const { table } = st;
    await table.leave(table.mySeat);
    if (st.table !== table || !table.leftPid) return;
    Object.assign(st, { self: false, follow: false });
    uiOf(table).news = null;
    render();
    bringTo($('.play-main > .act-box.end'));
  },
  back: () => openLobby(),
  removeTable: async () => { const { sid } = st.table; await st.table.close(); st.table = null; await st.store.tables.remove(sid).catch((e) => { st.lobbyMsg = writeError(e); }); openLobby(st.lobbyMsg || '卓を片づけました。'); },
});

async function startSession() {
  const ch = st.characters[st.pickChar];
  if (st.starting || !(await mayBegin(ch))) return;
  st.starting = true;
  render();
  try {
    const world = await getWorld(ch.worldId ?? DEFAULT_WORLD);
    const loaded = await getScenario(st.pickScenario);
    if (!world || !loaded) throw new Error('世界かシナリオが見つかりません');
    const { source: _s, updatedAt: _u, ...scenario } = loaded;
    const { source: _ws, updatedAt: _wu, ...whole } = world;
    const w = withIncidents(whole, incidentIdsOf(whole, scenario)); // このシナリオで起きている異変を重ねた世界
    const rules = rulesFor(st.data, w, scenario);
    const { _sample, tale, bond, ...pc } = ch;
    const ready = !!_sample && tale === scenario.id; // 見本の主人公は、この話に合わせて書いてある。用意の導入のまま、すぐ始める
    pc.worldId ??= w.id;
    const s = initSession(rules, w, scenario, pc);
    if (ready && bond) s.bond = structuredClone(bond);
    const news = worldNews(st.characters, lineOf(s), [ch.id]);
    if (news.length) s.news = news;
    const loc = currentLocation(s);
    const opening = plainOpening(s);
    const last = pastOf(pc, lineOf(s)).recent[0];
    const log = [...(last ? [{ i: 0, type: 'recap', at: new Date().toISOString(), title: last.title, narration: [last.summary, last.place ? `終わりにいた場所：${last.place}` : ''].filter(Boolean).join('\n') }] : []), { i: last ? 1 : 0, type: 'intro', at: new Date().toISOString(), narration: opening, location: loc.id, meets: firstMet([], opening, [s]) }];
    s.logCount = log.length;
    s.lastLine = lastLine(log);
    const sid = await st.store.sessions.create(s);
    await st.store.sessions.saveLog(sid, log, 0);
    Object.assign(st, { sid, s, rules, log, error: '', home: null, unsaved: false, follow: false, starting: false });
    render();
    showHead();
    if (st.gm?.available && !ready) openScene();
  } catch (e) {
    Object.assign(st, { starting: false, lobbyMsg: `始められませんでした：${e.message ?? e.code ?? e}`, lobbyBad: true });
    render();
    ensureSeen($('.hall > .status'), true);
  }
}

async function openSession(id) {
  try {
    const { state, log } = await st.store.sessions.load(id);
    if (!state.world) {
      // ワールドの層を入れる前に始めたセッション：シナリオの舞台のワールドを写す
      const { source: _s, updatedAt: _u, ...w } = (await getWorld(state.scenario.worldId ?? DEFAULT_WORLD)) ?? {};
      state.world = w.id ? withIncidents(w, incidentIdsOf(w, state.scenario)) : null;
    }
    // 終わったときに状態だけが保存され、結末の記録が抜けたままのもの。足しておかないと、最後の場面を頼めない
    if (state.status === 'ended' && state.ending && !log.some((e) => e.type === 'ending')) {
      const { waiting, ...entry } = endEntry(state);
      log.push({ i: log.length, at: state.updatedAt ?? new Date().toISOString(), ...entry, ...(state.ending.pending ? { waiting } : { narration: state.ending.text ?? '' }) });
    }
    Object.assign(st, { sid: id, s: state, rules: rulesFor(st.data, state.world, state.scenario), log, error: '', home: null, unsaved: false, follow: false });
    if (recover(id, log)) st.error = 'この行動は、GMが答える前に途切れました。もう一度送ってください。';
    render();
    if (log.length > 1) showLast(); else showHead();
  } catch (e) {
    Object.assign(st, { lobbyMsg: `開けませんでした：${e.message ?? e.code ?? e}`, lobbyBad: true });
    render();
    ensureSeen($('.hall > .status'), true);
  }
}

// ---------- 描画 ----------

function render() {
  if (composing) { renderLater = true; return; }
  const el = root();
  const focus = document.activeElement?.closest?.('#view-play') ? document.activeElement : null;
  const typing = focus?.id && /^(TEXTAREA|INPUT)$/.test(focus.tagName) && focus.type !== 'radio' ? { id: focus.id, from: focus.selectionStart, to: focus.selectionEnd } : null;
  noteDraft();
  st.liveSince = st.live ? st.liveSince || Date.now() : 0;
  const kept = ['act', 'say'].map((id) => [id, $(`#${id}`)?.value ?? '']);
  // 記録の要素は使い回すので、描き直す途中で一瞬ページが縮む。読んでいる位置がずれないよう、その間だけ高さを保つ
  el.style.minHeight = st.s ? `${el.offsetHeight}px` : '';
  const at = readingAt();
  const open = [...el.querySelectorAll('details[data-key][open]')].map((x) => x.dataset.key); // 開いて読んでいる説明を閉じない
  const side = $('.side-body')?.scrollTop ?? 0;
  paint(el);
  for (const x of open.length ? el.querySelectorAll('details[data-key]') : []) if (open.includes(x.dataset.key)) x.open = true;
  if (side && $('.side-body')) $('.side-body').scrollTop = side;
  for (const [id, value] of kept) { const a = $(`#${id}`); if (a && !a.value) a.value = value; }
  const a = typing ? $(`#${typing.id}`) : focus?.id ? $(`#${focus.id}`) : null;
  if (a && !a.disabled) { if (typing) refocus(a, typing.from, typing.to); else a.focus({ preventScroll: true }); }
  fitBox();
  el.style.minHeight = '';
  // 前の場所の分を畳むと、上の記録が縮む。読んでいたものが、画面の同じ高さに残るようにする
  const el2 = at && $(`#log [data-i="${at.i}"]`);
  if (el2?.getClientRects().length) { const moved = el2.getBoundingClientRect().top - at.top; if (Math.abs(moved) > 1) window.scrollBy({ top: moved, behavior: 'instant' }); }
  foldBox();
}

/** いま画面の上の方で読んでいる記録と、その高さ。 */
function readingAt() {
  if (scrollY < 1) return null; // いちばん上にいるなら、上に何か足されても動かさない（卓の「加わる」欄など）
  const bar = $('.bar')?.offsetHeight ?? 0;
  const e = [...($('#log')?.querySelectorAll('[data-i]') ?? [])].find((x) => x.getClientRects().length && x.getBoundingClientRect().bottom > bar + 20);
  return e ? { i: e.dataset.i, top: e.getBoundingClientRect().top } : null;
}

function paint(el) {
  document.body.classList.toggle('self-up', !!st.s && st.self); // 自分の欄を出している間だけ、後ろの画面を止める
  if (st.table && !st.s) {
    const t = st.table;
    setHero('play', { art: t.card?.cover || PAGE_ART.lobby, title: t.card?.title ?? '卓', lead: t.card ? `${t.card.worldTitle}　仲間を集めています` : '' });
    el.replaceChildren(renderRoom(t, tableCtx()));
    return;
  }
  if (!st.s) {
    const world = st.worlds?.get(st.characters?.[st.pickChar]?.worldId ?? DEFAULT_WORLD);
    st.drafts = { scenario: scenarioState().drafts, world: worldState().drafts };
    setHero('play', { art: looksModern(world) ? PAGE_ART.lobbyModern : PAGE_ART.lobby, ...lobbyHead(st) });
    const on = el.contains(document.activeElement) ? document.activeElement.id : '';
    el.replaceChildren(renderLobby(st, lobbyAct));
    if (on) document.getElementById(on)?.focus({ preventScroll: true });
    return;
  }
  const loc = currentLocation(st.s);
  const art = (st.s.status === 'down' && PAGE_ART.down) || (st.s.status === 'ended' && endingArt(st.s.world)) || loc.background || PAGE_ART.road;
  setHero('play', { art, title: loc.name, lead: [st.s.scenario.title, [st.s.day > 1 ? `${st.s.day}日目の` : '', st.s.time].join('')].filter(Boolean).join('　'), scene: true });
  useView({ s: st.s, log: st.log, rules: st.rules, me: st.table?.myPid ?? null, onReveal: (i) => st.table?.reveal(i), onDuel: startDuel, onAudit: (e) => st.table.audit(e),
    onTell: st.busy ? null : st.table ? () => st.table.tell() : tellMore, onEnding: endingAsk(), onReopen: reopenAsk(), firstRoll: st.log.find((e) => e.rolls?.length)?.i });
  el.replaceChildren(h('div', { class: 'play' }, renderMain(), renderSide()));
}

/** 最後の場面を頼む（頼み直す）操作。いま頼めなければ null。 */
function endingAsk() {
  const { table } = st;
  if (!['wait', 'fixed'].includes(sceneOf(st.s)) || st.busy || !st.gm?.available) return null;
  if (!table) return st.unsaved ? null : lastScene;
  return table.mySeat && !table.busy && !table.othersWork() ? () => table.writeEnding() : null;
}

/** 最後の記録の頭を、画面の上に寄せる。 */
function showLast() {
  bringTo($('#log')?.lastElementChild);
}

/** 始まったばかりの冒険では、導入の文の頭から読めるようにする。 */
function showHead() {
  $('#log')?.firstElementChild?.scrollIntoView({ block: 'start', behavior: 'instant' });
}

function renderLive() {
  const L = st.live;
  if (!L) return null;
  if (L.clash) {
    return h('article', { class: 'entry live clash', 'aria-live': 'polite' }, L.parts ? clashBody(L) : null, L.phase ? h('p', { class: 'phase' }, L.phase) : null);
  }
  if (L.intro) return h('article', { class: 'entry live intro', 'aria-live': 'polite' }, paragraphs(L.narration), h('div', { class: 'phase' }, waitLine(st.liveSince || Date.now(), L.phase)));
  if (L.ending) return h('article', { class: 'entry live ending', 'aria-live': 'polite' }, endingBody(L), h('div', { class: 'phase' }, waitLine(st.liveSince || Date.now(), L.phase)));
  return h('article', { class: 'entry live', 'aria-live': 'polite' },
    bubble(L),
    actBody(L),
    L.choice ? h('div', { class: 'fate-choice' },
      h('p', {}, '判定に失敗した。運命を変えるか？'),
      h('div', { class: 'row-actions' },
        L.choice.options.map((o, i) => h('button', { type: 'button', class: `btn${i ? '' : ' primary'}`, onclick: (ev) => L.choice.pick(o, ev) }, `${o.name}で${o.force ? '成功に変える' : '振り直す'}（残り${o.left}回）`)),
        h('button', { type: 'button', class: 'btn', onclick: (ev) => L.choice.pick(null, ev) }, 'このまま受け入れる'))) : null,
    L.phase ? h('div', { class: 'phase' }, L.choice || !st.liveSince ? h('p', {}, L.phase) : waitLine(st.liveSince, L.phase)) : null);
}

/** 描写が届いている間は、その行動の表示だけを差し替える（欄に次の文を書いている人の、手を止めないため）。 */
function paintLive() {
  const old = $('#log .entry.live');
  const el = old && renderLive();
  if (!el || composing) { render(); return; }
  el.dataset.i = old.dataset.i;
  old.replaceWith(el);
  foldBox();
}

/** 失敗した判定を変えるかをプレイヤーに選んでもらう。中止は「受け入れる」と同じ。 */
function askReroll(options, rolls, signal, limitMs = 0) {
  return new Promise((resolve) => {
    const done = (o) => { clearTimeout(timer); if (st.live) st.live.choice = null; signal.removeEventListener('abort', quit); resolve(o); };
    const quit = () => done(null);
    const from = Date.now();
    const pick = (o, ev) => { if (ev.detail || Date.now() - from > 500) done(o); }; // 出た直後のキーは、次の文を打っていた続きかもしれないので受け取らない
    const timer = limitMs ? setTimeout(quit, limitMs) : null;
    signal.addEventListener('abort', quit);
    Object.assign(st.live, { rolls, phase: limitMs ? `ほかの参加者が待っています。${limitMs / 1000}秒たつと、そのまま受け入れます。` : '', choice: { options, pick } });
    render();
    if (!['act', 'say'].includes(document.activeElement?.id)) $('.fate-choice .btn')?.focus({ preventScroll: true }); // 次の文を書いている人の手は止めない
    $('.fate-choice')?.scrollIntoView({ block: 'center' }); // 選ばないと先へ進まないので、必ず見える位置に出す
  });
}

function renderMain() {
  const s = st.s;
  let input = null;
  const table = st.table;
  const writing = s.status === 'ended' && (st.busy || (!!s.ending?.pending && !!(table?.busy || table?.othersWork())));
  if (writing) { // 結果が保存されるまで、登録票へは何も戻さない
    input = h('div', { class: 'act-box end' }, h('p', { class: 'hint' }, '最後の場面ができると、持ち物・お金・記録が登録票に戻ります。'),
      st.live?.ending ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => (table ? table.abort() : st.ctl?.abort()) }, '中止')) : null);
  }
  else if (table && !table.myPid && table.leftPid) input = [partedBox(), s.status === 'ended' ? null : tableInput(table, tableCtx(), actForm)];
  else if (table && s.status !== 'ended') input = tableInput(table, tableCtx(), actForm);
  else if (table && !table.myPid) input = h('div', { class: 'act-box end' }, h('p', {}, `冒険は終わった。${s.ending?.title ? `結末「${s.ending.title}」` : ''}`));
  else if (s.status === 'active') input = actForm();
  else if (s.status === 'down') {
    const { gone, stay } = foesLeft(s, st.log);
    input = h('div', { class: 'act-box down' },
      h('p', {}, s.pc.state.conditions?.includes('dead') ? 'あなたは命を落とした。' : 'あなたは気を失って倒れた。'),
      h('p', { class: 'hint' }, `次に気がつくのは、しばらくたってからです。${gone ? `${gone}は、そのころにはもういません。` : ''}${stay ? `${stay}は、まだそこにいます。` : ''}`),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', onclick: wakeUp }, s.pc.state.conditions?.includes('dead') ? '運命をやり直す（HP1で蘇る）' : 'HP1で目を覚ます'),
        endButton('down'),
        h('button', { type: 'button', class: 'btn', onclick: () => openLobby() }, '冒険の一覧に戻る')));
  } else if (s.status === 'ended') {
    input = renderEnd();
  }
  const live = renderLive() ?? (table ? othersLive(table) : null);
  return h('main', { class: 'sheet play-main' },
    logTop({ s, log: st.log, me: table?.myPid ?? null, busy: st.busy, back: () => openLobby() }),
    table ? tableTop(table, tableCtx()) : null,
    h('div', { class: `log${st.follow ? ' follow' : ''}`, id: 'log' }, logItems(s, st.log, live, st.live?.retell)),
    input);
}

/** 行動を書く欄（actbox.mjs）。複数人の卓では、見出し・ボタン・添え書きを渡して使う。 */
function actForm({ send = submit, ...rest } = {}) {
  const off = !st.table && !st.gm?.available;
  return actBox({
    s: st.s, rules: st.rules, sid: st.table?.sid ?? st.sid, log: st.log, me: st.table?.myPid ?? null, busy: st.busy, error: st.error,
    blocked: off, off: off ? `いまはGMのAIを使えません。${st.gm?.reason ?? ''}` : null,
    send, stop: () => (st.table ? st.table.abort() : st.ctl?.abort()), openSelf: () => showSelf(true),
    note: st.table ? null : closingCard(st.s, { take: () => finish(takeOffer), pass: goOnward, busy: st.busy }), ...rest,
  });
}

function renderSide() {
  const { s, table } = st;
  const mine = !table || table.myPid; // 見ているだけの人には、自分のPCの欄はない
  const me = table?.myPid ?? null;
  const free = s.status === 'active' && (!table || (me && table.standing(me) && !table.raw.clash && !table.pending(me))); // 行動の欄に書けるとき
  const side = h('aside', { class: `window play-side${st.self ? ' up' : ''}`, id: 'play-side', 'aria-label': 'ステータス', ...(st.self ? { role: 'dialog', 'aria-modal': 'true' } : {}) },
    mine ? sideTop(st.rules, s, h('button', { type: 'button', class: 'btn small', id: 'btn-self-close', onclick: () => showSelf(false) }, '閉じる')) : null,
    h('div', { class: 'side-body' },
      table ? partyPanel(table, tableCtx()) : null,
      scenePane(st.rules, s, { log: st.log, me, mine, write: free ? writeAct : null }),
      mine ? selfPane(st.rules, s, free ? writeAct : null) : null,
      worldPane(s, st.log),
      h('div', { class: 'sec' },
        h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn small', 'aria-haspopup': 'dialog', onclick: () => soFar(s, st.log, me) }, 'これまでのあらすじ'),
          h('button', { type: 'button', class: 'btn small', disabled: st.busy, onclick: () => openLobby() }, '冒険の一覧に戻る'),
          endButton()),
        s.status === 'active' && hasHostile(s) && !table ? h('p', { class: 'hint' }, '戦いの最中は、冒険を終えられません。') : null)));
  return [st.self ? h('div', { class: 'self-back', onclick: () => showSelf(false) }) : null, side];
}

/** 話の途中でも、自分で区切りをつけて終えるボタン。卓では、立てた人だけが押せる（その人が抜けていれば、残っている人）。when は出す所：横の欄（active）か、倒れたときの欄（down）。 */
function endButton(when = 'active') {
  const { s, table } = st;
  if (s.status !== when || (table && !table.mayEnd())) return null;
  const off = st.busy || (when === 'active' && hasHostile(s)) || (table ? !!table.busy || !!table.raw.clash || !!table.othersWork() : st.unsaved || !st.gm?.available);
  return h('button', { type: 'button', class: when === 'down' ? 'btn' : 'btn small', id: 'btn-end-here', disabled: off, onclick: async () => {
    if (!(await askEnd(st.s))) return;
    if (st.self) showSelf(false);
    if (st.table) st.table.finish(true); else finish(endHere);
  } }, 'ここで冒険を終える');
}

/** 横の欄で選んだ行き先や力を、行動の欄に書く。欄が隠れていれば出す。 */
function writeAct(text) {
  if (st.table) Object.assign(uiOf(st.table), { tab: 'act', open: true });
  if (st.self) showSelf(false); else if (st.table) render();
  writeIn(st.table?.sid ?? st.sid, text);
}

/** 狭い画面で、自分の欄を下から出す・しまう。 */
function showSelf(on) {
  st.self = on;
  render();
  if (on) $('.side-body').scrollTop = 0;
  $(on ? '#btn-self-close' : '#btn-self')?.focus({ preventScroll: true });
}

/** 卓の途中で別れた人の欄。その時点までの持ち物と記録を、登録票に戻す。 */
function partedBox() {
  return h('div', { class: 'act-box end' },
    h('p', { class: 'end-title' }, `${st.s.pc.name || 'あなた'}は、途中で一行と別れた。`), homeNow().view());
}

function renderEnd() {
  const wrong = st.table?.sceneError;
  if (st.unsaved && !st.table) {
    return h('div', { class: 'act-box end' }, h('p', { class: 'end-title' }, '冒険のあと'),
      h('p', { class: 'status error' }, st.error || '最後の結果を保存できていません。'),
      h('p', { class: 'hint' }, '保存できると、持ち物や記録が登録票に戻ります。'),
      h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn primary', onclick: async () => { st.error = ''; await persist(0); render(); } }, 'もう一度保存する')));
  }
  return h('div', { class: 'act-box end' }, h('p', { class: 'end-title' }, '冒険のあと'), wrong ? h('p', { class: 'status error' }, wrong) : null, homeNow().view());
}

/** 終わった冒険の後始末（homecoming.mjs）。開いている冒険ごとに1つ作り、最初に見せるときに登録票へ戻す。 */
function homeNow() {
  const key = st.table?.sid ?? st.sid;
  // 卓では、別のキャラクターで加わり直したり、抜けて戻ったりするたびに、後始末を新しく始める
  const pid = st.table ? st.s.actor : null;
  const trip = [pid, st.s.left?.[pid], st.s.pc.state.trip].join(':');
  if (st.home?.key !== key || st.home.trip !== trip) {
    const going = st.wraps.get(key); // 離れていた間もまとめが続いていれば、その続きを見せる
    st.home = going?.trip === trip ? going : { key, trip, home: homeFor(key, st.s.seatOf?.[pid]) };
    st.wraps.delete(key);
  }
  // 卓の記録がまだ全部届いていないうちに戻すと、していたことが抜けるので、そろうまで待つ
  const whole = !st.table || (!st.table.loading && st.table.log.length >= (st.table.raw?.logCount ?? 0));
  if (whole) queueMicrotask(st.home.home.renew);
  if (whole && st.home.home.phase === 'idle') {
    queueMicrotask(st.home.home.settle);
    if (st.table && st.s.status === 'ended' && st.receive !== key) requestAnimationFrame(() => bringTo($('#log .entry.ending'))); // 前の記録を読んでいた人にも、結末から読んでもらう。ひとりのときは、読んでいる描写のすぐ下に結末が続く
  }
  if (whole && st.receive === key) { st.receive = null; setTimeout(() => bringTo($('.act-box.end'))); }
  return st.home.home;
}

/** 後始末を1つ作る。まとめを待つあいだに一覧へ戻っても続けられるように、この冒険の中身を own に覚えておく。 */
function homeFor(key, seat) {
  const own = { table: st.table, s: st.s, rules: st.rules, log: st.log };
  const here = () => st.home?.home === home && !!st.s;
  const now = () => { if (here()) Object.assign(own, { table: st.table, s: st.s, rules: st.rules, log: st.log }); return own; };
  const lobby = () => !st.s && !st.table;
  const home = createHome({
    store: st.store, data: st.data, sid: key,
    gm: () => st.gm, s: () => now().s, rules: () => now().rules, log: () => now().log,
    growth: () => (own.table ? own.table.seats[seat]?.growth : now().s.growthApplied),
    markGrowth: async (points) => {
      if (own.table) { await own.table.markSeat({ growth: points }, seat); return; }
      now().s.growthApplied = points;
      await st.store.sessions.save(key, own.s).catch(() => {}); // 受け取ったことは登録票にも書いてあるので、ここでは失敗してもよい
    },
    markHome: async () => {
      if (own.table) await own.table.markSeat({ home: true }, seat);
      if (own.table || lobby()) await loadCharacters(); // 抜けた人がもう一度加わるとき、戻したあとの登録票で加われるように読み直す
      if (lobby()) render();
    },
    render: () => { if (here()) render(); },
    here,
    away: async (text, bad = false) => {
      st.wraps.delete(key);
      notify(text, bad);
      if (lobby()) { await loadCharacters(); if (lobby()) render(); }
    },
    writeEnding: () => (here() ? endingAsk() : null),
    toSheet: async (id, tab) => { await go('create'); openCharacter(id, { tab }); },
    newHero: lobbyAct.gacha,
    nextStory: (character, record) => lobbyAct.nextStory(character, record, record.worldId ?? character.worldId),
    back: () => openLobby(),
  });
  return home;
}

// ---------- 進行 ----------

const soFars = new Map(); // 裏でまとめたあらすじ { 冒険のid: { summary, summaryUpTo } }。待つ間に進んだ分の保存で消えないように、保存のたびに重ねる

/** 1人用の冒険を保存する。fromIndex は、書き足した記録の始まり。 */
async function persist(fromIndex, { sid, s, log } = st) {
  s.logCount = log.length;
  s.lastLine = lastLine(log);
  if (soFars.get(sid)?.summaryUpTo > (s.summaryUpTo ?? 0)) Object.assign(s, soFars.get(sid));
  try {
    await st.store.sessions.save(sid, s);
    await st.store.sessions.saveLog(sid, log, fromIndex);
    if (st.sid === sid) st.unsaved = false;
  } catch (e) {
    if (st.sid === sid) Object.assign(st, { unsaved: true, error: `記録を保存できませんでした：${e.message ?? e.code ?? e}` });
  }
}

/** 裏で、あらすじをまとめる。待つ間に次の行動へ進んだり、一覧やほかの卓へ移ったりしても、頼んだときの冒険に入れる。 */
async function sumUp({ sid, s, log }) {
  if (!(await summarize(st.gm, s, log))) return;
  soFars.set(sid, { summary: s.summary, summaryUpTo: s.summaryUpTo });
  if (st.sid === sid) {
    if (!st.busy) { await persist(st.log.length); render(); } // 解決の途中なら、その結果と一緒に保存する
    return;
  }
  const now = await st.store.sessions.load(sid).catch(() => null); // 移ったあとで消されていれば、何もしない
  if (now) await persist(now.log.length, { sid, s: now.state, log: now.log });
}

function pushLog(entry) {
  const i = st.log.length;
  st.log.push({ i, at: new Date().toISOString(), ...entry });
  return i;
}

/** 1人用の行動を、処理中にする。中止に使う信号を返す。 */
function begin(live) {
  const ctl = new AbortController();
  Object.assign(st, { busy: true, ctl, error: '', follow: true, live, liveSince: Date.now() });
  letGo();
  render();
  return ctl;
}
/** 途中経過を出す。状態が変わったときだけ全体を描き直す。 */
const progress = ({ state, ...x }) => { if (state) st.s = state; Object.assign(st.live, x); if (state) render(); else paintLive(); };

async function submit() {
  const input = $('#act');
  const text = input?.value.trim();
  if (st.busy) return;
  if (!text) { needAction(); return; }
  const { rules, sid } = st;
  const typing = document.activeElement === input || document.activeElement?.id === 'btn-act';
  if (input) input.value = '';
  keepDraft(sid, { text: '', sent: { text, n: st.log.length } });
  const ctl = begin({ action: text, phase: 'GMが裁定しています…' });
  showLast();

  const askChoice = (options, rolls) => askReroll(options, rolls, ctl.signal);
  let out;
  try {
    out = await playTurn({ rules, data: st.data, gm: st.gm, s: st.s, log: st.log, text, signal: ctl.signal, askReroll: askChoice, onProgress: progress });
  } catch (e) {
    const near = ctl.signal.aborted || inView($('#log .entry.live'));
    Object.assign(st, { busy: false, ctl: null, live: null, follow: false, error: `${e.message}${ctl.signal.aborted ? '書いた行動は、欄に戻してあります。' : ''}` });
    giveBack(sid, text);
    keepDraft(sid, { sent: null });
    render();
    if (near) showEnd(); // 途中の表示が消えて縮んだ分、送った行動の戻った欄と、その前の物語の終わりが見える所に合わせる
    ensureSeen($('.act-box .status.error'), true);
    return;
  }
  const start = st.log.length;
  st.s = out.s;
  for (const e of out.entries) pushLog(e);
  Object.assign(st, { ctl: null, live: null });
  await persist(start);
  keepDraft(sid, { sent: null });
  st.busy = false;
  render();
  // 続けて書けるように、欄へ戻す。指で触る画面では、文字盤が出て読めなくなるので戻さない
  const next = $('#act');
  if (typing && next && [document.body, null].includes(document.activeElement) && matchMedia('(hover: hover) and (pointer: fine)').matches) refocus(next);
  sumUp({ sid, s: st.s, log: st.log });
}

/** 届かなかった描写だけを、もう一度頼む。裁定と結果は変えない。 */
async function tellMore() {
  const retell = st.s.untold.i;
  const { untold: _u, narration: _n, ...entry } = st.log[retell];
  const ctl = begin({ ...entry, retell, phase: 'GMが結果を描写しています…' });
  try {
    const out = await tellAgain({ rules: st.rules, data: st.data, gm: st.gm, s: st.s, log: st.log, signal: ctl.signal, onProgress: progress });
    st.s = out.s;
    st.log = out.log;
    for (const e of out.entries) pushLog(e);
    await persist(out.from);
  } catch (e) { st.error = `描写は、まだ届いていません。${e.message}`; }
  Object.assign(st, { busy: false, ctl: null, live: null });
  render();
  ensureSeen($('.act-box .status.error'), true);
}

/** 始まりの場面を書き直してもらえるなら、その操作。卓では、立てた人だけが頼める。 */
function reopenAsk() {
  const t = st.table;
  if (st.busy || !st.gm?.available || !canReopen(st.s, st.log)) return null;
  if (!t) return openScene;
  return t.isHost() && t.myPid && !t.busy && !t.othersWork() ? () => t.reopen() : null;
}

/** 始まりの場面を、この主人公に合わせてGMに書いてもらう。書けなければ、用意の導入のまま始める。 */
async function openScene() {
  const { rules, sid, s, log } = st;
  if (st.busy || !canReopen(s, log)) return;
  const at = log.findIndex((e) => e.type === 'intro');
  const ctl = begin({ type: 'intro', intro: true, retell: at, narration: '', phase: 'GMが、この主人公の始まりの場面を書いています…' });
  bringTo($('#log .entry.live'));
  let error = '';
  let out = null;
  try { out = await tellOpening({ rules, data: st.data, gm: st.gm, s, log, signal: ctl.signal, onProgress: (x) => { if (st.sid === sid) progress(x); } }); } catch (e) {
    error = `GMが始まりの場面を書けなかったので、用意の文で始めます。${ctl.signal.aborted ? '' : e.message ?? ''}`;
  }
  if (st.sid !== sid) { // 待つ間に、この冒険を離れた
    if (out && await st.store.sessions.load(sid).catch(() => null)) await persist(out.from, { sid, s: out.s, log: [...out.log, ...out.entries] });
    return;
  }
  Object.assign(st, { busy: false, ctl: null, live: null, follow: false, error });
  if (out) {
    st.s = out.s;
    st.log = out.log;
    for (const e of out.entries) pushLog(e);
    await persist(out.from);
    if (st.sid !== sid) return;
  }
  render();
  bringTo($('#log .entry.intro'));
}

/** 終わりの申し出を断って、続ける。 */
async function goOnward() {
  const s = st.s;
  if (st.busy || !passOffer(s)) return;
  render();
  $('#act')?.focus({ preventScroll: true });
  await persist(st.log.length);
  if (st.unsaved && st.s === s) render(); // 保存できなかったことを、欄に出す
}

/** 冒険を終える。end は、申し出を受ける takeOffer か、自分で終える endHere。終わったことを先に保存してから、最後の場面を頼む。 */
async function finish(end) {
  if (st.busy || (end === endHere && st.s.status !== 'down' && hasHostile(st.s)) || !end(st.s)) return;
  const start = pushLog(endEntry(st.s));
  await lastScene(start);
}

/** 最後の場面を、起きたことからGMに書いてもらう。頼み直しと、前の版で終わった冒険の書き直しも同じ。from は、先に保存しておく記録の始まり。 */
async function lastScene(from = null) {
  const at = st.log.findLastIndex((e) => e.type === 'ending');
  const { waiting: _w, untold: _u, narration: _n, ...entry } = st.log[at];
  const { rules, sid, s, log } = st;
  const ctl = begin({ ...entry, ending: true, retell: at, title: sceneOf(st.s) === 'fixed' ? '' : entry.title, narration: '', phase: 'GMが最後の場面を書いています…' });
  bringTo($('#log .entry.live'));
  if (from !== null) await persist(from);
  let back = at;
  try {
    const out = await tellEnding({ rules, data: st.data, gm: st.gm, s, log, signal: ctl.signal, onProgress: (x) => { if (st.sid === sid) progress(x); } });
    if (st.sid !== sid) { // 待つ間に、この冒険を離れた。書かれた文は、元の冒険にだけ入れる（消されていれば、何もしない）
      if (await st.store.sessions.load(sid).catch(() => null)) await persist(out.from, { sid, s: out.s, log: [...out.log, ...out.entries] });
      return;
    }
    st.s = out.s;
    st.log = out.log;
    back = out.from;
    for (const e of out.entries) pushLog(e);
  } catch (e) {
    if (st.sid !== sid) return;
    st.log[at] = { ...st.log[at], untold: `まだ届いていません。${e.message}` };
  }
  Object.assign(st, { ctl: null, live: null });
  await persist(back);
  if (st.sid !== sid) return;
  st.busy = false;
  render();
  if (st.log[at]?.untold) bringTo($('#log .entry.ending'));
}

async function wakeUp() {
  const s = st.s;
  if (st.busy || s.status !== 'down') return; // 続けて押されても、1回だけ
  const narration = wakeLine(s, 'あなた', s.pc.state.conditions?.includes('dead'), st.log);
  wakeParty(s);
  const start = st.log.length;
  pushLog({ type: 'system', narration });
  st.follow = true;
  render();
  showLast();
  await persist(start);
  if (st.unsaved && st.s === s) render(); // 保存できなかったことを、欄に出す
}
