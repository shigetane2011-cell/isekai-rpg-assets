// 下書きの置き場。まだ保存していない世界・シナリオを、この端末に取っておく。ほかのものを開いても、ページを閉じても残る。
//   1件の形: { key, base, source, data, dirty, past, ahead, … }（app/workshop/desk.mjs の「開いているもの」と同じ。画面と同じ中身を指す）
const WAIT = 400; // 1文字ごとに書き込まないよう、少し待ってからまとめて書く

/** 前の版のページが残した下書きを、いまの形にする（手直しの控えは1回分だけ、続きの話の主人公は下書きのほうに持っていた）。 */
function modern({ rev, from, ...item }) {
  if (from?.id && !item.data.sequel) item.data.sequel = { pcId: from.id, pcName: from.name ?? '', title: '' };
  if (rev) {
    const one = { ask: rev.ask, fix: rev.fix, before: rev.before, after: rev.after };
    Object.assign(item, rev.undone ? { past: [], ahead: [{ rev: one, was: rev.later, now: rev.before }] } : { past: [one], ahead: [] });
  }
  return { ...item, past: item.past ?? [], ahead: item.ahead ?? [] };
}

const shelves = new Map();
/** kind（'world' か 'scenario'）の置き場。どの画面から呼んでも、同じものを返す。 */
export function draftShelf(kind) {
  if (!shelves.has(kind)) shelves.set(kind, makeShelf(`isekai-trpg.drafts.${kind}`));
  return shelves.get(kind);
}

function makeShelf(KEY) {
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { return {}; } };
  const all = new Map(Object.entries(read()).filter(([, x]) => x?.data).map(([k, x]) => [k, modern(x)]));
  const touched = new Set();
  let timer = null;
  let kept = true;

  /** ほかのタブで書いた分を消さないよう、このタブで触ったものだけを書き換える。 */
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!touched.size) return;
    const disk = read();
    for (const k of touched) if (all.has(k)) disk[k] = all.get(k); else delete disk[k];
    try { localStorage.setItem(KEY, JSON.stringify(disk)); touched.clear(); kept = true; } catch { kept = false; }
  }
  const later = (key) => { touched.add(key); timer ??= setTimeout(flush, WAIT); };
  globalThis.addEventListener?.('pagehide', flush);

  return {
    /** 新しく触ったものから順に。 */
    list: () => [...all.values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')),
    get: (key) => all.get(key) ?? null,
    put(item) { item.at = new Date().toISOString(); all.set(item.key, item); later(item.key); },
    remove(key) { if (all.delete(key)) { later(key); flush(); } },
    /** この端末に取っておけているか（保存領域を使えない・足りないときは false。開いている間だけは残る）。 */
    get kept() { return kept; },
    /** 新しい版のページへ引き継ぐ分と、その受け取り。 */
    dump: () => [...all.values()],
    absorb(items) { for (const x of items ?? []) if (x?.key && x.data) { all.set(x.key, modern(x)); later(x.key); } },
  };
}

const VIEW = 'isekai-trpg.maker-view';
const readViews = () => { try { return JSON.parse(localStorage.getItem(VIEW) ?? '[]') ?? []; } catch { return []; } };
/** 制作者の見え方で開いてある、自分の世界とシナリオの覚え書き。ほかを見て戻っても、同じ見え方で開く。 */
export const makerView = {
  has: (key) => readViews().includes(key),
  set(key, on) { try { localStorage.setItem(VIEW, JSON.stringify([...readViews().filter((k) => k !== key), ...(on ? [key] : [])].slice(-200))); } catch { /* 覚えられなくても、開き直せばよい */ } },
};
