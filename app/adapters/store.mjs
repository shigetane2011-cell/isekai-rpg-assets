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
//   sessions.list()                → Promise<SessionSummary[]>   { id, scenarioTitle, pcName, status, updatedAt }
//   sessions.create(state)         → Promise<id>
//   sessions.load(id)              → Promise<{ state, log }>
//   sessions.save(id, state)       → Promise<void>
//   sessions.saveLog(id, log, fromIndex) → Promise<void>  fromIndex 以降が変わったログ
//   sessions.remove(id)            → Promise<void>
//
// 複数人用（後の段階で実装）: acquireTurn / seal / reveal

const LOG_CHUNK = 20;
const summaryOf = (id, st) => ({ id, scenarioTitle: st.scenario?.title ?? '', pcName: st.pc?.name ?? '', status: st.status, ending: st.ending?.title ?? null, updatedAt: st.updatedAt ?? '' });

const DEVICE_ID_KEY = 'isekai-trpg.device-id';
const DEVICE_LIBRARY_KEY = 'isekai-trpg.characters';

function safeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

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
  const readJson = (k, fallback) => { try { return JSON.parse(safeGet(k) ?? 'null') ?? fallback; } catch { return fallback; } };
  const writeJson = (k, v) => {
    if (!safeSet(k, JSON.stringify(v))) throw { code: 'storage_unavailable', message: 'この端末では保存できません（ブラウザの保存領域が足りないか、使えません）' };
  };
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
      const st = { ...state, updatedAt: new Date().toISOString() };
      writeJson(`isekai-trpg.session.${id}`, st);
      touchIndex(id, st);
    },
    async saveLog(id, log) {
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
  const toItem = (snap) => ({ ...snap.data(), id: snap.id });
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
      return { state: snap.data(), log };
    },
    async save(id, state) {
      await col.doc(id).set(plain({ ...state, updatedAt: new Date().toISOString() }));
    },
    async saveLog(id, log, fromIndex = 0) {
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

/** 使える中で最も良い Store を返す。ページ内で1つだけ作る。 */
let storePromise = null;
export function createStore() {
  storePromise ??= (async () => {
    try {
      const s = await createArtifactStore();
      if (s) return s;
    } catch { /* 代替に切り替える */ }
    return createDeviceStore();
  })();
  return storePromise;
}
