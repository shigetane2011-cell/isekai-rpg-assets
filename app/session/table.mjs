// 複数人の卓の進行（画面には触れない）。
// - 行動は、まず自分の欄（moves）に書く。順番が来たら、書いた人の端末が手番ロックを取って解決する。
// - その端末が閉じている・AIを使えないときは、ほかの参加者が「解決を進める」で引き継ぐ。
// - 状態と記録を書き換えるのは、手番ロックを持っている間だけ（withTurn を通す）。
import {
  rulesFor, initParty, joinParty, leaveParty, setActor, packParty, partyOf, waitingFor, canAct, passTurn,
  runEvents, wakeParty, hasHostile, currentLocation, standing,
} from '../../engine/resolve.mjs';
import { makerSeen } from '../adapters/store.mjs';
import { playTurn, summarize } from './turn.mjs';
import { resultLines } from './prompts.mjs';

const LEASE_MS = 60000;
const RENEW_MS = 20000;
const GIVE_UP_MS = 150000; // ほかの端末の解決を待つ上限
const POLL_MS = 2500;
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

/** 工房で制作者として中身を見た人の席に付ける印。控室で全員に見える。 */
const peeked = (world, scenario) => (makerSeen.has(scenario?.id) || makerSeen.has(world?.id) ? { peeked: true } : {});

/** 卓を立てる。世界とシナリオは丸ごと写すので、参加者は作り手の保管庫を読めなくても遊べる。 */
export async function createTable(store, { world, scenario, character }) {
  const T = store.tables;
  const strip = ({ source: _s, updatedAt: _u, _sample: _p, ...x }) => structuredClone(x);
  const w = strip(world);
  const sc = strip(scenario);
  if (world.source === 'mine') {
    w.id = sharedWorldId(w.id, T.me.id);
    await T.worlds.share(w);
  }
  sc.worldId = w.id;
  return T.create({
    card: {
      status: 'lobby', title: sc.title, worldId: w.id, worldTitle: w.title, summary: sc.summary,
      cover: sc.locations.find((l) => l.id === sc.start.locationId)?.background ?? null, players: sc.players, waiting: [], ending: null,
    },
    state: { kind: 'party', status: 'lobby', world: w, scenario: sc, rev: 0, logCount: 0 },
    log: [],
    seat: { by: [T.me.id], pc: { ...strip(character), worldId: w.id }, joinedAt: new Date().toISOString(), ...peeked(world, scenario) },
  });
}

/**
 * 卓を開く。変化があるたびに onChange(t) を呼ぶ。
 * t の主な中身：card / s（状態。s.pc は自分のPC）/ log / seats / talk / mySeat / myPid / rules / busy / live / error / notice
 */
export function openTable({ store, data, gm, sid, onChange, askReroll }) {
  const T = store.tables;
  const holder = `tab-${rnd()}${rnd()}`;
  const t = {
    sid, card: null, raw: null, s: null, log: [], seats: {}, moves: {}, talk: {}, lock: null, rules: null,
    mySeat: null, myPid: null, loading: true, stale: false, error: '', gone: false,
    busy: null, live: null, failed: new Map(),
  };
  let closed = false;
  let ctl = null;
  let lockTimer = null;
  let paused = false; // 続けて失敗しないよう、うまくいかなかったら自動では進めない
  let confirmed = false; // 最初の値がすべて届いたか
  const changed = () => { if (!closed) onChange(t); };

  // ---------- 購読 ----------

  const off = T.watch(sid, (key, v) => {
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

  /** 変わっていない記録は同じものを使い続ける（画面の描き直しを減らし、開いた欄を閉じさせない）。 */
  function keepSame(old, next) {
    return next.map((e, i) => (old[i]?.at === e.at && old[i]?.visibility === e.visibility ? old[i] : structuredClone(e)));
  }

  function derive() {
    t.gone = confirmed && !t.card;
    if (t.gone) { t.s = null; return; }
    t.mySeat = Object.entries(t.seats).find(([, x]) => x && !x.left && x.by?.includes(T.me.id))?.[0] ?? null;
    if (!t.raw) return;
    if (!t.rules || t.rulesOf !== t.raw.scenario?.id) { t.rules = rulesFor(data, t.raw.world, t.raw.scenario); t.rulesOf = t.raw.scenario?.id; }
    if (t.busy?.live) return; // 自分の端末で解決している間は、その途中の状態を見せる
    if (t.raw.status === 'lobby') { t.s = null; t.myPid = null; return; }
    const s = structuredClone(t.raw);
    t.myPid = s.members.find((id) => s.seatOf[id] === t.mySeat && !s.pcs[id].away) ?? null;
    t.s = setActor(s, t.myPid ?? partyOf(s)[0]?.id ?? s.members[0]);
    t.shown = t.log.slice(0, s.logCount);
  }

  const seatOf = (id) => t.raw?.seatOf?.[id];
  /** まだ解決していない行動。 */
  function pending(id) {
    const m = t.moves[seatOf(id)];
    return m?.text && m.id !== t.raw.done?.[id] ? m : null;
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

  const note = (label, extra = {}) => ({ by: myName(), holder, label, until: new Date(Date.now() + LEASE_MS).toISOString(), ...extra });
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
   * fn が null を返したら何も書かない（待っている間に、ほかの端末が済ませたときなど）。
   */
  async function withTurn(label, fn, { extra = {}, onFail = null, then = null } = {}) {
    if (t.busy || closed) return false;
    ctl = new AbortController();
    const { signal } = ctl;
    t.busy = { label, waiting: false };
    t.error = '';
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
        await T.save(sid, { state, log, fromIndex: from, card: cardOf(s, cur.seats) });
        cur.state = state;
        cur.log = log;
        t.raw = { ...state, logCount: log.length };
        t.log = keepSame(t.log, log);
      };
      const out = await fn(cur, signal);
      if (out) {
        await commit(out);
        ok = true;
        t.busy.live = false;
        t.live = null;
        derive();
        changed();
        // あらすじは、同じロックを持っている間にまとめる
        const s = setActor(structuredClone(cur.state), out.s.actor ?? cur.state.members?.[0]);
        if (then && await then(s, cur.log)) await commit({ s, entries: [] });
      }
    } catch (e) {
      const mine = lost ? { code: 'lost', message: 'ほかの参加者が引き継いだため、この端末での処理を止めました。' } : e;
      if (!ok) {
        t.error = mine.code === 'cancelled' ? '' : writeError(mine);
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
      waiting: s.status === 'active' ? party.filter((x) => canAct(t.rules, s, x.id)).map((x) => s.seatOf[x.id]) : [],
      people: Object.fromEntries(Object.entries(seats).map(([id, x]) => [id, x.left ? null : { name: x.pc.name, by: x.by }])),
    };
  }

  // ---------- 自動で進めること ----------

  /** 自分の席がまだ一行にいなければ加わり、自分の行動の順番が来ていれば解決する。 */
  function auto() {
    if (closed || paused || !confirmed || t.busy || t.gone || !t.raw || t.raw.status !== 'active') return;
    if (t.mySeat && !t.myPid) { joinIn(); return; }
    const m = t.myPid && gm.available ? pending(t.myPid) : null;
    if (m && !t.failed.has(m.id) && canAct(t.rules, t.raw, t.myPid)) resolve(t.myPid);
  }

  /** 進行中の卓に合流する。 */
  const joinIn = () => withTurn('一行に合流しています', (cur) => {
    const seat = cur.seats[t.mySeat];
    const s = cur.state;
    if (!seat || s.status !== 'active' || s.members.some((id) => s.seatOf[id] === t.mySeat && !s.pcs[id].away)) return null;
    setActor(s, joinParty(t.rules, s, seat.pc, t.mySeat));
    return { s, entries: [{ type: 'system', narration: `${seat.pc.name || '名前なし'}が一行に加わった。` }] };
  });

  /** 書いてある行動を解決する。本人でなければ引き継ぎ（失敗を変える力は、本人がいないので使わない）。 */
  function resolve(id) {
    const own = id === t.myPid;
    const name = t.raw.pcs[id].name || '名前なし';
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
          if (state) t.s = setActor(structuredClone(state), t.myPid ?? id);
          Object.assign(t.live, x);
          changed();
        },
      });
      out.s.done[id] = move.id;
      return out;
    }, {
      extra: { pid: id },
      onFail: (e) => { if (move && e.code !== 'lost') t.failed.set(move.id, e.message); },
      then: (s, log) => summarize(gm, s, log),
    });
  }

  // ---------- 参加者の操作 ----------

  const act = async (fn) => {
    try { t.error = ''; paused = false; await fn(); } catch (e) { t.error = writeError(e); }
    derive();
    changed();
    auto();
  };

  return Object.assign(t, {
    pending, othersWork, resolve,
    me: T.me,
    isHost: () => !!t.mySeat && t.card?.host === t.mySeat,
    canAct: (id) => !!t.s && canAct(t.rules, t.s, id),
    waiting: () => (t.s?.status === 'active' ? waitingFor(t.rules, t.s) : []),
    inFight: () => !!t.s && hasHostile(t.s),
    standing: (id) => standing(t.s.pcs[id]),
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
        const res = passTurn(t.rules, s, id);
        const texts = runEvents(t.rules, s, res);
        if (texts.length) s.pendingGmTexts = [...(s.pendingGmTexts ?? []), ...texts];
        const name = s.pcs[id].name || '名前なし';
        const entries = [{
          type: 'pass', pid: id, who: name, narration: own ? `${name}は様子を見た。` : `${name}の手番を飛ばした（${myName()}が進めた）。`,
          rolls: res.rolls, resultText: resultLines(t.rules, s, {}, { ...res, rolls: [] }).join(' ／ '),
        }];
        if (s.ending && !cur.log.some((e) => e.type === 'ending')) entries.push({ type: 'ending', title: s.ending.title, narration: s.ending.text });
        return { s, entries };
      });
    },

    /** 控室の全員で冒険を始める。 */
    start: () => withTurn('冒険を始めています', (cur) => {
      if (cur.state.status !== 'lobby') return null;
      const { world, scenario, rev } = cur.state;
      const seats = Object.entries(cur.seats).filter(([, x]) => !x.left).sort((a, b) => a[1].joinedAt.localeCompare(b[1].joinedAt)).slice(0, scenario.players?.max ?? 4);
      const s = initParty(t.rules, world, scenario, seats.map(([seat, x]) => ({ seat, character: x.pc })));
      s.rev = rev;
      return { s, entries: [{ type: 'intro', narration: `${scenario.start.introduction}\n\n${currentLocation(s).public}`, location: s.location }] };
    }),

    /** この卓に席を取る。進行中なら、このあと自動で合流する。 */
    join: (character) => act(async () => {
      const seatId = T.newSeatId();
      const seat = { by: [T.me.id], pc: { ...structuredClone(character), worldId: t.raw.world.id }, joinedAt: new Date().toISOString(), ...peeked(t.raw.world, t.raw.scenario) };
      delete seat.pc._sample;
      await T.saveSeat(sid, seatId, seat);
      await T.patchCard(sid, { people: { [seatId]: { name: seat.pc.name, by: seat.by } } });
      t.seats = { ...t.seats, [seatId]: seat };
    }),
    /** 端末やアカウントを変えた人が「この参加者は自分です」と名乗り直す。 */
    claim: (seatId) => act(async () => {
      const seat = { ...t.seats[seatId], by: [...new Set([...t.seats[seatId].by, T.me.id])] };
      await T.saveSeat(sid, seatId, seat);
      await T.patchCard(sid, { people: { [seatId]: { name: seat.pc.name, by: seat.by } } });
      t.seats = { ...t.seats, [seatId]: seat };
    }),
    /** 席を外す（自分が抜ける・卓を立てた人が外す）。 */
    async leave(seatId) {
      const seat = t.seats[seatId];
      if (!seat) return;
      const id = t.raw.members?.find((m) => t.raw.seatOf[m] === seatId && !t.raw.pcs[m].away);
      if (id) {
        const ok = await withTurn('一行から離れています', (cur) => {
          const s = cur.state;
          if (s.pcs[id].away) return null;
          const res = leaveParty(t.rules, s, id);
          return { s, entries: [{ type: 'pass', narration: `${seat.pc.name || '名前なし'}は一行と別れた。`, rolls: res.rolls, resultText: resultLines(t.rules, s, {}, { ...res, rolls: [] }).join(' ／ ') }] };
        });
        if (!ok) return;
      }
      await act(async () => {
        if (id) await T.saveSeat(sid, seatId, { ...seat, left: true }); else await T.removeSeat(sid, seatId);
        await T.patchCard(sid, { people: { [seatId]: null } });
        const { [seatId]: _gone, ...rest } = t.seats;
        t.seats = rest;
      });
    },

    /** 倒れたPCを起こす。全滅したときは全員、そうでなければ1人だけ（敵がいない間に限る）。 */
    wake: (id) => withTurn('起こしています', (cur) => {
      const s = cur.state;
      const all = s.status === 'down';
      if (!all && (standing(s.pcs[id]) || hasHostile(setActor(s, id)))) return null;
      const names = partyOf(s).filter((x) => (all || x.id === id) && !standing(x.pc)).map((x) => x.pc.name || '名前なし').join('と');
      wakeParty(s, all ? null : [id]);
      return { s, entries: [{ type: 'system', narration: all ? `どれほど時間が経ったのか。${names}は冷たい地面の上で目を覚ました。襲ってきた者の姿はもうない。体じゅうが痛むが、まだ生きている。` : `${names}の運命は、まだ尽きていなかった。冷えきった体に息が戻り、ゆっくりと目を開ける。` }] };
    }),

    /** 自分だけが知る行動を、みんなに明かす。 */
    reveal: (i) => withTurn('明かしています', (cur) => {
      const e = cur.log[i];
      if (e?.visibility !== 'actor' || e.pid !== t.myPid) return null;
      const s = cur.state;
      e.visibility = 'all';
      const found = [...(e.effects?.applied ?? []).map((x) => x.revealClue), e.adj?.check?.clue].filter(Boolean);
      s.clueOwner = Object.fromEntries(Object.entries(s.clueOwner ?? {}).filter(([id]) => !found.includes(id)));
      return { s, log: cur.log, from: i, entries: [] };
    }),

    say: (text) => act(async () => {
      const items = [...(t.talk[t.mySeat]?.items ?? []), { at: new Date().toISOString(), text }];
      await T.saveTalk(sid, t.mySeat, items);
      t.talk = { ...t.talk, [t.mySeat]: { items } };
    }),
    /** 相談の発言を、時刻の順に。 */
    talkList: () => Object.entries(t.talk).flatMap(([seat, x]) => (x.items ?? []).map((m) => ({ ...m, seat, who: t.seats[seat]?.pc?.name ?? '離れた参加者' })))
      .sort((a, b) => a.at.localeCompare(b.at)),

    /** 成長を登録票へ反映したことを、自分の席に記す。 */
    markGrowth: (points) => act(async () => {
      const seat = { ...t.seats[t.mySeat], growth: points };
      await T.saveSeat(sid, t.mySeat, seat);
      t.seats = { ...t.seats, [t.mySeat]: seat };
    }),

    close() {
      closed = true;
      ctl?.abort();
      clearTimeout(lockTimer);
      off();
    },
  });
}
