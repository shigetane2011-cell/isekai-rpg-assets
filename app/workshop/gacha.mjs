// 世界ガチャの欄：シード値で世界の骨格を引き、AIに下書きさせる前に選び直せる。
import { h, notify } from '../dom.mjs';
import { wide, focus, worldTypeArt } from '../art.mjs';
import { axesOf, drawWorld, redraw, choose, worldNumber, optionsOf, labelOf, isSecret } from '../../engine/gacha.mjs';

export const blankGacha = () => ({ seed: '', typeId: '', draw: null, hide: true });

const randomSeed = () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0');

/** g は blankGacha() の状態。render は描き直し、ai は「AIに書いてもらう」欄。 */
export function gachaPanel(template, g, { render, ai, busy }) {
  const seed = h('input', { id: 'gacha-seed', value: g.seed, maxlength: 60, autocomplete: 'off', placeholder: '好きな言葉や数字（例：運命、2026）', disabled: busy });
  seed.addEventListener('input', () => { g.seed = seed.value; });
  const draw = () => {
    if (!g.seed.trim()) g.seed = randomSeed();
    const before = JSON.stringify(g.draw);
    g.draw = drawWorld(template, g.seed, g.typeId || null);
    g.fresh = 'all';
    render();
    if (JSON.stringify(g.draw) === before) notify('同じシード値なので、同じ結果です。変えたいときは、シード値を書き換えるか「おまかせで引く」を押してください。');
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
      h('p', { class: 'hint' }, `好きな言葉をシード値にすると、${worldTotal(template)}通りの中から世界の大まかな設定が決まります。同じシード値なら、誰が引いても同じ結果です。`),
      h('div', { class: 'gacha-form' },
        h('div', { class: 'field' }, h('label', { for: 'gacha-seed' }, 'シード値'), seed),
        h('div', { class: 'field' }, h('label', { for: 'gacha-type' }, '世界の型'), type)),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', id: 'gacha-draw', disabled: busy, onclick: draw }, 'このシード値で引く'),
        h('button', { type: 'button', class: 'btn', id: 'gacha-random', disabled: busy, onclick: () => { g.seed = randomSeed(); draw(); } }, 'おまかせで引く')),
      h('label', { class: 'check', for: 'gacha-hide' }, hide, '秘密の要素を伏せる（自分も参加者として遊ぶとき）')),
    g.draw ? h('div', { class: 'sec' }, resultRows(template, g, { render, busy })) : null,
    g.draw ? h('div', { class: 'sec' }, ai) : null);
}

const worldTotal = (template) => worldNumber(template, drawWorld(template, '0')).total.toLocaleString('ja-JP');

function resultRows(template, g, { render, busy }) {
  const d = g.draw;
  const { number, total } = worldNumber(template, d);
  const fresh = g.fresh;
  g.fresh = null;
  const axes = axesOf(template, d.type);
  const art = worldTypeArt(d.type, optionsOf(template, d.type, 'incident')[d.picks.incident]?.id);
  const card = (axis, i) => {
    const label = labelOf(template, d.type, axis);
    const list = optionsOf(template, d.type, axis);
    const now = axis === 'type' ? list.findIndex((t) => t.id === d.type) : d.picks[axis];
    const secret = axis !== 'type' && isSecret(template, axis);
    const hidden = secret && g.hide;
    const o = list[now];
    const change = (draw) => { g.draw = draw; if (axis === 'type') g.typeId = ''; g.fresh = axis; render(); };
    let select = null;
    if (!hidden) {
      select = h('select', { id: `gacha-${axis}`, 'aria-label': `${label}を選ぶ`, disabled: busy },
        list.map((x, k) => h('option', { value: k, selected: k === now }, axis === 'type' ? x.name : `${x.name}（${x.note}）`)));
      select.addEventListener('change', () => change(choose(template, d, axis, Number(select.value))));
    }
    return h('div', {
      class: `gacha-row card-${axis}${hidden ? ' face-down' : ''}${fresh === 'all' || fresh === axis ? ' deal' : ''}`,
      'data-axis': axis,
      style: `--i:${fresh === 'all' ? i : 0};${axis === 'type' ? `background-image:url("${wide(art)}");background-position:${focus(art)}` : ''}`,
    },
    h('span', { class: 'gacha-label' }, label, secret && !hidden ? h('span', { class: 'pill warn' }, '秘密') : null),
    hidden ? h('p', { class: 'gacha-name' }, '伏せてあります') : h('p', { class: 'gacha-name' }, o.name),
    h('p', { class: 'gacha-note' }, hidden ? 'GMのAIだけが知っています' : axis === 'type' ? o.description : o.note),
    h('div', { class: 'gacha-tools' }, select,
      h('button', { type: 'button', class: 'btn small', disabled: busy, 'aria-label': `${label}を引き直す`, onclick: () => change(redraw(template, d, axis)) }, '引き直す')));
  };
  return [
    h('div', { class: 'gacha-head' },
      h('h2', {}, `「${d.seed}」の世界`),
      h('span', { class: 'gacha-no num' }, g.hide ? `${total.toLocaleString('ja-JP')}通りの中のひとつ` : `No. ${number.toLocaleString('ja-JP')} ／ ${total.toLocaleString('ja-JP')}`)),
    h('div', { class: `gacha-rows${axes.length > 5 ? ' many' : ''}` }, ['type', ...axes].map(card)),
    d.changed.length ? h('p', { class: 'hint' }, `シード値の結果から変えた要素：${d.changed.map((a) => labelOf(template, d.type, a)).join('、')}`) : null,
  ];
}
