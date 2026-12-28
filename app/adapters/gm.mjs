// AI呼び出しの境界（Gm）。画面とエンジンは sample を直接呼ばず、必ずここを通す。
// 今は閲覧者の claude.ai アカウントで動く sample を使う。
// 将来サーバーへ移行するときは、同じ形の createServerGm()（サーバー側でAPIを呼ぶ）を足して差し替える。
//
// Gm の形:
//   available         boolean
//   reason            available が false のとき、使えない理由（画面にそのまま出せる文）
//   json(prompt, { tier, effort, signal, onText }) → Promise<any>     失敗時は GmError を投げる
//   text(prompt, { tier, effort, signal, onText }) → Promise<string>
//   同じ内容で頼んでも、必ず新しく考えさせる。sample は何も言わないと、5分間は前の答えをそのまま返す
//
// GmError: { code, message, permanent }  permanent=true なら、この画面ではAI機能を隠す。

const PERMANENT = new Set(['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed']);

const MESSAGES = {
  not_granted: 'このページでAIを使うことが許可されていません。ページを読み込み直すと、もう一度確認が出ることがあります。',
  sampling_disabled: 'このアカウントではClaudeを呼び出せません。',
  rate_limited: '呼び出しが多すぎるか、利用上限に達しました。しばらく待ってからもう一度試してください。',
  session_expired: 'claude.ai にもう一度サインインしてください。',
  refused: 'この内容には回答できませんでした。設定の書き方を変えて試してください。',
  invalid_json: '回答を読み取れませんでした。もう一度試してください。',
  empty_completion: '回答が空でした。設定を短くして試してください。',
  prompt_too_large: '送る内容が長すぎます。',
  upstream_error: '通信に失敗しました。もう一度試してください。',
  cancelled: 'AIの呼び出しが取りやめになりました。AIを使ってよいかの確認が出たら「許可」を選んで、もう一度押してください。',
};

const STOPPED = '中止しました。';
const OUTSIDE = 'AIは claude.ai 上でこのページを開いたときに使えます。';
const NOT_READY = 'AIにつながりませんでした。ページを読み込み直してください。直らないときは、claude.ai にサインインしているか確かめてください。';

function toGmError(e, signal) {
  // 自分で「中止」を押したときと、確認の画面を閉じたときなどは、どちらも cancelled になるので見分ける
  const code = signal?.aborted ? 'cancelled' : typeof e?.code === 'string' ? e.code : 'upstream_error';
  return { code, message: signal?.aborted ? STOPPED : MESSAGES[code] ?? MESSAGES.upstream_error, permanent: PERMANENT.has(code), partial: e?.text };
}

function unavailable(reason) {
  const fail = async () => { throw { code: 'unavailable', message: reason, permanent: true }; };
  return { available: false, reason, json: fail, text: fail };
}

export async function createArtifactGm() {
  const use = globalThis.claude?.use;
  if (typeof use !== 'function') return unavailable(OUTSIDE);
  const sample = await use('sample');
  if (!sample) return unavailable(NOT_READY);

  const opts = ({ tier = 'default', signal, onText, effort } = {}) => {
    const o = { modelTier: tier, cache: false };
    if (effort) o.effort = effort;
    if (signal) o.signal = signal;
    if (onText) o.onText = onText;
    return o;
  };
  return {
    available: true,
    async json(prompt, o) {
      try { return await sample.json(prompt, opts(o)); } catch (e) { throw toGmError(e, o?.signal); }
    },
    async text(prompt, o) {
      try { return (await sample(prompt, opts(o))).text; } catch (e) { throw toGmError(e, o?.signal); }
    },
  };
}

let gmPromise = null;
export function createGm() {
  // つながらなかった結果は覚えておかず、次に頼まれたときに試し直す
  gmPromise ??= createArtifactGm().catch(() => unavailable(NOT_READY)).then((gm) => { if (!gm.available) gmPromise = null; return gm; });
  return gmPromise;
}

/**
 * ボタンが押されたときに使う。AIの準備が済んでいなければ待ち、使えなければ理由つきで失敗する。
 * 画面を開いた直後は準備に数秒かかることがあるので、ボタンを黙って無効にする代わりにこれを待つ。
 */
export async function readyGm(signal) {
  const stopped = new Promise((_, ng) => signal?.addEventListener('abort', () => ng({ code: 'cancelled', message: STOPPED }), { once: true }));
  const gm = await Promise.race([createGm(), stopped]);
  if (!gm.available) throw { code: 'unavailable', message: gm.reason, permanent: true };
  return gm;
}
