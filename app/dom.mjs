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
