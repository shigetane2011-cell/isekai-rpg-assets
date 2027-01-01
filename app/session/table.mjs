// 複数人の卓の進行（画面には触れない）。
// - 行動は、まず自分の欄（moves）に書く。順番が来たら、書いた人の端末が手番ロックを取って解決する。
// - その端末が閉じている・AIを使えないときは、ほかの参加者が「解決を進める」で引き継ぐ。
// - 状態と記録を書き換えるのは、手番ロックを持っている間だけ（withTurn を通す）。
// - PC同士の対決では、行動を moves でなく sealed に、封をして書く。段階は clash.mjs が1つずつ進める。
import {
  rulesFor, initParty, joinParty, leaveParty, setActor, packParty, partyOf, waitingFor, canAct, passTurn,
  runEvents, wakeParty, hasHostile, currentLocation, standing, pvpOf,
} from '../../engine/resolve.mjs';
import { makeSeal, whyNoClash, startClash, sealersOf, objectionsLeft, answerPact, auditClash } from '../../engine/pvp.mjs';
import { incidentIdsOf, withIncidents } from '../../engine/incident.mjs';
import { worldNews, lineOf, lastLine } from '../../engine/chronicle.mjs';
import { makerSeen } from '../adapters/store.mjs';
import { clashNeeds, stepClash, judgeClash, dropMoves, sealOf, pvpLabel, wasLabel, STEP_LABEL } from './clash.mjs';
import { createHere } from './here.mjs';
import { stepsOf } from '../../engine/steps.mjs';
import { takeOffer, passOffer, endHere, sceneOf } from '../../engine/improv.mjs';
import { playTurn, tellAgain, tellOpening, plainOpening, canReopen, tellEnding, endEntry, summarize } from './turn.mjs';
import { outcomeOf, wakeLine, firstMet, veil } from './outcome.mjs';
import { resultLines } from './prompts.mjs';

const LEASE_MS = 60000;
const RENEW_MS = 20000;
const GIVE_UP_MS = 150000; // ほかの端末の解決を待つ上限
const POLL_MS = 2500;
const GRACE_MS = 30000; // 対決で、返事のない人を待つ時間。過ぎたら、待たずに進められる
const TAKEOVER_MS = 3500; // 対決を進める係の端末が動かないとき、次の人の端末が代わるまでの時間
const SKIP_LEFT_MS = 60000; // 離れている人の番を、飛ばせるようになるまでの時間
const SKIP_SLOW_MS = 180000; // 見ているのに書き始めない人の番を、飛ばせるようになるまでの時間
const TAKE_MS = 6000; // 書いてあるのに本人の端末が解決を始めない行動を、ほかの人が引き受けられるようになるまでの時間
const LOOK_MS = 4000; // 時間がたって変わる表示（離れている時間など）を確かめ直す間隔
const rnd = () => crypto.randomUUID().slice(0, 13);
const wait = (ms, signal) => new Promise((ok, ng) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); ng({ code: 'cancelled', message: '中止しました。' }); }, { once: true });
});

const NO_WRITE = 'この卓に書き込めません。ページの持ち主に、あなたのメールアドレスを「編集者」として招待してもらってください（公開リンクで開いた場合は書き込めません）。';
export const writeError = (e) => (e?.code === 'invalid_argument' ? NO_WRITE : e?.message ?? e?.code ?? String(e));

/** 自作の世界を卓で共有するときのid。作った人ごとに違う印を付け、ほかの人の世界と混ざらないようにする。 */
export function sharedWorldId(worldId, ownerId) {
  let n = 0x811c9dc5;
  for (const c of ownerId) n = Math.imul(n ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return `${worldId}_${n.toString(36).padStart(6, '0').slice(-6)}`;
}

/** 参加者が持ち寄った「この世界のうわさ」（ほかのキャラクターの冒険が残した変化）を、重ならないように足す。 */
function addNews(s, news = []) {
  const known = new Set((s.news ?? []).map((x) => x.sid));
  const add = news.filter((x) => !known.has(x.sid) && x.scenarioId !== s.scenarioId);
  if (add.length) s.news = [...(s.news ?? []), ...add].slice(-8);
}

/** 工房で制作者として中身を見た人の席に付ける印。控室で全員に見える。 */
const peeked = (world, scenario) => (makerSeen.has(scenario?.id) || makerSeen.has(world?.id) ? { peeked: true } : {});

/** 控室で、その席の人（seat がなければ、だれか）が加わったあとに、争いの決めごとが変わっていれば、変わる前の内容。元に戻っていれば null。 */
function ruleBefore(s, seat = null) {
  const now = pvpOf(s);
  const was = (s.pvpWas ?? []).find((x) => !seat || x.seats.includes(seat));
  return was && (was.mode !== now.mode || (now.mode !== 'off' && was.nonLethal !== now.nonLethal)) ? was : null;
}

/** 卓を立てる。世界とシナリオは丸ごと写すので、参加者は作り手の保管庫を読めなくても遊べる。 */
export async function createTable(store, { world, scenario, character, characters = [] }) {
  const T = store.tables;
  const strip = ({ source: _s, updatedAt: _u, _sample: _p, tale: _t, bond: _b, ...x }) => structuredClone(x);
  const whole = strip(world);
  const sc = strip(scenario);
  if (world.source === 'mine') {
    whole.originId = whole.id; // ひとり旅の記録と、同じ世界の話としてつなげるため
    whole.id = sharedWorldId(whole.id, T.me.id);
    await T.worlds.share(whole);
  }
  const w = withIncidents(whole, incidentIdsOf(whole, sc)); // 卓に写すのは、このシナリオで起きている異変を重ねた世界
  sc.worldId = w.id;
  const news = worldNews(characters, lineOf({ world: w, scenario: sc }), [character.id]);
  return T.create({
    card: {
      status: 'lobby', title: sc.title, worldId: w.id, worldTitle: w.title, summary: sc.summary,
      cover: sc.locations.find((l) => l.id === sc.start.locationId)?.background ?? null, players: sc.players, waiting: [], ending: null, pvp: pvpOf({ scenario: sc }).mode,
    },
    state: { kind: 'party', status: 'lobby', world: w, scenario: sc, rev: 0, logCount: 0 },
    log: [],
    seat: { by: [T.me.id], pc: { ...strip(character), worldId: w.id }, joinedAt: new Date().toISOString(), ...(news.length ? { news } : {}), ...peeked(world, scenario) },
  });
}

/**
 * 卓を開く。変化があるたびに onChange(t) を呼ぶ。この端末で解決している途中の、描写の文が伸びただけのときは onLive(t) だけを呼ぶ（画面全体を作り直すと、押している途中のボタンが消えて効かないため）。
 * t の主な中身：card / s（状態。s.pc は自分のPC）/ log / seats / talk / mySeat / myPid / leftSeat・leftPid（途中で別れた自分のPC）/ rules / busy / live / joining（加わる途中か）/ error
 */
export function openTable({ store, data, gm, sid, onChange, onLive, onClose = () => {}, askReroll }) {
  const T = store.tables;
  const holder = `tab-${rnd()}${rnd()}`;
  const t = {
    sid, card: null, raw: null, s: null, log: [], seats: {}, moves: {}, sealed: {}, talk: {}, lock: null, rules: null,
    mySeat: null, myPid: null, leftSeat: null, leftPid: null, loading: true, stale: false, error: '', gone: false,
    busy: null, live: null, failed: new Map(), joining: false,
    objecting: new Set(), voting: false, // 対決：異議を出そうとしている裁定、再裁定の最中か
  };
  let closed = false;
  let ctl = null;
  let lockTimer = null;
  let paused = false; // 続けて失敗しないよう、うまくいかなかったら自動では進めない
  let confirmed = false; // 最初の値がすべて届いたか
  let mine = null; // 対決で自分が出した封の控え { no, list: [{ open, hashes }] }
  let opening = false;
  let stage = { key: null, at: 0 }; // 対決のいまの段階と、それを見始めた時刻
  let stageTimer = null;
  let stepTimer = null;
  const since = new Map(); // 番が来た・行動が書かれた、と知った時刻（この端末の時計）
  let looked = '';
  const changed = () => { if (!closed) { looked = lookOf(); onChange(t); } };
  /** 解決の途中経過を t.live に写す。状態が変わったときだけ、画面全体に知らせる。 */
  const goOn = (state, x) => { Object.assign(t.live, x); if (state) changed(); else if (!closed) onLive(t); };
  const here = createHere((x) => (t.mySeat && !t.gone ? T.saveHere(sid, t.mySeat, { ...x, ai: !!gm.available }) : null));
  const lookTimer = setInterval(() => { if (looked !== lookOf()) changed(); }, LOOK_MS);

  // ---------- 購読 ----------

  const off = T.watch(sid, (key, v) => {
    if (key === 'here') {
      here.hear(v);
      if (looked !== lookOf()) changed();
      return;
    }
    if (key === 'state') {
      if (v && v.rev >= (t.raw?.rev ?? -1)) t.raw = v; // 自分が書いたものより古い値は使わない
    } else if (key === 'log') t.log = keepSame(t.log, v);
    else t[key] = v;
    derive();
    changed();
    auto();
  }, ({ loading, stale, error }) => {
    Object.assign(t, { loading, stale });
    confirmed = !loading && !stale;
    if (error) t.error = error.code === 'revoked' ? 'この卓を見られなくなりました。' : `読み込みが止まりました（${error.code}）。ページを開き直してください。`;
    changed();
  });

  /** 変わっていない記録は同じものを使い続ける（画面の描き直しを減らし、開いた欄を閉じさせない）。あとから変わるのは、明かした行動、頼み直した描写、結末。 */
  const keepSame = (old, next) => next.map((e, i) => (old[i] && ['at', 'visibility', 'narration', 'untold', 'title', 'waiting'].every((k) => old[i][k] === e[k]) ? old[i] : structuredClone(e)));

  function derive() {
    t.gone = confirmed && !t.card;
    if (t.gone) { t.s = null; return; }
    const own = (seat) => !!t.seats[seat]?.by?.includes(T.me.id);
    // 一行から抜けたPCの席は、「抜けた」の印を保存しそこねていても、もう使わない
    const was = t.mySeat;
    const parted = (t.raw?.members ?? []).filter((id) => t.raw.pcs[id].away && own(t.raw.seatOf[id]));
    t.mySeat = Object.entries(t.seats).find(([seat, x]) => x && !x.left && own(seat) && !parted.some((id) => t.raw.seatOf[id] === seat))?.[0] ?? null;
    if (t.mySeat && t.mySeat !== was) here.again();
    t.torn = parted.map((id) => t.raw.seatOf[id]).filter((seat) => !t.seats[seat].left);
    if (!t.raw || t.raw.status === 'lobby') Object.assign(t, { leftSeat: null, leftPid: null });
    if (!t.raw) return;
    const from = `${t.raw.scenario?.id}/${t.raw.scenario?.ruleExtensions?.equipment?.length ?? 0}`; // 話の中で作り足した品も、ルールの索引に入れる
    if (!t.rules || t.rulesOf !== from) { t.rules = rulesFor(data, t.raw.world, t.raw.scenario); t.rulesOf = from; }
    if (t.busy?.live) return; // 自分の端末で解決している間は、その途中の状態を見せる
    if (t.raw.status === 'lobby') { t.s = null; t.myPid = null; return; }
    watchStage();
    const s = structuredClone(t.raw);
    t.myPid = s.members.find((id) => s.seatOf[id] === t.mySeat && !s.pcs[id].away) ?? null;
    Object.assign(t, { leftSeat: null, leftPid: null });
    if (!t.myPid) { // 別れた自分のPC。何人もいれば、まだ登録票に戻していない人を先に、次に、あとで別れた人を選ぶ
      const later = (a, b) => (s.left?.[b] ?? 0) - (s.left?.[a] ?? 0);
      const owes = (id) => !!s.pcs[id].id && !t.seats[s.seatOf[id]].home; // 見本のキャラクターには、戻す先がない
      t.leftPid = parted.sort((a, b) => Number(owes(b)) - Number(owes(a)) || later(a, b))[0] ?? null;
      t.leftSeat = t.leftPid ? s.seatOf[t.leftPid] : null;
    }
    t.s = setActor(s, t.myPid ?? t.leftPid ?? partyOf(s)[0]?.id ?? s.members[0]);
    t.shown = t.log.slice(0, s.logCount);
    watchWait();
  }

  const seatOf = (id) => t.raw?.seatOf?.[id];
  /** まだ解決していない行動。 */
  function pending(id) {
    const m = t.moves[seatOf(id)];
    return m?.text && m.id !== t.raw.done?.[id] ? m : null;
  }
  /** その人の様子。自分は、いつでも見ている扱い。 */
  function hereOf(id) {
    return id === t.myPid ? { on: 'open', ms: 0, ai: gm.available } : here.of(seatOf(id));
  }
  /** 番が来た人と、書かれた行動を、知った時刻と一緒に覚える。済んだものは忘れる。 */
  function watchWait() {
    const keys = new Set(t.raw.status === 'active' ? waitingFor(t.rules, t.raw).flatMap((id) => [canAct(t.rules, t.raw, id) ? `turn:${t.raw.round}:${id}` : null, pending(id) ? `move:${pending(id).id}` : null]) : []);
    keys.delete(null);
    for (const k of since.keys()) if (!keys.has(k)) since.delete(k);
    for (const k of keys) if (!since.has(k)) since.set(k, Date.now());
  }
  const waited = (key) => (since.has(key) ? Date.now() - since.get(key) : 0);
  /** その人の番を飛ばしてよいか。書いている間は飛ばさない。離れているか、しばらく動きがないときだけ。 */
  function maySkip(id) {
    if (!canAct(t.rules, t.raw, id) || pending(id)) return false;
    const h = hereOf(id);
    if (h?.on === 'typing') return false;
    return !h || (h.on === 'away' && h.ms >= SKIP_LEFT_MS) || waited(`turn:${t.raw.round}:${id}`) >= SKIP_SLOW_MS;
  }
  /** 書いてある行動を、代わりに解決してよいか。本人の端末がすぐ始めるはずのときは、少し待つ。 */
  function mayTake(id) {
    const m = pending(id);
    if (!m || !gm.available || !canAct(t.rules, t.raw, id)) return false;
    const h = hereOf(id);
    return !h || h.on === 'away' || !h.ai || waited(`move:${m.id}`) >= TAKE_MS;
  }
  /** 時間がたつだけで変わる表示を、ひとつの文にまとめたもの。変わったら描き直す。 */
  function lookOf() {
    if (!t.raw?.members || !t.rules || t.busy?.live) return '';
    return JSON.stringify(partyOf(t.raw).filter((x) => x.id !== t.myPid).map(({ id }) => {
      const h = hereOf(id);
      return [h?.on, h?.on === 'away' && Math.floor(h.ms / 60000), maySkip(id), mayTake(id)];
    }));
  }
  /** 対決の段階が変わったら、見始めた時刻を覚え直す。 */
  function watchStage() {
    const c = t.raw.status === 'active' ? t.raw.clash : null;
    const key = c ? `${c.no}:${c.phase}` : null;
    if (key === stage.key) return;
    if (c && stage.key?.split(':')[0] !== String(c.no)) t.objecting = new Set();
    stage = { key, at: Date.now() };
    clearTimeout(stageTimer);
    clearTimeout(stepTimer);
    stepTimer = null;
    if (key) stageTimer = setTimeout(changed, GRACE_MS + 300);
  }
  /** ほかの端末が、いま何かを解決しているか。 */
  function othersWork() {
    const L = t.lock;
    if (!L?.by || L.holder === holder) return null;
    const left = Date.parse(L.until) - Date.now();
    if (!(left > 0)) return null;
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => { changed(); auto(); }, left + 500);
    return L;
  }

  // ---------- 手番ロック ----------

  // shown：待っている人にも先に見せてよい、解決の途中の中身（行動の文・裁定・サイコロ・結論）。前の分が残らないように、ないときも null を書く
  const note = (label, extra = {}) => ({ by: myName(), holder, label, until: new Date(Date.now() + LEASE_MS).toISOString(), pid: null, shown: null, ...extra });
  const myName = () => t.seats[t.mySeat]?.pc?.name || '参加者';

  async function take(label, extra, signal) {
    const limit = Date.now() + GIVE_UP_MS;
    for (;;) {
      const r = await T.acquireTurn(sid, holder, LEASE_MS, note(label, extra));
      if (r.acquired) return;
      if (Date.now() > limit) throw { code: 'busy', message: 'ほかの端末の処理が終わりません。少し待ってからもう一度試してください。' };
      if (!t.busy.waiting) { t.busy.waiting = true; changed(); }
      await wait(POLL_MS + Math.random() * 1000, signal);
    }
  }

  /**
   * 手番ロックを取り、いまの状態を読み直してから fn を呼ぶ。fn が返した { s, log?, entries, from? } を書き込む。
   * fn が null を返したら何も書かない（待っている間に、ほかの端末が済ませたときなど）。extra はロックに載せる目印で、途中で書き足せば、そのあとの取り直しに乗る。
   */
  async function withTurn(label, fn, { extra = {}, onFail = null, then = null } = {}) {
    if (t.busy || closed) return false;
    ctl = new AbortController();
    const { signal } = ctl;
    t.busy = { label, waiting: false };
    Object.assign(t, { error: '', sceneError: '' });
    changed();
    let timer = null;
    let lost = false;
    let ok = false;
    try {
      await take(label, extra, signal);
      t.busy.waiting = false;
      timer = setInterval(async () => {
        const r = await T.acquireTurn(sid, holder, LEASE_MS, note(label, extra)).catch(() => null);
        if (r && !r.acquired) { lost = true; ctl?.abort(); }
      }, RENEW_MS);
      const cur = await T.load(sid);
      const commit = async (out) => {
        const log = out.log ?? [...cur.log];
        const from = out.from ?? log.length;
        for (const e of out.entries ?? []) log.push({ i: log.length, at: new Date().toISOString(), ...e });
        const s = { ...out.s, rev: (cur.state.rev += 1) };
        // 書く直前に、ロックがまだ自分のものか、ほかの端末が先に進めていないかを確かめる
        const r = await T.acquireTurn(sid, holder, LEASE_MS, note(label, extra));
        if (!r.acquired || (await T.rev(sid)) !== s.rev - 1) throw { code: 'lost', message: 'ほかの参加者が先に進めていたため、この端末での結果は使いませんでした。' };
        const state = JSON.parse(JSON.stringify(packParty(s)));
        await T.save(sid, { state, log, fromIndex: from, card: { ...cardOf(s, cur.seats), last: lastLine(log) } });
        cur.state = state;
        cur.log = log;
        t.raw = { ...state, logCount: log.length };
        t.log = keepSame(t.log, log);
      };
      const out = await fn(cur, signal);
      if (out) {
        await commit(out);
        ok = true;
        if (extra.shown) { // 記録に載ったので、途中の表示はしまう
          extra.shown = null;
          T.acquireTurn(sid, holder, LEASE_MS, note(label, extra)).catch(() => {});
        }
        t.busy.live = false;
        t.live = null;
        derive();
        changed();
        // あらすじは、同じロックを持っている間にまとめる
        if (then) {
          const s = setActor(structuredClone(cur.state), out.s.actor ?? cur.state.members[0]);
          const more = await then(s, cur.log, signal);
          if (more) await commit(more === true ? { s, entries: [] } : more);
        }
      }
    } catch (e) {
      const mine = lost ? { code: 'lost', message: 'ほかの参加者が引き継いだため、この端末での処理を止めました。' } : e;
      // 終わった冒険では、行動の欄がもうないので、「冒険のあと」の欄に出す（t.error は、持ち物を戻したときに消える）
      if (t.raw?.status === 'ended' && !['cancelled', 'lost'].includes(mine.code)) t.sceneError = `最後の場面を保存できませんでした。もう一度書いてもらってください。（${writeError(mine)}）`;
      if (!ok) {
        t.error = mine.code === 'cancelled' ? mine.message ?? '' : writeError(mine);
        paused = !['busy', 'lost', 'cancelled'].includes(mine.code);
        onFail?.(mine);
      }
    } finally {
      clearInterval(timer);
      if (!lost) await T.releaseTurn(sid, holder);
      t.busy = null;
      t.live = null;
      ctl = null;
      derive();
      changed();
      auto();
    }
    return ok;
  }

  /** 卓の札に出す要点。 */
  function cardOf(s, seats) {
    const party = partyOf(s);
    return {
      status: s.status, ending: s.ending?.title ?? null, location: currentLocation(s)?.name ?? null,
      waiting: s.status !== 'active' ? [] : (s.clash ? sealersOf(t.rules, s) : party.map((x) => x.id).filter((id) => canAct(t.rules, s, id))).map((id) => s.seatOf[id]),
      pvp: pvpOf(s).mode,
      people: Object.fromEntries(Object.entries(seats).map(([id, x]) => [id, x.left ? null : { name: x.pc.name, by: x.by }])),
    };
  }

  // ---------- 自動で進めること ----------

  /** 自分の席がまだ一行にいなければ加わり、自分の行動の順番が来ていれば解決する。 */
  function auto() {
    if (closed || paused || !confirmed || t.busy || t.gone || !t.raw) return;
    if (t.torn?.length) mendSeat(t.torn[0]);
    if (!canJoin(t.raw)) return;
    if (t.raw.clash) { autoClash(); return; }
    if (t.mySeat && !everIn(t.raw)) { joinIn(); return; }
    const m = t.myPid && gm.available ? pending(t.myPid) : null;
    if (m && !t.failed.has(m.id) && canAct(t.rules, t.raw, t.myPid)) resolve(t.myPid);
  }

  /** 進行中か、全員が倒れたまま誰もいなくなった卓なら、加われる。 */
  const canJoin = (s) => s.status === 'active' || (s.status === 'down' && !partyOf(s).length);
  /** 抜けたときに席の印を保存できていなければ、付け直す。 */
  let mending = false;
  async function mendSeat(id) {
    if (mending) return;
    mending = true;
    try { await partSeat(id); } catch { /* 次に開いたときに、また試す */ } finally { mending = false; }
    derive();
    changed();
  }
  /** 席の一部だけを書き換える。「抜けた」と「登録票へ戻し終えた」の印は、並んで書かれることがある。 */
  async function patchSeat(id, x) {
    await T.patchSeat(sid, id, x);
    if (t.seats[id]) t.seats = { ...t.seats, [id]: { ...t.seats[id], ...x } };
  }
  /** 席に「抜けた」の印を付ける。席は、本人の持ち物を登録票へ戻すのに使うので残す。 */
  async function partSeat(id) {
    await patchSeat(id, { left: true });
    await T.patchCard(sid, { people: { [id]: null } });
  }

  // ---------- PC同士の対決 ----------

  const putSealed = async (x) => {
    await T.saveSealed(sid, t.mySeat, x);
    t.sealed = { ...t.sealed, [t.mySeat]: x };
  };
  const mySeal = () => sealOf(t.raw, t.sealed, t.myPid);
  /** 確定した封に合う、手元の控え。書き直したものを含めて探す。 */
  const myCopy = () => (mine?.no === t.raw.clash.no ? mine.list.find((x) => x.hashes.hash === t.raw.clash.seals?.[t.myPid]?.hash) : null);

  /** 自分の封を開く。本文は全員の封が確定してから、乱数の種は裁定が決まってから見せる。 */
  async function openMine() {
    const c = t.raw.clash;
    const x = t.myPid && c.seals?.[t.myPid] ? myCopy() : null;
    const d = x ? mySeal() : null;
    if (!x || opening) return;
    const { seed, ...text } = x.open;
    const add = c.phase === 'open' && typeof d?.salt !== 'string' ? text : c.phase === 'roll' && !d?.seed ? { ...text, seed } : null;
    if (!add) return;
    opening = true;
    try { await putSealed({ ...d, no: c.no, ...x.hashes, ...add }); } catch (e) { t.error = writeError(e); } finally { opening = false; }
    changed();
    auto();
  }

  /** 揃っていたら段階を進める。始めた人の端末がまず動き、動かなければ、ほかの人の端末が順に代わる。 */
  function autoClash() {
    openMine();
    const s = t.raw;
    const need = clashNeeds(t.rules, s, t.sealed);
    if (!t.myPid || need.waiting.length || (need.ai && !gm.available) || othersWork()) return;
    const rank = [...new Set([s.clash.by, ...s.members])].filter((id) => s.pcs[id] && !s.pcs[id].away).indexOf(t.myPid);
    if (rank === 0) { advance(); return; }
    stepTimer ??= setTimeout(() => {
      stepTimer = null;
      if (closed || paused || t.busy || !t.raw?.clash || othersWork()) return;
      if (!clashNeeds(t.rules, t.raw, t.sealed).waiting.length) advance();
    }, rank * TAKEOVER_MS);
  }

  /** 対決の段階を1つ進める。force なら、返事のない人を待たない。 */
  function advance(force = false) {
    const { no, phase } = t.raw.clash;
    const extra = {};
    return withTurn(STEP_LABEL[phase], async (cur, signal) => {
      const s = cur.state;
      if (s.status !== 'active' || s.clash?.no !== no || s.clash.phase !== phase) return null;
      setActor(s, t.myPid ?? s.members[0]);
      const show = phase === 'open' || phase === 'roll';
      if (show) { t.live = { clash: true, phase: `${STEP_LABEL[phase]}…` }; changed(); }
      return stepClash({
        rules: t.rules, data, gm, sid, s, log: cur.log, sealed: cur.sealed, moves: cur.moves, force, signal,
        onProgress: ({ state, ...x }) => {
          if (state) { t.busy.live = true; t.s = setActor(structuredClone(state), t.myPid ?? t.leftPid ?? s.members[0]); }
          if (x.parts) showOthers(extra, { clash: true, parts: x.parts });
          goOn(state, x);
        },
      });
    }, { extra, then: phase === 'roll' ? (s, log) => summarize(gm, s, log) : null });
  }

  /** 進行中の卓に合流する。 */
  // 一行から抜けた席は、もう使わない（また加わる人には、新しい席を用意する）
  const everIn = (s) => s.members.some((id) => s.seatOf[id] === t.mySeat);
  const joinIn = () => withTurn('一行に合流しています', (cur) => {
    const seat = cur.seats[t.mySeat];
    const s = cur.state;
    if (!seat || !canJoin(s) || s.clash || everIn(s)) return null;
    setActor(s, joinParty(t.rules, s, seat.pc, t.mySeat, 4, sid));
    addNews(s, seat.news);
    return { s, entries: [{ type: 'system', narration: `${seat.pc.name || '名前なし'}が一行に加わった。` }] };
  });

  /** サイコロまで済んだ行動を、描写ができる前に、待っている人にも見せる。届かなくても、解決は進める。 */
  function showOthers(extra, shown) {
    extra.shown = shown;
    T.acquireTurn(sid, holder, LEASE_MS, note(t.busy.label, extra)).catch(() => {});
  }

  /** 書いてある行動を解決する。本人でなければ引き継ぎ（失敗を変える力は、本人がいないので使わない）。 */
  function resolve(id) {
    const own = id === t.myPid;
    const name = t.raw.pcs[id].name || '名前なし';
    const extra = { pid: id };
    let move = null;
    return withTurn(`${name}の行動を解決しています`, async (cur, signal) => {
      const s = cur.state;
      move = cur.moves[s.seatOf[id]];
      if (!move?.text || move.id === s.done[id] || !canAct(t.rules, s, id)) return null;
      setActor(s, id);
      t.busy.live = true;
      t.live = { action: move.text, pid: id, who: name, phase: 'GMが裁定しています…' };
      changed();
      const out = await playTurn({
        rules: t.rules, data, gm, s, log: cur.log, text: move.text, signal,
        askReroll: own ? (options, rolls) => askReroll(options, rolls, signal) : null,
        onProgress: ({ state, ...x }) => {
          if (state) {
            t.s = setActor(structuredClone(state), t.myPid ?? t.leftPid ?? id);
            if (x.adj.visibility !== 'actor') showOthers(extra, { action: move.text, adj: x.adj, rolls: x.rolls, outcome: x.outcome }); // ひそかな行動は、終わるまで何も見せない
          }
          goOn(state, x);
        },
      });
      out.s.done[id] = move.id;
      return out;
    }, {
      extra,
      onFail: (e) => { if (move && e.code !== 'lost') t.failed.set(move.id, e.message); },
      then: (s, log) => summarize(gm, s, log),
    });
  }

  // ---------- 参加者の操作 ----------

  T.loadSecret(sid).then((x) => { mine ??= x; if (x) { changed(); auto(); } }).catch(() => {});

  const act = async (fn) => {
    try { t.error = ''; paused = false; await fn(); } catch (e) { t.error = writeError(e); }
    derive();
    changed();
    auto();
  };

  /** 席に着く操作。続けて押されても、席は1つだけにする。 */
  async function sitDown(fn) {
    if (t.mySeat || t.joining) return;
    t.joining = true;
    changed();
    await act(fn).finally(() => { t.joining = false; });
    changed();
  }

  /** 最後の場面を頼む。届かなければ、その訳を結末の記録に残す（あとで頼み直せる）。 */
  function lastScene(s, log, signal) {
    const i = log.findLastIndex((e) => e.type === 'ending');
    const { untold: _u, waiting: _w, ...entry } = log[i];
    t.busy.live = true;
    t.live = { ...entry, ending: true, retell: i, title: sceneOf(s) === 'fixed' ? '' : entry.title, narration: '', phase: 'GMが最後の場面を書いています…' };
    changed();
    return tellEnding({ rules: t.rules, data, gm, s, log, signal, onProgress: (x) => goOn(null, x) })
      .catch((e) => ({ s, log: log.slice(0, i), from: i, entries: [{ ...log[i], untold: `まだ届いていません。${e.message}` }, ...log.slice(i + 1)] }));
  }

  /** 始まりの場面を、集まったPCに合わせて書いてもらう。届かなければ、用意の導入のまま始める。 */
  function openScene(s, log, signal) {
    const i = log.findIndex((e) => e.type === 'intro');
    t.busy.live = true;
    t.live = { type: 'intro', intro: true, retell: i, narration: '', phase: 'GMが始まりの場面を書いています…' };
    changed();
    return tellOpening({ rules: t.rules, data, gm, s, log, signal, onProgress: (x) => goOn(null, x) }).catch(() => null);
  }

  return Object.assign(t, {
    pending, othersWork, resolve,
    me: T.me,
    isHost: () => !!t.seats[t.card?.host]?.by?.includes(T.me.id), // 立てた人が抜けて、別の席で戻っても変わらない
    /** 冒険をここで終えると決められるか。立てた人が決める。その人がもう一行にいなければ、残っている人のだれでも。 */
    mayEnd: () => !!t.myPid && (t.isHost() || !Object.values(t.seats).some((x) => !x.left && x.by?.some((id) => t.seats[t.card?.host]?.by?.includes(id)))),
    canAct: (id) => !!t.s && canAct(t.rules, t.s, id),
    waiting: () => (t.s?.status === 'active' ? waitingFor(t.rules, t.s) : []),
    inFight: () => !!t.s && hasHostile(t.s),
    standing: (id) => standing(t.s.pcs[id]),
    here, hereOf, maySkip, mayTake,
    abort: () => ctl?.abort(),

    /** 行動を書く。順番が来ていれば、このまま解決が始まる。 */
    submit: (text) => act(async () => {
      const move = { id: rnd(), text, at: new Date().toISOString() };
      await T.saveMove(sid, t.mySeat, move);
      t.moves = { ...t.moves, [t.mySeat]: move };
    }),
    withdraw: () => act(async () => {
      const move = { id: rnd(), text: '', at: new Date().toISOString() };
      await T.saveMove(sid, t.mySeat, move);
      t.moves = { ...t.moves, [t.mySeat]: move };
    }),
    retry() { t.failed.clear(); paused = false; t.error = ''; auto(); changed(); },

    /** 様子を見る。ほかの人の手番なら「飛ばす」になる。 */
    pass(id) {
      const own = id === t.myPid;
      return withTurn(own ? '手番を終えています' : '手番を飛ばしています', (cur) => {
        const s = cur.state;
        if (!canAct(t.rules, s, id)) return null;
        const was = structuredClone(s);
        const res = passTurn(t.rules, s, id);
        const texts = runEvents(t.rules, s, res);
        if (texts.length) s.pendingGmTexts = [...(s.pendingGmTexts ?? []), ...texts];
        const name = s.pcs[id].name || '名前なし';
        const entries = [{
          type: 'pass', pid: id, who: name, ...(own ? {} : { by: t.myPid }), narration: own ? `${name}は様子を見た。` : `${name}の手番を飛ばした（${myName()}が進めた）。`,
          ...veil(s, cur.log)({ rolls: res.rolls, resultText: resultLines(t.rules, s, {}, { ...res, rolls: [] }).join(' ／ '), outcome: outcomeOf(t.rules, was, s, {}, res) }),
        }];
        return { s, entries };
      });
    },

    /** 届かなかった描写だけを、もう一度頼む。 */
    tell: () => withTurn('描写をもう一度頼んでいます', (cur, signal) => {
      const i = cur.state.untold?.i;
      if (i === undefined) return null;
      t.busy.live = true;
      t.live = { ...cur.log[i], retell: i, untold: null, narration: '', phase: 'GMが結果を描写しています…' };
      changed();
      return tellAgain({ rules: t.rules, data, gm, s: cur.state, log: cur.log, signal, onProgress: (x) => goOn(null, x) })
        .catch((e) => { throw { code: 'cancelled', message: `描写は、まだ届いていません。${e.message}` }; }); // 描写だけのことなので、ほかの行動の解決は止めない
    }),

    /** 控室の全員で冒険を始める。 */
    start: () => withTurn('冒険を始めています', (cur) => {
      if (cur.state.status !== 'lobby') return null;
      const { world, scenario, rev } = cur.state;
      const seats = Object.entries(cur.seats).filter(([, x]) => !x.left).sort((a, b) => a[1].joinedAt.localeCompare(b[1].joinedAt)).slice(0, scenario.players?.max ?? 4);
      const s = initParty(t.rules, world, scenario, seats.map(([seat, x]) => ({ seat, character: x.pc })), { pvp: cur.state.pvp });
      for (const [, x] of seats) addNews(s, x.news);
      s.rev = rev;
      const narration = plainOpening(s);
      const was = ruleBefore(cur.state);
      return { s, entries: [
        { type: 'intro', narration, location: s.location, meets: firstMet([], narration, [s]) },
        ...(was ? [{ type: 'system', narration: `卓の決めごと：参加者どうしの争いは「${pvpLabel(pvpOf(s))}」。仲間が加わったあとに、${was.by}が「${wasLabel(was, pvpOf(s))}」から変えた。` }] : [])] };
    }, { then: (s, log, signal) => (gm.available ? openScene(s, log, signal) : null) }),
    /** まだ誰も行動していないうちに、始まりの場面を書き直してもらう。 */
    reopen: () => withTurn('始まりの場面を書いてもらっています', (cur, signal) => (canReopen(cur.state, cur.log) ? openScene(cur.state, cur.log, signal) : null)),

    /** この卓に席を取る。進行中なら、このあと自動で合流する。 */
    join: (character, characters = []) => sitDown(async () => {
      const seatId = T.newSeatId();
      const news = worldNews(characters, lineOf({ world: t.raw.world, scenario: t.raw.scenario }), [character.id]);
      const seat = { by: [T.me.id], pc: { ...structuredClone(character), worldId: t.raw.world.id }, joinedAt: new Date().toISOString(), ...(news.length ? { news } : {}), ...peeked(t.raw.world, t.raw.scenario) };
      for (const k of ['_sample', 'tale', 'bond']) delete seat.pc[k];
      await T.saveSeat(sid, seatId, seat);
      await T.patchCard(sid, { people: { [seatId]: { name: seat.pc.name, by: seat.by } } });
      t.seats = { ...t.seats, [seatId]: seat };
    }),
    /** 端末やアカウントを変えた人が「この参加者は自分です」と名乗り直す。 */
    claim: (seatId) => sitDown(async () => {
      const seat = { ...t.seats[seatId], by: [...new Set([...t.seats[seatId].by, T.me.id])] };
      await T.saveSeat(sid, seatId, seat);
      await T.patchCard(sid, { people: { [seatId]: { name: seat.pc.name, by: seat.by } } });
      t.seats = { ...t.seats, [seatId]: seat };
    }),
    /** 席を外す（自分が抜ける・卓を立てた人が外す）。 */
    async leave(seatId) {
      if (!t.seats[seatId]) return;
      let seat = null;
      let next = null; // 席をどうするか。part＝「抜けた」の印を付けて残す、drop＝消す、null＝そのまま
      // 押したのと同時に、冒険が始まったり終わったりしているかもしれない。手番ロックを取って、最新の状態を見てから決める
      const ok = await withTurn('一行から離れています', (cur) => {
        const s = cur.state;
        seat = cur.seats[seatId];
        const id = s.members?.find((m) => s.seatOf[m] === seatId);
        if (!seat || s.status === 'ended') return null;
        next = id ? 'part' : 'drop';
        if (!id || s.pcs[id].away) return null;
        const duel = !!s.clash;
        const res = leaveParty(t.rules, s, id);
        return { s, entries: [{ type: 'pass', narration: `${seat.pc.name || '名前なし'}は一行と別れた。${duel && !s.clash ? '向かい合う相手がいなくなり、対決は終わった。' : ''}`, rolls: res.rolls, resultText: resultLines(t.rules, s, {}, { ...res, rolls: [] }).join(' ／ ') }] };
      });
      if (!next || (!ok && t.error)) return;
      await act(async () => {
        if (next === 'part') { await partSeat(seatId); return; }
        await T.removeSeat(sid, seatId);
        const { [seatId]: _gone, ...rest } = t.seats;
        t.seats = rest;
        await T.patchCard(sid, { people: { [seatId]: null } });
      });
    },

    /** 倒れたPCを起こす。全滅したときは全員、そうでなければ1人だけ（敵がいない間に限る）。 */
    wake: (id) => withTurn('起こしています', (cur) => {
      const s = cur.state;
      const all = s.status === 'down';
      if (s.clash || (!all && (standing(s.pcs[id]) || hasHostile(setActor(s, id))))) return null;
      const names = partyOf(s).filter((x) => (all || x.id === id) && !standing(x.pc)).map((x) => x.pc.name || '名前なし').join('と');
      const line = wakeLine(s, names, false, cur.log);
      wakeParty(s, all ? null : [id]);
      return { s, entries: [{ type: 'system', narration: all ? line : `${names}は息を吹き返し、目を開けた。体はすっかり冷えている。` }] };
    }),

    /** 終わりの申し出を断る。 */
    goOnward: () => withTurn('続きに進んでいます', (cur) => (passOffer(cur.state) ? { s: cur.state, entries: [] } : null)),
    /** みんなの冒険を終える。own は、申し出がなくても、立てた人が終えると決めたとき。最後の場面は、終わったことを先に保存してから、同じ端末がそのままGMに頼む。 */
    finish: (own = false) => withTurn('最後の場面を書いてもらっています', (cur) => {
      const s = cur.state;
      if (s.clash || (own && s.status !== 'down' && hasHostile(s)) || !(own ? endHere(s) : takeOffer(s))) return null;
      return { s, entries: [endEntry(s)] };
    }, { then: (s, log, signal) => (gm.available ? lastScene(s, log, signal) : null) }),
    /** まだ書かれていない最後の場面を頼む・前の版で終わった冒険の結末を書き直してもらう。 */
    writeEnding: () => withTurn('最後の場面を書いてもらっています', (cur, signal) => (['wait', 'fixed'].includes(sceneOf(cur.state)) ? lastScene(cur.state, cur.log, signal) : null)),

    /** 自分だけが知る行動を、みんなに明かす。 */
    reveal: (i) => withTurn('明かしています', (cur) => {
      const e = cur.log[i];
      if (e?.visibility !== 'actor' || e.pid !== t.myPid) return null;
      const s = cur.state;
      e.visibility = 'all';
      const found = [...(e.effects?.applied ?? []).map((x) => x.revealClue), ...stepsOf(e.adj).map((x) => x.check?.clue)].filter(Boolean);
      s.clueOwner = Object.fromEntries(Object.entries(s.clueOwner ?? {}).filter(([id]) => !found.includes(id)));
      return { s, log: cur.log, from: i, entries: [] };
    }),

    // ---------- 対決 ----------

    pvp: () => pvpOf(t.raw),
    /** PC同士で争えるかの設定。冒険が始まる前に、卓を立てた人が決める。もう加わっている人に知らせるため、だれがいる間に何から変えたかを残す。 */
    setPvp: (pvp) => withTurn('卓の設定を変えています', (cur) => {
      if (cur.state.status !== 'lobby') return null;
      const { mode, nonLethal } = pvpOf(cur.state);
      const seats = Object.keys(cur.seats).filter((id) => id !== t.mySeat && !cur.seats[id].left);
      const pvpWas = [...(cur.state.pvpWas ?? []), ...(seats.length ? [{ mode, nonLethal, seats, by: myName() }] : [])].slice(-20);
      return { s: { ...cur.state, pvp, pvpWas }, entries: [] };
    }),
    /** その席の人が加わったあとに、争いの決めごとが変わっていれば、加わったときの内容 { mode, nonLethal, by }。seat がなければ、だれかが加わったあとの変化。 */
    pvpWas: (seat) => ruleBefore(t.raw, seat),
    whyNoClash: () => (t.s && t.myPid ? whyNoClash(t.rules, t.raw, t.myPid) : '一行に加わっていません。'),
    /** 対決を始める。始められなければ false を返し、理由を error に入れる。 */
    async declare() {
      let why = null;
      const ok = await withTurn('対決を始めています', (cur) => {
        const s = cur.state;
        why = whyNoClash(t.rules, s, t.myPid);
        if (why) return null;
        const carried = dropMoves(s, cur.moves);
        startClash(s, t.myPid);
        s.clash.carried = carried;
        const name = s.pcs[t.myPid].name || '名前なし';
        return { s, entries: [{ type: 'system', duel: name, narration: `${name}が対決を始めた。ここからは全員が行動を伏せて書き、同時に明かす。だれも手を出さない巡があれば、対決は終わる。` }] };
      });
      if (why && !t.raw.clash) { t.error = `対決を始められませんでした。${why}`; changed(); } // 先にほかの人が始めていれば、そのまま伏せて書いてもらう
      return ok;
    },
    /** 対決が始まったので解決しなかった、自分の行動。封の欄に写して、書き直してもらう。 */
    setAside() {
      const m = t.moves[t.mySeat];
      return m?.text && t.raw.clash?.carried?.[t.myPid] === m.id ? m : null;
    },
    clashNeeds: () => clashNeeds(t.rules, t.raw, t.sealed),
    /** 自分が出した封の中身。この端末に控えがなければ null。 */
    mySealed: () => (mySeal()?.hash ? mine?.list.find((x) => x.hashes.hash === mySeal().hash)?.open ?? null : null),
    hasSealed: (id) => !!sealOf(t.raw, t.sealed, id)?.hash,
    objectionsLeft: () => objectionsLeft(t.rules, t.raw, t.myPid),
    /** 返事のない人を待たずに進めてよいか。伏せて書く段階では、書いている人がいる間は締め切らない。 */
    canSkip: () => (t.raw.clash.phase === 'seal' ? clashNeeds(t.rules, t.raw, t.sealed).waiting.every((id) => hereOf(id)?.on !== 'typing') : Date.now() - stage.at >= GRACE_MS),
    /** 行動に封をして出す。控えを手元に残してから、ハッシュだけを見せる。 */
    seal: (x) => act(async () => {
      const { no } = t.raw.clash;
      const made = await makeSeal(sid, no, t.myPid, x);
      const next = { no, list: [...(mine?.no === no ? mine.list : []), made].slice(-8) };
      await T.saveSecret(sid, next);
      mine = next;
      await putSealed({ no, ...made.hashes });
    }),
    /** 締め切られる前に、封を取り下げて書き直す。 */
    unseal: () => act(() => putSealed({ no: t.raw.clash.no })),
    /** 返事のない人を待たずに進める。 */
    skip: () => (t.raw?.clash ? advance(true) : null),
    /** 裁定に返事をする。ids は異議を申し立てる裁定（行動した人のid）。この端末のAIで、独立に裁定し直す。 */
    vote: (ids) => act(async () => {
      const s = structuredClone(t.raw);
      const { no } = s.clash;
      const objections = {};
      t.voting = true;
      changed();
      try {
        if (ids.length) await putSealed({ ...mySeal(), no, objecting: ids }); // 裁定し直している間に、ほかの人にも異議が出たと分かるように
        await Promise.all(ids.map(async (pid) => {
          objections[pid] = gm.available ? await judgeClash({ rules: t.rules, data, gm, s, log: t.log, pid }).catch(() => 'ask') : 'ask';
        }));
      } finally { t.voting = false; }
      if (t.raw.clash?.no !== no || t.raw.clash.phase !== 'judge') return;
      await putSealed({ ...mySeal(), no, objecting: ids, vote: { done: true, objections } });
    }),
    /** その裁定に異議を出した人。done は、裁定し直しが済んだか。 */
    objectorsOf: (pid) => t.raw.members.map((id) => ({ id, x: sealOf(t.raw, t.sealed, id) })).filter(({ x }) => x?.objecting?.includes(pid)).map(({ id, x }) => ({ id, done: !!x.vote?.done })),
    choose: (choice) => act(() => putSealed({ ...mySeal(), no: t.raw.clash.no, choice })),
    /** 記録に残った封と乱数の種を検算する。 */
    audit: (e) => auditClash(sid, e),
    /** 持ちかけられた契約に答える。 */
    answer: (offer, yes) => withTurn('契約に答えています', (cur) => {
      const s = cur.state;
      const from = s.pcs[offer.from]?.name || '名前なし';
      const to = s.pcs[offer.to]?.name || '名前なし';
      if (offer.to !== t.myPid || !answerPact(s, offer, yes)) return null;
      return { s, entries: [{ type: 'system', narration: yes ? `${to}は、${from}との契約に同意した。「${offer.text || '約束'}」——もう、どちらも破れない。` : `${to}は、${from}が持ちかけた契約を断った。` }] };
    }),

    say: (text) => act(async () => {
      const items = [...(t.talk[t.mySeat]?.items ?? []), { at: new Date().toISOString(), text }];
      await T.saveTalk(sid, t.mySeat, items);
      t.talk = { ...t.talk, [t.mySeat]: { items } };
    }),
    /** 相談の発言を、時刻の順に。 */
    talkList: () => Object.entries(t.talk).flatMap(([seat, x]) => (x.items ?? []).map((m) => ({ ...m, seat, who: t.seats[seat]?.pc?.name ?? '離れた参加者' })))
      .sort((a, b) => a.at.localeCompare(b.at)),

    /** 自分のPCの席に、成長ポイント { growth } や、登録票へ戻し終えた印 { home } を記す。 */
    markSeat: (x, id) => act(async () => {
      if (!t.seats[id] || Object.entries(x).every(([k, v]) => t.seats[id][k] === v)) return;
      await patchSeat(id, x);
    }),
    /** 冒険の結果を、まだ登録票へ戻していない人の名前。卓を片づけると、戻せなくなる。 */
    notHome: () => (t.raw?.members ?? []).filter((id) => t.raw.seatOf[id] !== t.mySeat && t.raw.pcs[id].id && !t.seats[t.raw.seatOf[id]]?.home).map((id) => t.raw.pcs[id].name || '名前なし'),

    /** 卓から離れる。「離れた」の知らせを書き終えるまで待てる。 */
    close() {
      closed = true;
      ctl?.abort();
      for (const x of [lockTimer, stageTimer, stepTimer]) clearTimeout(x);
      clearInterval(lookTimer);
      off();
      onClose();
      return here.close();
    },
  });
}
