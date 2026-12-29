// 冒険の画面（1人用セッション）。
// 1回の行動の流れは turn.mjs、記録などの部品は view.mjs、複数人の卓は table.mjs（進行）と party.mjs（画面）。
// 数値はすべてエンジンが決め、保存とAI呼び出しは app/adapters を通す。
import { h, $, twoStepButton, ensureSeen } from '../dom.mjs';
import { loadRules } from '../rules-loader.mjs';
import { createStore, makerSeen } from '../adapters/store.mjs';
import { createGm } from '../adapters/gm.mjs';
import { listScenarios, getScenario, getWorld } from '../catalog.mjs';
import { createFor, openCharacter } from '../charcreator/main.mjs';
import { setHero } from '../hero.mjs';
import { looksModern } from '../../engine/fate.mjs';
import { incidentsOf, incidentIdsOf, withIncidents } from '../../engine/incident.mjs';
import { thumbImg, characterArt, PAGE_ART } from '../art.mjs';
import { validateCharacter, checkAs, derivedValues } from '../../engine/points.mjs';
import { rulesFor, initSession, currentLocation, presentNpcs, exitsOf, follows, wakeParty } from '../../engine/resolve.mjs';
import { gearFacts, lostRelics, coins, ledger } from '../../engine/gear.mjs';
import { powersOf, markLine } from '../../engine/powers.mjs';
import { createHome } from './homecoming.mjs';
import { pastOf, worldNews, lineOf } from '../../engine/chronicle.mjs';
import { conditionName } from './prompts.mjs';
import { playTurn, summarize, SUMMARY_EVERY } from './turn.mjs';
import { openTable, createTable, writeError } from './table.mjs';
import { renderTables, renderRoom, partyPanel, talkPanel, othersLive, tableInput } from './party.mjs';
import { useView, bubble, clashBody, ATTITUDE, attitudeName, adjLine, rollChips, paragraphs, renderEntry, powerRows, bar, hurt } from './view.mjs';

const DEFAULT_WORLD = 'astra';
const SAMPLE_CHAR = new URL('../../docs/examples/character-sample.json', import.meta.url);

const st = {
  ready: false,
  data: null,
  store: null,
  gm: null,
  scenarios: [],
  worlds: new Map(),   // id → ワールド（一覧の検証用）
  issues: new Map(),   // キャラクターの添字 → 作成ルール上の問題
  // 一覧
  sessions: [],
  characters: [],
  pickChar: null,
  pickScenario: null,
  lobbyMsg: '',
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
  live: null, // 処理中の表示 { action, phase, adj, rolls, narration }
  error: '',
  home: null, // 終わった冒険の後始末 { key, home }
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
  if (!st.s && !st.table) { await openLobby(); return; }
  render();
  // 登録票でキャラクターを作って戻ってきたら、加わる欄の候補に出す
  if (st.table && !st.table.mySeat) { await loadCharacters(); render(); }
}

/** 開いている冒険と書きかけの行動文を引き継ぐ（ページの新しい版が届いたとき）。 */
export const playState = () => (st.table || st.sid ? { sid: st.table?.sid ?? st.sid, table: !!st.table, act: $('#act')?.value ?? '' } : null);
export function restorePlay(saved) {
  if (saved?.sid) st.resume = saved;
}

async function openLobby(msg = '') {
  st.table?.close();
  Object.assign(st, { table: null, sid: null, s: null, log: [], home: null, error: '', live: null, busy: false, unsaved: false, lobbyMsg: msg });
  st.sessions = await st.store.sessions.list().catch(() => []);
  await loadCharacters();
  await pickCharacter(st.pickChar);
}

/** 登録票のキャラクターと、その世界を読む。 */
async function loadCharacters() {
  const [chars, sample] = await Promise.all([
    st.store.characters.list().catch(() => []),
    fetch(SAMPLE_CHAR).then((r) => r.json()).catch(() => null),
  ]);
  st.characters = [...chars, ...(sample ? [{ ...sample, id: null, _sample: true }] : [])];
  st.pickChar = Math.min(st.pickChar ?? 0, st.characters.length - 1);
  // キャラクターごとの世界を読み、その世界のルールで作成ルール上の問題を数える
  // 世界は工房で手直しされているかもしれないので、開くたびに読み直す
  const issues = new Map();
  const worlds = new Map();
  for (const [i, ch] of st.characters.entries()) {
    const wid = ch.worldId ?? DEFAULT_WORLD;
    if (!worlds.has(wid)) worlds.set(wid, await getWorld(wid));
    const world = worlds.get(wid);
    if (!world) { issues.set(i, [`世界「${wid}」が見つかりません`]); continue; }
    const rules = rulesFor(st.data, world, null);
    const { errors } = validateCharacter(rules, ch, checkAs(ch));
    const { money } = ledger(rules, ch);
    issues.set(i, money < 0 ? [...errors, `持ち物の代金が、所持金より${coins(world, -money)}多くなっています`] : errors);
  }
  Object.assign(st, { issues, worlds });
}

async function pickCharacter(i) {
  st.pickChar = i;
  const ch = st.characters[i];
  st.scenarios = ch ? await listScenarios(ch.worldId ?? DEFAULT_WORLD) : [];
  if (!st.scenarios.some((x) => x.id === st.pickScenario)) st.pickScenario = st.scenarios[0]?.id ?? null;
  render();
}

const charIssues = (i) => st.issues.get(i) ?? [];

function renderLobby() {
  const resume = st.sessions.length
    ? st.sessions.map((x) => h('div', { class: 'lib-item' },
      h('div', { class: 'who' }, h('b', {}, `${x.pcName || '名前なし'} ／ ${x.scenarioTitle}`),
        h('span', {}, `${x.status === 'ended' ? `終了：${x.ending ?? ''}` : x.status === 'down' ? '倒れたまま' : '進行中'} ／ ${x.updatedAt ? new Date(x.updatedAt).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : ''}`)),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn small', onclick: () => openSession(x.id) }, '開く'),
        twoStepButton('削除', '本当に削除', async () => { await st.store.sessions.remove(x.id); openLobby('削除しました。'); }))))
    : [h('p', { class: 'empty' }, 'まだ冒険の記録はありません。')];

  const chars = st.characters.map((ch, i) => {
    const issues = charIssues(i);
    const radio = h('input', { type: 'radio', name: 'pick-char', id: `pc-${i}`, checked: st.pickChar === i });
    radio.addEventListener('change', () => pickCharacter(i));
    const world = st.worlds.get(ch.worldId ?? DEFAULT_WORLD);
    return h('label', { class: `pick${st.pickChar === i ? ' selected' : ''}`, for: `pc-${i}` },
      thumbImg(characterArt(ch, world)),
      h('span', { class: 'pick-title' }, radio, ch.name || '名前なし', ch._sample ? h('span', { class: 'meta' }, '見本') : null),
      h('span', { class: 'meta' }, `世界：${world?.title ?? ch.worldId ?? '不明'}${ch.worldId ? '' : '（未設定のためアストラとして扱う）'}`),
      ch.chronicle?.length ? h('span', { class: 'meta' }, `冒険${ch.chronicle.length}回。前回は「${ch.chronicle.at(-1).title}」`) : null,
      h('span', { class: 'pick-desc' }, (ch.concept || '').slice(0, 60)),
      issues.length ? h('span', { class: 'pick-warn' }, `${issues[0]}${issues.length > 1 ? `（ほかに${issues.length - 1}件）` : ''}。登録票で直してください`) : null);
  });

  const pickedWorld = st.worlds.get(st.characters[st.pickChar]?.worldId ?? DEFAULT_WORLD);
  const incidentNames = (ids) => incidentsOf(pickedWorld).filter((x) => ids.includes(x.id)).map((x) => x.name).join('＋');
  const scenarios = st.scenarios.map((sc) => {
    const incident = incidentNames(incidentIdsOf(pickedWorld, sc));
    const radio = h('input', { type: 'radio', name: 'pick-sc', id: `sc-${sc.id}`, checked: st.pickScenario === sc.id });
    radio.addEventListener('change', () => { st.pickScenario = sc.id; render(); });
    return h('label', { class: `pick wide-pick${st.pickScenario === sc.id ? ' selected' : ''}`, for: `sc-${sc.id}` },
      thumbImg(sc.cover),
      h('span', { class: 'pick-title' }, radio, sc.title, h('span', { class: 'meta' }, `${sc.players.min}〜${sc.players.max}人`)),
      incident ? h('span', { class: 'meta' }, `起きている異変：${incident}`) : null,
      st.characters[st.pickChar]?.chronicle?.some((r) => r.scenarioId === sc.id) ? h('span', { class: 'meta' }, 'このキャラクターで前にも遊んだシナリオです。前に遊んだときの出来事は、なかったこととして始まります') : null,
      makerSeen.has(sc.id) ? h('span', { class: 'pick-warn' }, '制作者として中身を見たシナリオです') : null,
      h('span', { class: 'pick-desc' }, sc.summary));
  });

  const chosen = st.characters[st.pickChar];
  const blocked = !chosen || charIssues(st.pickChar).length > 0 || !st.pickScenario;
  const chosenWorld = chosen ? pickedWorld : null;
  // 始めるボタンを押せないときは、何が足りないかをボタンの下に書く
  const missing = !blocked ? '' : !chosen ? 'キャラクターを選ぶと始められます。'
    : charIssues(st.pickChar).length ? `「${chosen.name || '名前なし'}」は、このままでは冒険に出られません（${charIssues(st.pickChar)[0]}）。登録票で直すと始められます。`
      : st.scenarios.length ? 'シナリオを選ぶと始められます。' : `「${chosenWorld?.title ?? 'この世界'}」のシナリオがまだないので、始められません。「シナリオ工房」で作ると、ここに出ます。`;
  // 想定と違う異変の話でも遊べる。食い違いだけ知らせる
  const scNow = st.scenarios.find((x) => x.id === st.pickScenario);
  const happening = scNow ? incidentIdsOf(chosenWorld, scNow) : [];
  const meant = chosen?.incident && happening.length && !happening.includes(chosen.incident) ? incidentNames([chosen.incident]) : '';
  return [
    st.lobbyMsg ? h('p', { class: 'status' }, st.lobbyMsg) : null,
    h('div', { class: 'lobby' },
      h('section', { class: 'sheet' }, h('div', { class: 'sec' },
        h('h2', {}, '新しい冒険'),
        h('h3', {}, 'キャラクター'),
        h('p', { class: 'hint' }, '登録票で保存したキャラクターから選びます。冒険が終わると、持ち物・お金・成長ポイント・冒険の記録が登録票に戻り、次の冒険へ引き継がれます。'),
        h('div', { class: 'picks' }, chars),
        h('h3', {}, `シナリオ（${chosenWorld?.title ?? ''}）`),
        scenarios.length ? h('div', { class: 'picks' }, scenarios)
          : h('p', { class: 'hint' }, 'この世界のシナリオはまだありません。「シナリオ工房」で作れます。'),
        meant ? h('p', { class: 'hint', id: 'incident-gap' }, `このキャラクターは「${meant}」に関わる人として作られています。このシナリオで起きているのは「${incidentNames(happening)}」です。そのままでも遊べます（GMが、知られていない例外として扱います）。`) : null,
        h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn primary', disabled: blocked, onclick: startSession }, 'ひとりで冒険を始める'),
          st.store.tables && st.tables.canWrite !== false ? h('button', { type: 'button', class: 'btn', id: 'btn-table', disabled: blocked || st.starting, onclick: startTable }, 'みんなで遊ぶ卓を立てる') : null),
        missing ? h('p', { class: 'hint', id: 'start-why' }, missing) : null,
        !st.gm?.available ? h('p', { class: 'hint' }, `いまはGMのAIを使えません。${st.gm?.reason ?? ''}冒険を始めて画面を見ることはできます。`) : null,
      )),
      h('section', { class: 'sheet' },
        renderTables(st.store.tables, st.tables, enterTable),
        h('div', { class: 'sec' },
          h('h2', {}, 'ひとり旅の続き'),
          h('div', { class: 'library' }, resume))),
    ),
  ];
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
  st.starting = true;
  render();
  try {
    const [world, scenario] = await Promise.all([getWorld(ch.worldId ?? DEFAULT_WORLD), getScenario(st.pickScenario)]);
    if (!world || !scenario) throw new Error('世界かシナリオが見つかりません');
    const { sid } = await createTable(st.store, { world, scenario, character: ch, characters: st.characters });
    st.starting = false;
    await enterTable(sid);
  } catch (e) {
    st.starting = false;
    st.lobbyMsg = `卓を立てられませんでした：${writeError(e)}`;
    render();
  }
}

async function enterTable(sid) {
  st.table?.close();
  Object.assign(st, { table: null, s: null, sid: null, log: [], home: null, follow: false, joinPick: null, unsaved: false, error: '' });
  let first = true;
  st.table = openTable({
    store: st.store, data: st.data, gm: st.gm, sid,
    askReroll: (options, rolls, signal) => askReroll(options, rolls, signal, REROLL_LIMIT_MS),
    onChange: (t) => {
      const grew = st.s && t.shown && t.shown.length > st.log.length;
      const began = t.live && !st.live; // この端末で解決が始まった
      const watching = (grew || began) && (lastInView() || (began && Date.now() - st.sentAt < 5000)); // 送った直後なら、記録の途中を見ていても結果のところへ送る
      syncTable(t);
      render();
      if (first && t.s) { first = false; if (st.log.length > 1) showLast(); } else if (watching) showLast();
      // 対決で裁定の返事を求められたら、その欄が見えるところまで送る
      const stage = t.raw?.clash ? `${t.raw.clash.no}:${t.raw.clash.phase}` : null;
      if (stage !== st.stage && /judge|choose/.test(stage ?? '')) $('.act-box.clash')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      st.stage = stage;
    },
  });
  syncTable(st.table);
  render();
  window.scrollTo({ top: 0 });
  if (!st.characters.length) { await loadCharacters(); render(); }
}

/** 画面の部品が見る値を、開いている卓に合わせる。 */
function syncTable(t) {
  Object.assign(st, { s: t.s, log: t.s ? t.shown : [], rules: t.rules, live: t.live, busy: !!t.busy?.live, error: t.error });
}

/** 最後の記録が画面に見えているか（読み返している最中に、勝手に動かさない）。 */
function lastInView() {
  return [...($('#log')?.children ?? [])].slice(-2).some((x) => { const r = x.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; });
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
  st.follow = true;
  st.sentAt = Date.now();
  input.value = '';
  await st.table.submit(text);
  if (st.table?.error) { const a = $('#act'); if (a && !a.value) a.value = text; }
}

/** 卓の部品に渡す、画面側の値と操作。 */
const tableCtx = () => ({
  gm: st.gm,
  characters: st.characters, issues: st.issues,
  joinPick: st.joinPick, // 選んだキャラクターのid（見本は '見本'）
  pickJoin: (id) => { st.joinPick = id; render(); },
  homing: !!st.table?.leftPid && !!st.home && ['idle', 'busy'].includes(st.home.home.phase), // 抜けた人の持ち物を、登録票へ戻している最中か
  createFor: (world) => { location.hash = '#create'; createFor(world); },
  submit: submitToTable,
  render,
  seal: (x) => { st.follow = true; st.table.seal(x); },
  declare: () => { const a = $('#act'); const text = a?.value.trim() ?? ''; if (a) a.value = ''; st.table.declare(text); },
  rewrite: async (text) => { await st.table.withdraw(); const a = $('#act'); if (a) { a.value = text; a.focus(); } },
  back: () => openLobby(),
  removeTable: async () => { const { sid } = st.table; st.table.close(); st.table = null; await st.store.tables.remove(sid).catch((e) => { st.lobbyMsg = writeError(e); }); openLobby(st.lobbyMsg || '卓を片づけました。'); },
});

async function startSession() {
  const ch = st.characters[st.pickChar];
  try {
    const world = await getWorld(ch.worldId ?? DEFAULT_WORLD);
    const loaded = await getScenario(st.pickScenario);
    if (!world || !loaded) throw new Error('世界かシナリオが見つかりません');
    const { source: _s, updatedAt: _u, ...scenario } = loaded;
    const { source: _ws, updatedAt: _wu, ...whole } = world;
    const w = withIncidents(whole, incidentIdsOf(whole, scenario)); // このシナリオで起きている異変を重ねた世界
    const rules = rulesFor(st.data, w, scenario);
    const { _sample, ...pc } = ch;
    pc.worldId ??= w.id;
    const s = initSession(rules, w, scenario, pc);
    const news = worldNews(st.characters, lineOf(s), [ch.id]);
    if (news.length) s.news = news;
    const loc = currentLocation(s);
    const last = pastOf(pc, lineOf(s)).recent[0];
    const log = [...(last ? [{ i: 0, type: 'recap', at: new Date().toISOString(), title: last.title, narration: [last.summary, last.place ? `終わりにいた場所：${last.place}` : ''].filter(Boolean).join('\n') }] : []), { i: last ? 1 : 0, type: 'intro', at: new Date().toISOString(), narration: `${scenario.start.introduction}\n\n${loc.public}`, location: loc.id }];
    s.logCount = log.length;
    const sid = await st.store.sessions.create(s);
    await st.store.sessions.saveLog(sid, log, 0);
    Object.assign(st, { sid, s, rules, log, error: '', home: null, unsaved: false, follow: false });
    render();
    window.scrollTo({ top: 0 });
  } catch (e) {
    st.lobbyMsg = `始められませんでした：${e.message ?? e.code ?? e}`;
    render();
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
    Object.assign(st, { sid: id, s: state, rules: rulesFor(st.data, state.world, state.scenario), log, error: '', home: null, unsaved: false, follow: false });
    render();
    if (log.length > 1) showLast(); else window.scrollTo({ top: 0 });
  } catch (e) {
    st.lobbyMsg = `開けませんでした：${e.message ?? e.code ?? e}`;
    render();
  }
}

// ---------- 描画 ----------

function render() {
  if (composing) { renderLater = true; return; }
  const el = root();
  const focus = document.activeElement?.closest?.('#view-play') ? document.activeElement : null;
  const typing = focus?.id && /^(TEXTAREA|INPUT)$/.test(focus.tagName) && focus.type !== 'radio' ? { id: focus.id, from: focus.selectionStart, to: focus.selectionEnd } : null;
  const kept = ['act', 'say'].map((id) => [id, $(`#${id}`)?.value ?? '']);
  // 記録の要素は使い回すので、描き直す途中で一瞬ページが縮む。読んでいる位置がずれないよう、その間だけ高さを保つ
  el.style.minHeight = st.s ? `${el.offsetHeight}px` : '';
  const open = [...el.querySelectorAll('details[data-key][open]')].map((x) => x.dataset.key); // 開いて読んでいる説明を閉じない
  const side = $('.play-side')?.scrollTop ?? 0;
  paint(el);
  for (const x of open.length ? el.querySelectorAll('details[data-key]') : []) if (open.includes(x.dataset.key)) x.open = true;
  if (side && $('.play-side')) $('.play-side').scrollTop = side;
  el.style.minHeight = '';
  for (const [id, value] of kept) { const a = $(`#${id}`); if (a && !a.value) a.value = value; }
  const a = typing && !st.busy ? $(`#${typing.id}`) : null;
  if (a && !a.disabled) { a.focus({ preventScroll: true }); if (typeof typing.from === 'number') a.setSelectionRange(typing.from, typing.to); }
}

function paint(el) {
  if (st.table && !st.s) {
    const t = st.table;
    setHero('play', { art: t.card?.cover || PAGE_ART.lobby, title: t.card?.title ?? '卓', lead: t.card ? `${t.card.worldTitle}　仲間を集めています` : '' });
    el.replaceChildren(renderRoom(t, tableCtx()));
    return;
  }
  if (!st.s) {
    const world = st.worlds?.get(st.characters?.[st.pickChar]?.worldId ?? DEFAULT_WORLD);
    setHero('play', { art: looksModern(world) ? PAGE_ART.lobbyModern : PAGE_ART.lobby, title: '冒険', lead: 'キャラクターとシナリオを選ぶと、冒険を始められます。' });
    el.replaceChildren(...renderLobby().filter(Boolean));
    return;
  }
  const loc = currentLocation(st.s);
  const art = (st.s.status === 'down' && PAGE_ART.down) || (st.s.status === 'ended' && PAGE_ART.ending) || loc.background || PAGE_ART.road;
  setHero('play', { art, title: loc.name, lead: [st.s.scenario.title, [st.s.day > 1 ? `${st.s.day}日目の` : '', st.s.time].join('')].filter(Boolean).join('　'), scene: true });
  useView({ s: st.s, rules: st.rules, me: st.table?.myPid ?? null, onReveal: (i) => st.table?.reveal(i), onDuel: (text) => st.table?.declare(text), onAudit: (e) => st.table.audit(e) });
  el.replaceChildren(h('div', { class: 'play' }, renderMain(), renderSide()));
}

/** 最後の記録の頭を、画面の上に寄せる。 */
function showLast() {
  const last = $('#log')?.lastElementChild;
  last?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function renderLive() {
  const L = st.live;
  if (!L) return null;
  if (L.clash) {
    return h('article', { class: 'entry live clash', 'aria-live': 'polite' }, L.parts ? clashBody(L) : null, L.phase ? h('p', { class: 'phase' }, L.phase) : null);
  }
  return h('article', { class: 'entry live', 'aria-live': 'polite' },
    bubble(L),
    L.adj ? adjLine(L.adj) : null,
    L.rolls?.length ? rollChips(L.rolls) : null,
    L.narration ? h('div', { class: 'narration' }, paragraphs(L.narration)) : null,
    L.choice ? h('div', { class: 'fate-choice' },
      h('p', {}, '判定に失敗した。運命を変えるか？'),
      h('div', { class: 'row-actions' },
        L.choice.options.map((o) => h('button', { type: 'button', class: 'btn primary', onclick: () => L.choice.done(o) }, `${o.name}で${o.force ? '成功に変える' : '振り直す'}（残り${o.left}回）`)),
        h('button', { type: 'button', class: 'btn', onclick: () => L.choice.done(null) }, 'このまま受け入れる'))) : null,
    L.phase ? h('p', { class: 'phase' }, L.phase) : null);
}

/** 失敗した判定を変えるかをプレイヤーに選んでもらう。中止は「受け入れる」と同じ。 */
function askReroll(options, rolls, signal, limitMs = 0) {
  return new Promise((resolve) => {
    const done = (o) => { clearTimeout(timer); if (st.live) st.live.choice = null; signal.removeEventListener('abort', quit); resolve(o); };
    const quit = () => done(null);
    const timer = limitMs ? setTimeout(quit, limitMs) : null;
    signal.addEventListener('abort', quit);
    Object.assign(st.live, { rolls, phase: limitMs ? `ほかの参加者が待っています。${limitMs / 1000}秒たつと、そのまま受け入れます。` : '', choice: { options, done } });
    render();
    $('.fate-choice .btn')?.focus({ preventScroll: true });
    $('.fate-choice')?.scrollIntoView({ block: 'center' }); // 選ばないと先へ進まないので、必ず見える位置に出す
  });
}

function renderMain() {
  const s = st.s;
  const entries = st.log.map(renderEntry);
  let input = null;
  const table = st.table;
  if (s.status === 'ended' && st.busy) input = h('div', { class: 'act-box end' }, h('p', { class: 'hint' }, '冒険の結果をまとめています…')); // 結果が保存されるまで、登録票へは何も戻さない
  else if (table && !table.myPid && table.leftPid) input = [partedBox(), s.status === 'ended' ? null : tableInput(table, tableCtx(), actForm)];
  else if (table && s.status !== 'ended') input = tableInput(table, tableCtx(), actForm);
  else if (table && !table.myPid) input = h('div', { class: 'act-box end' }, h('p', {}, `冒険は終わった。結末「${s.ending?.title ?? ''}」`));
  else if (s.status === 'active') input = actForm();
  else if (s.status === 'down') {
    input = h('div', { class: 'act-box down' },
      h('p', {}, s.pc.state.conditions?.includes('dead') ? 'あなたは命を落とした。' : 'あなたは気を失って倒れた。'),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', onclick: wakeUp }, s.pc.state.conditions?.includes('dead') ? '運命をやり直す（HP1で蘇る）' : 'HP1で目を覚ます'),
        h('button', { type: 'button', class: 'btn', onclick: () => openLobby() }, '一覧に戻る')));
  } else if (s.status === 'ended') {
    input = renderEnd();
  }
  return h('main', { class: 'sheet play-main' },
    h('div', { class: `log${st.follow ? ' follow' : ''}`, id: 'log' }, entries, renderLive() ?? (table ? othersLive(table) : null)),
    input);
}

/** 行動を書く欄。複数人の卓では、見出し・ボタン・添え書きを渡して使う。 */
function actForm({ send = submit, label = '行動する', note = null, extra = null } = {}) {
  const s = st.s;
  const d = derivedValues(st.rules, s.pc);
  const someone = presentNpcs(s).find((n) => n.def.kind === 'npc');
  const ta = h('textarea', { id: 'act', rows: 2, maxlength: 600, placeholder: `あなたの行動を書く（例：${someone ? `${someone.def.name}に、気になっていることを尋ねる` : '周りに変わったところがないか調べる'}）`, disabled: st.busy });
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); send(); } });
  const hints = [
    ...presentNpcs(s).filter((n) => n.def.kind === 'npc').map((n) => `${n.def.name}に話しかける`),
    '周りをよく調べる',
    ...powersOf(st.rules, s.pc).filter((p) => p.left !== 0 && p.eff.target !== 'defeated').slice(0, 2).map((p) => `「${p.name}」を使って、`),
    ...exitsOf(s).filter((x) => x.open).map((x) => x.label),
  ].slice(0, 7);
  return h('div', { class: 'act-box' },
    note,
    h('div', { class: 'act-top' }, h('label', { for: 'act', class: 'act-label' }, `${s.pc.name || 'あなた'}の行動`),
      h('span', { class: 'mini-status num' }, `HP ${s.pc.state.hp}/${d.hp}　MP ${s.pc.state.mp}/${d.mp}`)),
    ta,
    h('div', { class: 'filters quick' }, hints.map((t) => h('button', { type: 'button', class: 'filter', disabled: st.busy, onclick: () => { const a = $('#act'); a.value = t; a.focus(); } }, t))),
    h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn primary', id: 'btn-act', disabled: st.busy || (!st.table && !st.gm?.available), onclick: send }, st.busy ? '進行中…' : label),
      st.busy ? h('button', { type: 'button', class: 'btn', onclick: () => (st.table ? st.table.abort() : st.ctl?.abort()) }, '中止') : extra,
      h('span', { class: 'hint keys' }, 'Ctrl+Enter でも送れます')),
    !st.table && !st.gm?.available ? h('p', { class: 'hint' }, `いまはGMのAIを使えません。${st.gm?.reason ?? ''}`) : null,
    st.error ? h('p', { class: 'status error' }, st.error) : null);
}

/** 持ち物の一覧。押すと効き目が読める。身に着けている物を先に出す。 */
function bagRows(pc) {
  const item = (e) => {
    const def = st.rules.equipment.get(e.id);
    const left = def?.uses ? def.uses - (pc.state.used?.[`gear:${e.id}`] ?? 0) : null;
    const tags = [e.equipped ? (def?.kind === 'weapon' && !def.worn ? '手に持っている' : '身に着けている') : null, e.away ? '投げて手元にない' : null, e.temp ? '一晩で消える' : null, left !== null ? `残り${left}回` : null, def?.cursed ? '呪われている' : null].filter(Boolean);
    const facts = def ? gearFacts(st.rules, { ...def, notes: null }) : [];
    return h('li', {}, h('details', { 'data-key': `bag-${e.id}` },
      h('summary', {}, `${def?.name ?? e.id}${(e.qty ?? 1) > 1 ? ` ×${e.qty}` : ''}`, tags.length ? h('span', { class: 'meta' }, ` ${tags.join('・')}`) : null),
      h('p', {}, [facts.join('、') || '数値の効き目はない', def?.notes].filter(Boolean).join('。'))));
  };
  const lost = lostRelics(st.rules, pc);
  return [
    ...[...(pc.equipment ?? [])].sort((a, b) => !!b.equipped - !!a.equipped).map(item),
    lost.length ? h('li', { class: 'hint' }, `失くしている：${lost.map((x) => x.item.name).join('、')}`) : null,
    pc.keepsakes?.length ? h('li', { class: 'hint' }, `思い出の品：${pc.keepsakes.map((k) => k.name).join('、')}`) : null,
  ];
}

function renderSide() {
  const s = st.s;
  const pc = s.pc;
  const d = derivedValues(st.rules, pc);
  const npcs = presentNpcs(s);
  const allClues = s.scenario.locations.flatMap((l) => l.clues ?? []);
  // ひそかに見つけた手がかりは、見つけた本人にだけ見せる
  const clues = s.revealedClues.filter((id) => !s.clueOwner?.[id] || s.clueOwner[id] === st.table?.myPid);
  const powers = powerRows();
  const special = st.rules.origins.get(pc.origin?.type)?.reincarnated === false ? '覚醒スキル' : '転生技能';
  const states = [...(pc.state.conditions ?? []).map(conditionName), ...(pc.state.marks ?? []).map(markLine), ...(pc.state.borrowed ? [`${pc.state.borrowed.from}から得た「${pc.state.borrowed.name}」`] : [])];
  const mine = !st.table || st.table.myPid; // 見ているだけの人には、自分のPCの欄はない
  return h('aside', { class: 'window play-side', 'aria-label': 'ステータス' },
    st.table ? partyPanel(st.table, tableCtx()) : null,
    !mine ? null : h('div', { class: 'sec' },
      h('h2', {}, pc.name || '名前なし'),
      bar('HP', pc.state.hp, d.hp, pc.state.hp <= d.hp / 3 ? 'over' : ''),
      bar('MP', pc.state.mp, d.mp, 'mp'),
      states.length ? h('p', { class: 'hint' }, `状態：${states.join('、')}`) : null,
      powers.length ? [h('h3', {}, special), h('ul', { class: 'plain powers' }, powers)] : null,
      h('h3', {}, '持ち物'),
      h('ul', { class: 'plain powers bag' }, bagRows(pc), h('li', { class: 'hint' }, `所持金 ${coins(s.world, pc.money ?? 0)}`))),
    h('div', { class: 'sec' },
      h('h3', {}, 'この場にいる者'),
      npcs.length ? h('ul', { class: 'plain' }, npcs.map(({ def, rt }) => h('li', {}, def.name, ' ',
        rt.tamed ? h('span', { class: 'pill good' }, '配下') : h('span', { class: `pill ${ATTITUDE[rt.attitude]?.[1] ?? ''}` }, attitudeName(def, rt.attitude)),
        follows(s, def) ? [' ', h('span', { class: 'pill good' }, '同行中')] : null,
        rt.hp < (def.statblock?.hp ?? 10) ? h('span', { class: 'meta' }, ` ${hurt(rt, def)}`) : null)))
        : h('p', { class: 'hint' }, '誰もいない'),
      h('h3', {}, '行ける場所'),
      h('ul', { class: 'plain' }, exitsOf(s).filter((x) => x.open || x.hidden === false).map((x) => h('li', { class: x.open ? '' : 'closed' }, x.label, x.open ? '' : '（まだ通れない）'))),
      clues.length ? [h('h3', {}, '見つけた手がかり'), h('ul', { class: 'plain clues' }, clues.map((id) => h('li', {}, allClues.find((c) => c.id === id)?.text ?? id)))] : null),
    st.table ? talkPanel(st.table) : null,
    h('div', { class: 'sec' },
      h('h3', {}, 'あらすじ'),
      h('p', { class: 'hint' }, s.summary || `行動が${SUMMARY_EVERY}回に達すると、GMがここにあらすじをまとめます。`),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn small', disabled: st.busy, onclick: () => openLobby() }, '冒険の一覧に戻る'))));
}

/** 卓の途中で別れた人の欄。その時点までの持ち物と記録を、登録票に戻す。 */
function partedBox() {
  const s = st.s;
  const home = homeNow();
  return h('div', { class: 'act-box end' },
    h('p', { class: 'end-title' }, `${s.pc.name || 'あなた'}は、途中で一行と別れた。`),
    home.view(), toSheet(home));
}

const toSheet = (home) => (home.done ? h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn', id: 'btn-to-sheet', onclick: () => { location.hash = '#create'; openCharacter(home.characterId); } }, home.grew ? '登録票でポイントを使う' : '登録票を開く')) : null);

function renderEnd() {
  const s = st.s;
  if (st.unsaved && !st.table) {
    return h('div', { class: 'act-box end' }, h('p', { class: 'end-title' }, `冒険は終わった。結末「${s.ending?.title ?? ''}」`),
      h('p', { class: 'status error' }, st.error || '最後の結果を保存できていません。'),
      h('p', { class: 'hint' }, '保存できると、持ち物や記録が登録票に戻ります。'),
      h('div', { class: 'row-actions' }, h('button', { type: 'button', class: 'btn primary', onclick: async () => { st.error = ''; await persist(0); render(); } }, 'もう一度保存する')));
  }
  const home = homeNow();
  return h('div', { class: 'act-box end' },
    h('p', { class: 'end-title' }, `冒険は終わった。結末「${s.ending?.title ?? ''}」`),
    home.view(),
    toSheet(home),
    h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => openLobby() }, '冒険の一覧に戻る')));
}

/** 終わった冒険の後始末（homecoming.mjs）。開いている冒険ごとに1つ作り、最初に見せるときに登録票へ戻す。 */
function homeNow() {
  const key = st.table?.sid ?? st.sid;
  // 卓では、別のキャラクターで加わり直したり、抜けて戻ったりするたびに、後始末を新しく始める
  const pid = st.table ? st.s.actor : null;
  const seat = st.s.seatOf?.[pid];
  const trip = [pid, st.s.left?.[pid], st.s.pc.state.trip].join(':');
  if (st.home?.key !== key || st.home.trip !== trip) {
    const home = createHome({
      store: st.store, data: st.data, sid: key,
      gm: () => st.gm, s: () => st.s, rules: () => st.rules, log: () => st.log,
      growth: () => (st.table ? st.table.seats[seat]?.growth : st.s.growthApplied),
      markGrowth: async (points) => { if (st.table) await st.table.markSeat({ growth: points }, seat); else { st.s.growthApplied = points; await persist(st.log.length); } },
      markHome: async () => { if (st.table?.sid === key) { await st.table.markSeat({ home: true }, seat); await loadCharacters(); } }, // 抜けた人がもう一度加わるとき、戻したあとの登録票で加われるように読み直す
      render: () => { if (st.home?.key === key && st.s) render(); },
    });
    st.home = { key, trip, home };
  }
  // 卓の記録がまだ全部届いていないうちに戻すと、していたことが抜けるので、そろうまで待つ
  const whole = !st.table || (!st.table.loading && st.table.log.length >= (st.table.raw?.logCount ?? 0));
  if (whole && st.home.home.phase === 'idle') queueMicrotask(st.home.home.settle);
  return st.home.home;
}

// ---------- 進行 ----------

async function persist(fromIndex) {
  st.s.logCount = st.log.length;
  try {
    await st.store.sessions.save(st.sid, st.s);
    await st.store.sessions.saveLog(st.sid, st.log, fromIndex);
    st.unsaved = false;
  } catch (e) {
    st.unsaved = true;
    st.error = `記録を保存できませんでした：${e.message ?? e.code ?? e}`;
  }
}

function pushLog(entry) {
  const i = st.log.length;
  st.log.push({ i, at: new Date().toISOString(), ...entry });
  return i;
}

async function submit() {
  const input = $('#act');
  const text = input?.value.trim();
  if (st.busy) return;
  if (!text) { needAction(); return; }
  const rules = st.rules;
  const ctl = new AbortController();
  Object.assign(st, { busy: true, ctl, error: '', follow: true, live: { action: text, phase: 'GMが裁定しています…' } });
  if (input) input.value = '';
  render();
  showLast();

  const askChoice = (options, rolls) => askReroll(options, rolls, ctl.signal);
  let out;
  try {
    out = await playTurn({
      rules, data: st.data, gm: st.gm, s: st.s, log: st.log, text, signal: ctl.signal, askReroll: askChoice,
      onProgress: ({ state, ...x }) => { if (state) st.s = state; Object.assign(st.live, x); render(); },
    });
  } catch (e) {
    Object.assign(st, { busy: false, ctl: null, live: null, error: `${e.message}${ctl.signal.aborted ? '書いた行動は、欄に戻してあります。' : ''}` });
    render();
    $('#act').value = text;
    ensureSeen($('.act-box .status.error'), true);
    return;
  }
  const start = st.log.length;
  st.s = out.s;
  for (const e of out.entries) pushLog(e);
  Object.assign(st, { ctl: null, live: null });
  await persist(start);
  st.busy = false;
  render();
  if (await summarize(st.gm, st.s, st.log)) { await persist(st.log.length); render(); }
}

async function wakeUp() {
  const s = st.s;
  wakeParty(s);
  const start = st.log.length;
  pushLog({ type: 'system', narration: 'しばらくたってから、あなたは地面の上で目を覚ました。襲ってきた相手はもういない。体じゅうが痛い。' });
  await persist(start);
  render();
}
