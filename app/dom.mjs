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

/** 押すと確認文に変わり、もう一度押すと実行するボタン。ほかの所を押すか、しばらく放っておくと元に戻る。 */
export function twoStepButton(label, confirmLabel, action, cls = 'btn small', disabled = false) {
  const btn = h('button', { type: 'button', class: cls, disabled }, label);
  btn.addEventListener('click', () => armTwice(btn, confirmLabel, action));
  return btn;
}

let armed = null; // 確認の途中のボタン { btn, reset }

/** 1度目は確認文に変え、2度目で action を行う。いちどに1つだけ。 */
export function armTwice(btn, confirmLabel, action) {
  if (armed?.btn === btn) { armed.reset(); action(); return; }
  armed?.reset();
  const label = btn.textContent;
  const away = (ev) => { if (!btn.contains(ev.target)) reset(); };
  const reset = () => {
    clearTimeout(timer);
    document.removeEventListener('pointerdown', away, true);
    btn.textContent = label;
    btn.classList.remove('danger');
    armed = null;
  };
  const timer = setTimeout(reset, 10000);
  btn.textContent = confirmLabel;
  btn.classList.add('danger');
  document.addEventListener('pointerdown', away, true);
  armed = { btn, reset };
}

// ---------- 確かめる窓 ----------

/**
 * 選んでもらう窓を出し、選んだ options の id を返す。やめたら null。
 *   options: [{ id, label, primary, danger }]　body: 段落の文、または要素の列
 */
export function askChoice({ title, body = [], options, cancel = 'やめる' }) {
  return new Promise((resolve) => {
    let picked = null;
    const from = document.activeElement;
    const box = h('dialog', { class: 'ask', 'aria-label': title },
      h('h2', {}, title),
      [body].flat().map((x) => (typeof x === 'string' ? h('p', {}, x) : x)),
      h('div', { class: 'row-actions' },
        options.map((o) => h('button', { type: 'button', class: `btn${o.primary ? ' primary' : ''}${o.danger ? ' danger' : ''}`, 'data-pick': o.id, onclick: () => { picked = o.id; box.close(); } }, o.label)),
        h('button', { type: 'button', class: 'btn', 'data-pick': 'cancel', onclick: () => box.close() }, cancel)));
    box.addEventListener('close', () => { box.remove(); from?.isConnected && from.focus?.({ preventScroll: true }); resolve(picked); });
    box.addEventListener('click', (ev) => { if (ev.target === box) box.close(); });
    document.body.append(box);
    box.showModal();
  });
}

/**
 * 保存していない変更を残したまま離れようとしたとき。続けてよければ true。
 *   name: 何の変更か（「ミレイ」など）　lost: 消えるもの（文の列）　next: これからすること（「開く」など）　save(): 保存する（できなければ false を返すか投げる）
 */
export async function askLeave({ name, lost = [], next = '開く', save }) {
  const pick = await askChoice({
    title: `${name}に、保存していない変更があります`,
    body: lost.length ? [h('p', {}, '保存しないと、次のものが消えます。'), h('ul', { class: 'lost' }, lost.map((x) => h('li', {}, x)))] : ['保存しないと、その変更は消えます。'],
    options: [{ id: 'save', label: `保存してから${next}`, primary: true }, { id: 'drop', label: `保存せずに${next}`, danger: true }],
  });
  if (pick === 'save') return (await save()) !== false;
  return pick === 'drop';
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

/** el の頭を、上の帯のすぐ下に寄せる。動きを減らす設定なら、すぐに移る。 */
export function bringTo(el, block = 'start') {
  el?.scrollIntoView({ block, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}
