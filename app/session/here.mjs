// 同じ卓を開いている人の様子（書いている・見ている・離れている）を知らせ合う。画面にも保存先にも触れない。
// 知らせは待つ間の目安で、行動の順番や結果には使わない。届かなくても遊べる。
const BEAT_MS = 45000;   // 開いている間、これだけたつごとに知らせ直す
const QUIET_MS = 100000; // これだけ知らせがなければ、閉じたとみなす
const TYPING_MS = 20000; // 打つ手がこれだけ止まったら、「書いている」をやめる

/** 離れてからの時間の言い方。 */
export const awayText = ({ ms }) => (ms < 60000 ? '離れています' : `${ms < 3600000 ? `${Math.floor(ms / 60000)}分` : ms < 86400000 ? `${Math.floor(ms / 3600000)}時間` : `${Math.floor(ms / 86400000)}日`}前から離れています`);

/** save({ on, at }) は自分の席の知らせを書く。席がない間は何もしない関数を渡す。 */
export function createHere(save) {
  const heard = new Map(); // 席 → { on, ai, sent, at }。at はこの端末の時計で数える（端末ごとに時計がずれているため）
  let now = 'open';
  let pause = null;
  const send = () => Promise.resolve(save({ on: now, at: new Date().toISOString() })).catch(() => {}); // 書けなくても、遊ぶのには困らない
  const beat = setInterval(() => { if (now !== 'away') send(); }, BEAT_MS);

  /** 自分の様子を知らせる。'open'＝見ている、'typing'＝書いている、'away'＝離れている。 */
  function tell(on) {
    clearTimeout(pause);
    if (on === 'typing') pause = setTimeout(() => tell('open'), TYPING_MS);
    if (on === now) return null;
    now = on;
    return send();
  }

  return {
    tell,
    /** 席に着いた直後など、いまの様子をもう一度知らせる。 */
    again: () => send(),
    /** ほかの人の知らせが届いた。最初に届いた分だけは、書いた人の時計で数える。 */
    hear(list) {
      const first = !heard.size;
      for (const [seat, x] of Object.entries(list)) {
        if (heard.get(seat)?.sent === x.at) continue;
        heard.set(seat, { on: x.on, ai: x.ai, sent: x.at, at: first ? Math.min(Date.now(), Date.parse(x.at) || 0) : Date.now() });
      }
    },
    /** その席の人の様子 { on, ms, ai }。ms は離れてからの時間。一度も知らせがなければ null。 */
    of(seat) {
      const x = heard.get(seat);
      if (!x) return null;
      const ms = Date.now() - x.at;
      return x.on === 'away' || ms > QUIET_MS ? { on: 'away', ms, ai: false } : { on: x.on, ms: 0, ai: x.ai };
    },
    close() { clearInterval(beat); clearTimeout(pause); return tell('away'); },
  };
}
