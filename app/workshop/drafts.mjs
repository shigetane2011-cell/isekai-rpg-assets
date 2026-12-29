// 下書きの置き場。まだ保存していない世界・シナリオを、この端末に取っておく。ほかのものを開いても、ページを閉じても残る。
//   1件の形: { key, base, source, data, dirty, rev, peeked, ... }（app/workshop/desk.mjs の「開いているもの」と同じ。画面と同じ中身を指す）
const WAIT = 400; // 1文字ごとに書き込まないよう、少し待ってからまとめて書く

export function draftShelf(kind) {
  const KEY = `isekai-trpg.drafts.${kind}`;
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { return {}; } };
  const all = new Map(Object.entries(read()));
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
    absorb(items) { for (const x of items ?? []) if (x?.key) { all.set(x.key, x); later(x.key); } },
  };
}
