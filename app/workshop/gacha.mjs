// 世界ガチャの欄：シード値で世界の骨格を引き、AIに下書きさせる前に選び直せる。
import { h } from '../dom.mjs';
import { AXES, drawWorld, redraw, choose, worldNumber, optionsOf, labelOf, isSecret } from '../../engine/gacha.mjs';

export const blankGacha = () => ({ seed: '', typeId: '', draw: null, hide: true });

const randomSeed = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');

/** g は blankGacha() の状態。render は描き直し、ai は「AIに書いてもらう」欄。 */
export function gachaPanel(template, g, { render, ai, busy }) {
  const seed = h('input', { id: 'gacha-seed', value: g.seed, maxlength: 60, autocomplete: 'off', placeholder: '好きな言葉や数字（例：運命、2026）', disabled: busy });
  seed.addEventListener('input', () => { g.seed = seed.value; });
  const draw = () => {
    if (!g.seed.trim()) g.seed = randomSeed();
    g.draw = drawWorld(template, g.seed, g.typeId || null);
    render();
  };
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); draw(); } });
  const type = h('select', { id: 'gacha-type', disabled: busy }, h('option', { value: '' }, '型もシード値に任せる'),
    template.types.map((t) => h('option', { value: t.id, selected: g.typeId === t.id }, t.name)));
  type.addEventListener('change', () => { g.typeId = type.value; if (g.draw) draw(); });
  const hide = h('input', { type: 'checkbox', id: 'gacha-hide', checked: g.hide, disabled: busy });
  hide.addEventListener('change', () => { g.hide = hide.checked; render(); });

  return h('section', { class: 'sheet ws-editor gacha' },
    h('div', { class: 'sec' },
      h('h2', {}, '世界ガチャ'),
      h('p', { class: 'hint' }, `好きな言葉をシード値にすると、${worldTotal(template)}通りの中から世界の骨格がひとつ決まります。同じシード値なら、いつ誰が引いても同じ骨格です。`),
      h('div', { class: 'gacha-form' },
        h('div', { class: 'field' }, h('label', { for: 'gacha-seed' }, 'シード値'), seed),
        h('div', { class: 'field' }, h('label', { for: 'gacha-type' }, '世界の型'), type)),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', id: 'gacha-draw', disabled: busy, onclick: draw }, 'このシード値で引く'),
        h('button', { type: 'button', class: 'btn', id: 'gacha-random', disabled: busy, onclick: () => { g.seed = randomSeed(); draw(); } }, 'おまかせで引く')),
      h('label', { class: 'check', for: 'gacha-hide' }, hide, '秘密の要素を伏せる（自分もプレイヤーとして遊ぶとき）')),
    g.draw ? h('div', { class: 'sec' }, resultRows(template, g, { render, busy })) : null,
    g.draw ? h('div', { class: 'sec' }, ai) : null);
}

const worldTotal = (template) => worldNumber(template, drawWorld(template, '0')).total.toLocaleString('ja-JP');

function resultRows(template, g, { render, busy }) {
  const d = g.draw;
  const { number, total } = worldNumber(template, d);
  const row = (axis) => {
    const label = labelOf(template, d.type, axis);
    const list = optionsOf(template, d.type, axis);
    const now = axis === 'type' ? list.findIndex((t) => t.id === d.type) : d.picks[axis];
    const secret = axis !== 'type' && isSecret(template, axis);
    const hidden = secret && g.hide;
    let value;
    if (hidden) value = h('p', { class: 'gacha-hidden' }, '伏せてあります');
    else {
      value = h('select', { id: `gacha-${axis}`, 'aria-label': label, disabled: busy },
        list.map((o, i) => h('option', { value: i, selected: i === now }, axis === 'type' ? o.name : `${o.name}（${o.note}）`)));
      value.addEventListener('change', () => { g.draw = choose(template, d, axis, Number(value.value)); if (axis === 'type') g.typeId = ''; render(); });
    }
    return h('div', { class: `gacha-row${hidden ? ' hidden-row' : ''}`, 'data-axis': axis },
      h('span', { class: 'gacha-label' }, label, secret ? h('span', { class: 'pill warn' }, '秘密') : null),
      value,
      h('button', { type: 'button', class: 'btn small', disabled: busy, 'aria-label': `${label}を引き直す`, onclick: () => { g.draw = redraw(template, d, axis); if (axis === 'type') g.typeId = ''; render(); } }, '引き直す'));
  };
  const type = template.types.find((t) => t.id === d.type);
  return [
    h('div', { class: 'gacha-head' },
      h('h3', {}, `シード値「${d.seed}」の世界`),
      h('span', { class: 'gacha-no num' }, g.hide ? `全 ${total.toLocaleString('ja-JP')} 通りの中のひとつ` : `No. ${number.toLocaleString('ja-JP')} ／ ${total.toLocaleString('ja-JP')}`)),
    h('p', { class: 'hint' }, type.description),
    h('div', { class: 'gacha-rows' }, ['type', ...AXES].map(row)),
    d.changed.length ? h('p', { class: 'hint' }, `シード値の結果から変えた要素：${d.changed.map((a) => labelOf(template, d.type, a)).join('、')}`) : null,
  ];
}
