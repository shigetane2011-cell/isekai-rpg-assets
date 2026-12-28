// 安全にDOMを組み立てる小さな関数。文字列の子は textContent になる（AIの文章やプレイヤーの入力をそのまま入れてよい）。
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

/** 押すと確認文に変わり、4秒以内にもう一度押すと実行するボタン。 */
export function twoStepButton(label, confirmLabel, action, cls = 'btn small') {
  const btn = h('button', { type: 'button', class: cls }, label);
  let timer = null;
  btn.addEventListener('click', () => {
    if (timer) { clearTimeout(timer); timer = null; btn.textContent = label; btn.classList.remove('danger'); action(); return; }
    btn.textContent = confirmLabel;
    btn.classList.add('danger');
    timer = setTimeout(() => { timer = null; btn.textContent = label; btn.classList.remove('danger'); }, 4000);
  });
  return btn;
}

// ---------- 知らせ ----------

let toast = null;
let toastTimer = null;

/** 画面の下に短く出す知らせ。しばらくすると消える。クリックの邪魔はしない。 */
export function notify(text, isError = false) {
  toast ??= document.body.appendChild(h('div', { id: 'toast', role: 'status', hidden: true }));
  clearTimeout(toastTimer);
  toast.textContent = text;
  toast.classList.toggle('error', isError);
  toast.hidden = !text;
  if (text) toastTimer = setTimeout(() => { toast.hidden = true; }, Math.min(12000, 4000 + text.length * 100));
}

/** el が、いま画面の中に見えているか。 */
export function inView(el) {
  if (!el?.isConnected || !el.getClientRects().length) return false;
  const r = el.getBoundingClientRect();
  const top = $('.bar')?.getBoundingClientRect().bottom ?? 0;
  return r.bottom > top + 8 && r.top < innerHeight - 8;
}

/** el に書いた知らせが画面の外なら、画面の下にも出す。押した人が、必ず何かの反応を見られるようにするため。 */
export function ensureSeen(el, isError = false, text = el?.textContent) {
  if (text && !inView(el)) notify(text, isError);
}

/** 待っている間の1行。止まって見えないように、かかっている秒数を数える。since は始めた時刻。 */
export function waitLine(since, text = '考えています…') {
  const el = h('p', { class: 'hint waiting' });
  const draw = () => {
    const sec = Math.max(0, Math.round((Date.now() - since) / 1000));
    el.textContent = `${text}（${sec}秒）${sec >= 20 ? '　AIを使ってよいかの確認が画面に出ていたら、「許可」を選んでください。' : ''}`;
  };
  draw();
  const timer = setInterval(() => { if (el.isConnected) draw(); else clearInterval(timer); }, 1000);
  return el;
}
