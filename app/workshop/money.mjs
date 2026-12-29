// 世界のお金の欄。「お金の名前」と「銀貨1枚はいくつ分」の2つに分けて書き、保存は currency の1つの文にする。
import { h } from '../dom.mjs';
import { coins, moneyOf } from '../../engine/gear.mjs';

/** 2つの欄の中身を、保存する文にする。rate は銀貨1枚がいくつ分か（まだ決めていなければ null）。 */
const written = (name, rate) => (!name || name === '銀貨' ? '銀貨' : rate === 1 ? `${name}（銀貨1枚と同じ）` : rate ? `${name}（銀貨1枚＝${rate}${name}）` : name);

/** 保存してある文を、2つの欄の中身にする。どちらの欄にも入れられない、長い書き方なら null。 */
function parsed(text) {
  const t = String(text ?? '').trim();
  if (!t || t === '銀貨') return { name: '銀貨', rate: null };
  const m = moneyOf({ currency: t });
  if (m) return { name: m.unit, rate: m.rate };
  return t.length <= 12 && !/[（）()、。＝=\d]/.test(t) ? { name: t, rate: null } : null;
}

/**
 * お金の2つの欄と、金額の見本。samples は [[品の名前, 銀貨で何枚か]]。書き換えるたびに onChange を呼ぶ。
 * いまの文が2つの欄に収まらないとき（前からある長い書き方など）は、手を付けるまでその文を残し、何が置き換わるかを見せておく。
 */
export function moneyFields(w, samples, onChange) {
  const now = parsed(w.currency);
  const extra = !now || (now.name !== '銀貨' && written(now.name, now.rate) !== w.currency) ? w.currency : '';
  const name = h('input', { id: 'wf-basic-currency', value: now?.name ?? '', maxlength: 12, autocomplete: 'off', placeholder: '例：円、灯貨' });
  const rate = h('input', { id: 'wf-basic-rate', value: now?.rate ?? '', inputmode: 'decimal', maxlength: 9, autocomplete: 'off', placeholder: '例：1000' });
  const old = h('p', { class: 'hint' }, `いまの書き方：「${extra}」。どちらかの欄を書くと、置き換わります。`);
  const show = h('p', { class: 'money-sample', id: 'w-money', role: 'status' });
  const unit = h('label', { for: 'wf-basic-rate' });
  const paint = () => {
    const m = parsed(w.currency);
    const silver = m?.name === '銀貨';
    unit.textContent = `銀貨1枚は、${m && !silver ? `${m.name}で` : ''}いくつ分か`;
    rate.disabled = silver;
    old.hidden = !extra || w.currency !== extra;
    const price = samples.map(([label, n]) => `${label}は ${coins(w, n)}`).join('、');
    show.textContent = !silver && !moneyOf(w) ? `いくつ分かを書くと、値段がこのお金で出ます。いまは「${samples[0][0]}は ${coins(w, samples[0][1])}」のように、銀貨で出ます。` : `${price} と出ます。`;
  };
  const write = () => {
    const n = Number(rate.value.replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，\s]/g, ''));
    w.currency = written(name.value.replace(/[（）()＝=\s\d]/g, ''), n > 0 ? n : null);
    paint();
    onChange();
  };
  for (const el of [name, rate]) el.addEventListener('input', write);
  paint();
  return h('div', { class: 'money-field' },
    h('div', { class: 'two-col' }, h('div', { class: 'field' }, h('label', { for: 'wf-basic-currency' }, 'お金の名前'), name), h('div', { class: 'field' }, unit, rate)),
    old, show);
}
