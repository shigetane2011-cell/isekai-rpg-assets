// 保存先の境界（Store）。画面とエンジンは Artifact の db を直接呼ばず、必ずここを通す。
// 将来サーバーへ移行するときは、同じ形の createServerStore() を足して差し替える。
//
// Store の形:
//   kind            'account' | 'device'   保存先の種類（画面の表示に使う）
//   identity        { id, source }         source: 'account'（claude.aiの識別子）| 'device'（端末で作った識別子）
//   characters.list()              → Promise<Character[]>
//   characters.watch(onChange, onState) → unsubscribe   onState({ loading, stale, error })
//   characters.save(character)     → Promise<Character>  id がなければ採番する
//   characters.remove(id)          → Promise<void>
//   characters.get(id)             → Promise<Character|null>
//   worlds / scenarios             自作のワールド・シナリオ。characters と同じ操作（id はワールド・シナリオ自身のid）
//
//   sessions.list()                → Promise<SessionSummary[]>   一覧に出す要点（summaryOf）
//   sessions.create(state)         → Promise<id>
//   sessions.load(id)              → Promise<{ state, log }>
//   sessions.save(id, state)       → Promise<void>
//   sessions.saveLog(id, log, fromIndex) → Promise<void>  fromIndex 以降が変わったログ
//   sessions.remove(id)            → Promise<void>
//
//   tables                         複数人の卓（共有の保存先）。共有の保存先が使えなければ null
//     me                           { id, source }  この参加者の識別子
//     canWrite()                   → Promise<boolean|null>   null は不明（書いてみるまで分からない）
//     watchList(onChange, onState) → unsubscribe   卓の札（card）の一覧
//     create({ card, state, log, seat }) → Promise<{ sid, seatId }>
//     watch(sid, onChange, onState) → unsubscribe  onChange(種類, 値)：card / state / log / seats / moves / talk / lock
//     load(sid)                    → Promise<{ card, state, log, seats, moves }>   いまの値を1回読む
//     save(sid, { state, log, fromIndex, card })   → Promise<void>   手番ロックを持っている間だけ呼ぶ
//     saveSeat / patchSeat（一部だけ）/ saveMove / saveTalk(sid, seatId, 値)、removeSeat(sid, seatId) → Promise<void>   自分の席の分だけ書く
//     newSeatId()                  → string
//     patchCard(sid, 差分)          → Promise<void>
//     rev(sid)                     → Promise<number|null>   状態の通し番号
//     acquireTurn(sid, holder, ttlMs, note) → Promise<{ acquired, expiresAt }>   releaseTurn(sid, holder)
//     remove(sid)                  → Promise<void>
//     worlds                       卓で共有した自作の世界（秘密は除く）：list() / get(id) / share(world)
//   PVP用（後の段階で実装）: seal / reveal

import { openWorld } from '../../engine/incident.mjs';

const LOG_CHUNK = 20;
/** 保存先の決まらない保存は、別の新しい冒険を作ってしまうので断る。 */
const needId = (id) => { if (!id) throw { code: 'invalid_argument', message: '保存先の冒険が決まっていません' }; };
/** 冒険の一覧に出す要点。前の版で保存した分には、あとから足した項目がないことがある。 */
function summaryOf(id, st) {
  const here = st.scenario?.locations?.find((l) => l.id === st.location);
  return {
    id, scenarioId: st.scenarioId ?? st.scenario?.id ?? null, scenarioTitle: st.scenario?.title ?? '', pcId: st.pc?.id ?? null, pcName: st.pc?.name ?? '',
    status: st.status, ending: st.ending?.title ?? null, unwritten: !!st.ending?.pending, updatedAt: st.updatedAt ?? '',
    place: here?.name ?? '', art: here?.background ?? null, time: [st.day > 1 ? `${st.day}日目の` : '', st.time ?? ''].join(''), last: st.lastLine ?? '',
  };
}

const DEVICE_ID_KEY = 'isekai-trpg.device-id';
const DEVICE_LIBRARY_KEY = 'isekai-trpg.characters';

function safeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeRemove(key) {
  try { localStorage.removeItem(key); } catch { /* 保存領域を使えない端末では、消すものもない */ }
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}
const readJson = (k, fallback) => { try { return JSON.parse(safeGet(k) ?? 'null') ?? fallback; } catch { return fallback; } };
const writeJson = (k, v) => {
  if (!safeSet(k, JSON.stringify(v))) throw { code: 'storage_unavailable', message: 'この端末では保存できません（ブラウザの保存領域が足りないか、使えません）' };
};

function newId(prefix) {
  const rnd = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^a-zA-Z0-9-]/g, '');
  return `${prefix}_${rnd.slice(0, 12)}`;
}

/** 端末ごとの識別子。claude.ai の識別子が得られない参加者（組織外の編集者など）向け。 */
export function deviceIdentity() {
  let id = safeGet(DEVICE_ID_KEY);
  if (!id) {
    id = newId('dev');
    safeSet(DEVICE_ID_KEY, id);
  }
  return { id, source: 'device' };
}

/** 制作者として中身（秘密と結末）を見たシナリオ・世界の覚え書き。卓に加わるとき、ほかの参加者に知らせるために使う。 */
const MAKER_KEY = 'isekai-trpg.maker-seen';
const readSeen = () => { try { return JSON.parse(safeGet(MAKER_KEY) ?? '[]'); } catch { return []; } };
export const makerSeen = {
  has: (id) => !!id && readSeen().includes(id),
  add(id) { if (id && !readSeen().includes(id)) safeSet(MAKER_KEY, JSON.stringify([...readSeen(), id].slice(-200))); },
};

/** 端末内の保管庫（キャラクター・自作ワールド・自作シナリオ）。 */
function deviceLibrary(key, prefix) {
  const listeners = new Set();
  const read = () => {
    try { return JSON.parse(safeGet(key) ?? '{}'); } catch { return {}; }
  };
  const sorted = (lib) => Object.values(lib).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const write = (lib) => {
    if (!safeSet(key, JSON.stringify(lib))) {
      throw { code: 'storage_unavailable', message: 'この端末では保存できません（ブラウザの保存領域が足りないか、使えません）' };
    }
    for (const fn of listeners) fn(sorted(lib));
  };
  const list = async () => sorted(read());
  return {
    list,
    async get(id) { return read()[id] ?? null; },
    watch(onChange, onState) {
      listeners.add(onChange);
      list().then((l) => { onChange(l); onState?.({ loading: false, stale: false, error: null }); });
      return () => listeners.delete(onChange);
    },
    async save(item) {
      const lib = read();
      const saved = { ...item, id: item.id || newId(prefix), updatedAt: new Date().toISOString() };
      lib[saved.id] = saved;
      write(lib);
      return saved;
    },
    async remove(id) {
      const lib = read();
      delete lib[id];
      write(lib);
    },
  };
}

/** この端末のブラウザにだけ保存する Store。db が使えないときの代替。 */
export function createDeviceStore() {
  return {
    kind: 'device',
    identity: deviceIdentity(),
    characters: deviceLibrary(DEVICE_LIBRARY_KEY, 'char'),
    worlds: deviceLibrary('isekai-trpg.worlds', 'world'),
    scenarios: deviceLibrary('isekai-trpg.scenarios', 'scn'),
    sessions: createDeviceSessions(),
  };
}

const SESSION_INDEX_KEY = 'isekai-trpg.sessions';
function createDeviceSessions() {
  const touchIndex = (id, st) => {
    const idx = readJson(SESSION_INDEX_KEY, {});
    idx[id] = summaryOf(id, st);
    writeJson(SESSION_INDEX_KEY, idx);
  };
  return {
    async list() {
      return Object.values(readJson(SESSION_INDEX_KEY, {})).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    },
    async create(state) {
      const id = newId('ses');
      const st = { ...state, updatedAt: new Date().toISOString() };
      writeJson(`isekai-trpg.session.${id}`, st);
      writeJson(`isekai-trpg.session.${id}.log`, []);
      touchIndex(id, st);
      return id;
    },
    async load(id) {
      const state = readJson(`isekai-trpg.session.${id}`, null);
      if (!state) throw { code: 'not_found', message: 'セッションが見つかりません' };
      return { state, log: readJson(`isekai-trpg.session.${id}.log`, []) };
    },
    async save(id, state) {
      needId(id);
      const st = { ...state, updatedAt: new Date().toISOString() };
      writeJson(`isekai-trpg.session.${id}`, st);
      touchIndex(id, st);
    },
    async saveLog(id, log) {
      needId(id);
      writeJson(`isekai-trpg.session.${id}.log`, log);
    },
    async remove(id) {
      try {
        localStorage.removeItem(`isekai-trpg.session.${id}`);
        localStorage.removeItem(`isekai-trpg.session.${id}.log`);
      } catch { /* 消せなくても一覧からは外す */ }
      const idx = readJson(SESSION_INDEX_KEY, {});
      delete idx[id];
      writeJson(SESSION_INDEX_KEY, idx);
    },
  };
}

/**
 * Artifact の db に保存する Store。本人専用の data/users/<id>/ 以下に置くので、他の参加者からは読めない。
 * claude.ai の識別子がない閲覧者には null を返す（呼び出し側は createDeviceStore に切り替える）。
 */
export async function createArtifactStore() {
  const use = globalThis.claude?.use;
  if (typeof use !== 'function') return null;
  const [db, user] = await Promise.all([use('db'), use('user')]);
  if (!db || !user) return null;
  const id = await user.id();
  if (!id) return null;

  const lib = db.doc(`data/users/${id}/library`);
  return {
    kind: 'account',
    identity: { id, source: 'account' },
    characters: artifactLibrary(lib.collection('characters')),
    worlds: artifactLibrary(lib.collection('worlds')),
    scenarios: artifactLibrary(lib.collection('scenarios')),
    sessions: createArtifactSessions(db, id),
  };
}

/** Artifact の db の保管庫。文書のidは item.id（なければ採番）。ワールドとシナリオは自分のidをそのまま文書のidにする。 */
function artifactLibrary(col) {
  // db の中身は書き換えられない形で届く。画面はそのまま編集に使うので、丸ごと写しを渡す
  const toItem = (snap) => ({ ...structuredClone(snap.data()), id: snap.id });
  return {
    async list() {
      const snap = await col.orderBy('updatedAt', 'desc').get();
      return snap.docs.map(toItem);
    },
    async get(id) {
      const snap = await col.doc(id).get();
      return snap.exists ? toItem(snap) : null;
    },
    watch(onChange, onState) {
      onState?.({ loading: true, stale: false, error: null });
      const timer = setTimeout(() => onState?.({ loading: false, stale: true, error: null }), 10000);
      const unsub = col.orderBy('updatedAt', 'desc').onSnapshot(
        (snap) => {
          if (!snap.metadata.fromCache) clearTimeout(timer);
          onChange(snap.docs.map(toItem));
          onState?.({ loading: false, stale: snap.metadata.fromCache, error: null });
        },
        (e) => { clearTimeout(timer); onState?.({ loading: false, stale: false, error: e }); },
      );
      return () => { clearTimeout(timer); unsub(); };
    },
    async save(item) {
      const ref = item.id ? col.doc(item.id) : col.doc();
      const saved = { ...item, id: ref.id, updatedAt: new Date().toISOString() };
      await ref.set(JSON.parse(JSON.stringify(saved)));
      return saved;
    },
    async remove(id) {
      await col.doc(id).delete();
    },
  };
}

/** 1人用セッションは本人専用の領域に置く。ログは LOG_CHUNK 件ずつ1文書にまとめる。 */
function createArtifactSessions(db, uid) {
  const col = db.doc(`data/users/${uid}/sessions`).collection('items');
  const plain = (v) => JSON.parse(JSON.stringify(v));
  return {
    async list() {
      const snap = await col.orderBy('updatedAt', 'desc').get();
      return snap.docs.map((d) => summaryOf(d.id, d.data()));
    },
    async create(state) {
      const ref = col.doc();
      await ref.set(plain({ ...state, updatedAt: new Date().toISOString() }));
      return ref.id;
    },
    async load(id) {
      const snap = await col.doc(id).get();
      if (!snap.exists) throw { code: 'not_found', message: 'セッションが見つかりません' };
      const chunks = await col.doc(id).collection('log').get();
      const log = chunks.docs.sort((a, b) => a.id.localeCompare(b.id)).flatMap((d) => d.data().entries ?? []);
      return structuredClone({ state: snap.data(), log });
    },
    async save(id, state) {
      needId(id);
      await col.doc(id).set(plain({ ...state, updatedAt: new Date().toISOString() }));
    },
    async saveLog(id, log, fromIndex = 0) {
      needId(id);
      const first = Math.floor(fromIndex / LOG_CHUNK);
      const last = Math.floor(Math.max(0, log.length - 1) / LOG_CHUNK);
      for (let c = first; c <= last; c++) {
        const entries = log.slice(c * LOG_CHUNK, (c + 1) * LOG_CHUNK);
        await col.doc(id).collection('log').doc(String(c).padStart(4, '0')).set(plain({ entries }));
      }
    },
    async remove(id) {
      const chunks = await col.doc(id).collection('log').get();
      for (const d of chunks.docs) await col.doc(id).collection('log').doc(d.id).delete();
      await col.doc(id).delete();
    },
  };
}

// ---------- 複数人の卓 ----------
// sessions/{sid}               卓の札（一覧に出す要点だけ。小さく保つ）
// sessions/{sid}/parts/state   冒険の状態（世界・シナリオ・一行）。手番ロックを持つ端末だけが書く
// sessions/{sid}/log/{0000〜}  記録（LOG_CHUNK 件ずつ）。同上
// sessions/{sid}/seats/{席}    席：誰が、どのキャラクターで参加しているか。本人が書く
// sessions/{sid}/moves/{席}    その席の、まだ解決していない行動。本人が書く
// sessions/{sid}/sealed/{席}   PC同士の対決で、その席が出した封（はじめはハッシュだけ。開く段階で本文と種が加わる）。本人が書く
// data/users/{uid}/sealed/items/{sid}  開く前の封の中身。本人だけが読める（識別子のない人は端末内）
// sessions/{sid}/talk/{席}     その席の相談の発言（新しい50件）。本人が書く
// sessions/{sid}/here/{席}     その席の人が、いま卓を開いているか・書いているか。本人が書く
// sessions/{sid}/lock/turn     手番ロック（acquire によるリース）
// worlds/{wid}                 卓で共有した自作の世界

const plainJson = (v) => JSON.parse(JSON.stringify(v));
const chunkId = (c) => String(c).padStart(4, '0');
const toMap = (snap) => Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
const toLog = (snap) => [...snap.docs].sort((a, b) => a.id.localeCompare(b.id)).flatMap((d) => d.data().entries ?? []);

async function createTables() {
  const use = globalThis.claude?.use;
  if (typeof use !== 'function') return null;
  const [db, user] = await Promise.all([use('db'), use('user')]);
  if (!db) return null;
  const uid = await user?.id?.().catch(() => null);
  const me = uid ? { id: uid, source: 'account' } : deviceIdentity();
  const root = (sid) => db.doc(`sessions/${sid}`);
  const part = (sid) => root(sid).collection('parts').doc('state');
  const lock = (sid) => root(sid).collection('lock').doc('turn');
  const secret = (sid) => db.doc(`data/users/${uid}/sealed`).collection('items').doc(sid);
  const secretKey = (sid) => `isekai-trpg.sealed.${sid}`;

  /** 購読をまとめて張る。10秒たっても確かな値が届かなければ stale を伝える。 */
  function watchAll(subs, onChange, onState) {
    let stale = false;
    const pending = new Set(subs.map((x) => x.key));
    const tell = (error = null) => onState?.({ loading: pending.size > 0 && !stale, stale, error });
    const timer = setTimeout(() => { if (pending.size) { stale = true; tell(); } }, 10000);
    const offs = subs.map(({ key, ref, read }) => ref.onSnapshot((snap) => {
      if (!snap.metadata.fromCache && pending.delete(key) && !pending.size) { clearTimeout(timer); stale = false; tell(); }
      onChange(key, read(snap));
    }, (e) => { clearTimeout(timer); tell(e); }));
    return () => { clearTimeout(timer); for (const off of offs) off(); };
  }

  async function saveLog(sid, log, fromIndex) {
    const last = Math.floor(Math.max(0, log.length - 1) / LOG_CHUNK);
    for (let c = Math.floor(fromIndex / LOG_CHUNK); c <= last; c++) {
      await root(sid).collection('log').doc(chunkId(c)).set(plainJson({ entries: log.slice(c * LOG_CHUNK, (c + 1) * LOG_CHUNK) }));
    }
  }

  const doc = (snap) => (snap.exists ? snap.data() : null);
  const now = () => new Date().toISOString();
  return {
    me,
    async canWrite() { try { return await user?.can?.('data.write') ?? null; } catch { return null; } },
    newSeatId: () => newId('seat'),
    watchList: (onChange, onState) => watchAll([{
      key: 'list', ref: db.collection('sessions').orderBy('updatedAt', 'desc').limit(50),
      read: (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id })),
    }], (_key, rows) => onChange(rows), onState),
    async create({ card, state, log, seat }) {
      const sid = newId('table');
      const seatId = newId('seat');
      // 札は最後に書く。途中で止まっても、中身のない卓が一覧に出ない
      await part(sid).set(plainJson({ ...state, updatedAt: now() }));
      await saveLog(sid, log, 0);
      await root(sid).collection('seats').doc(seatId).set(plainJson(seat));
      await root(sid).set(plainJson({ ...card, host: seatId, people: { [seatId]: { name: seat.pc.name, by: seat.by } }, createdAt: now(), updatedAt: now() }));
      return { sid, seatId };
    },
    watch: (sid, onChange, onState) => watchAll([
      { key: 'card', ref: root(sid), read: doc },
      { key: 'state', ref: part(sid), read: doc },
      { key: 'log', ref: root(sid).collection('log'), read: toLog },
      { key: 'seats', ref: root(sid).collection('seats'), read: toMap },
      { key: 'moves', ref: root(sid).collection('moves'), read: toMap },
      { key: 'sealed', ref: root(sid).collection('sealed'), read: toMap },
      { key: 'talk', ref: root(sid).collection('talk'), read: toMap },
      { key: 'here', ref: root(sid).collection('here'), read: toMap },
      { key: 'lock', ref: lock(sid), read: doc },
    ], onChange, onState),
    async load(sid) {
      const [card, state, log, seats, moves, sealed] = await Promise.all([
        root(sid).get(), part(sid).get(), ...['log', 'seats', 'moves', 'sealed'].map((c) => root(sid).collection(c).get())]);
      if (!state.exists) throw { code: 'not_found', message: 'この卓は見つかりません（片づけられたのかもしれません）' };
      return plainJson({ card: doc(card) ?? {}, state: state.data(), log: toLog(log).slice(0, state.data().logCount ?? undefined), seats: toMap(seats), moves: toMap(moves), sealed: toMap(sealed) });
    },
    async save(sid, { state, log, fromIndex, card }) {
      // 記録 → 状態の順に書く。状態の logCount より先の記録は、途中で止まった書きかけとして読み捨てられる
      if (log.length > fromIndex) await saveLog(sid, log, fromIndex);
      await part(sid).set(plainJson({ ...state, logCount: log.length, updatedAt: now() }));
      await root(sid).update(plainJson({ ...card, updatedAt: now() }));
    },
    /** 状態の通し番号。書く直前に、ほかの端末が先に進めていないかを確かめる。 */
    async rev(sid) { return (await part(sid).get()).data()?.rev ?? null; },
    saveSeat: (sid, seatId, seat) => root(sid).collection('seats').doc(seatId).set(plainJson(seat)),
    /** 席の一部だけを書く。同じ席への書き込みが並んでも、ほかの印を消さない。 */
    patchSeat: (sid, seatId, x) => root(sid).collection('seats').doc(seatId).update(plainJson(x)),
    removeSeat: (sid, seatId) => root(sid).collection('seats').doc(seatId).delete(),
    saveMove: (sid, seatId, move) => root(sid).collection('moves').doc(seatId).set(plainJson(move)),
    saveSealed: (sid, seatId, x) => root(sid).collection('sealed').doc(seatId).set(plainJson(x)),
    /** 開く前の封の中身。ほかの参加者には読めない場所に置く。 */
    async saveSecret(sid, x) {
      if (uid) await secret(sid).set(plainJson(x)); else writeJson(secretKey(sid), x);
    },
    async loadSecret(sid) {
      if (!uid) return readJson(secretKey(sid), null);
      const snap = await secret(sid).get();
      return snap.exists ? plainJson(snap.data()) : null;
    },
    saveTalk: (sid, seatId, items) => root(sid).collection('talk').doc(seatId).set(plainJson({ items: items.slice(-50) })),
    saveHere: (sid, seatId, x) => root(sid).collection('here').doc(seatId).set(plainJson(x)),
    patchCard: (sid, patch) => root(sid).update(plainJson({ ...patch, updatedAt: now() })),
    acquireTurn: (sid, holder, ttlMs, note) => lock(sid).acquire({ holder, ttlMs, data: plainJson(note) }),
    // 解放の命令はないので、いちばん短い期限で取り直して、すぐ切れるようにする
    releaseTurn: (sid, holder) => lock(sid).acquire({ holder, ttlMs: 1000, data: { by: null, label: '' } }).catch(() => {}),
    async remove(sid) {
      await root(sid).delete();
      for (const c of ['log', 'seats', 'moves', 'sealed', 'talk', 'here']) {
        const snap = await root(sid).collection(c).get();
        for (const d of snap.docs) await root(sid).collection(c).doc(d.id).delete();
      }
      await part(sid).delete();
      await lock(sid).delete();
      if (uid) await secret(sid).delete().catch(() => {}); else safeRemove(secretKey(sid));
    },
    worlds: {
      async list() { return (await db.collection('worlds').get()).docs.map((d) => ({ ...d.data(), id: d.id })); },
      async get(id) { return doc(await db.doc(`worlds/${id}`).get()); },
      async share(world) {
        await db.doc(`worlds/${world.id}`).set(plainJson({ ...openWorld(world), sharedBy: me.id, updatedAt: now() }));
      },
    },
  };
}

/** 使える中で最も良い Store を返す。ページ内で1つだけ作る。 */
let storePromise = null;
export function createStore() {
  storePromise ??= (async () => {
    const [mine, tables] = await Promise.all([createArtifactStore().catch(() => null), createTables().catch(() => null)]);
    // 識別子のない参加者は、自分のキャラクターは端末に置きつつ、共有の卓には参加できる
    return { ...(mine ?? createDeviceStore()), tables };
  })();
  return storePromise;
}
